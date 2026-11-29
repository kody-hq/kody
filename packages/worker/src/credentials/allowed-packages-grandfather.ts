/**
 * Grandfathering for issue #4129: before self-authored and adopted packages
 * lose implicit use of a user credential whose non-empty `allowed_packages`
 * list leaves them out, add each package that uses one today to that list.
 *
 * Two sources find a pair:
 * - static: the literal user credential names the package's own published
 *   source reads (the same scan publish uses for the allowed-packages warning),
 *   joined against the runner's user credentials with a non-empty list that
 *   excludes the package. The runner is the package owner; a community fork
 *   counts only once adopted (an unadopted fork is already refused).
 * - log: `credential_allowed_packages_would_block` markers, which also catch
 *   names built at runtime that static analysis cannot resolve.
 *
 * Granting writes one `credential.allowed_packages_updated` audit row with the
 * reason and source. It never notifies the owner.
 */
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { scanPackageCredentials } from '#worker/credentials/credential-inventory-scan.ts'
import {
	collectLiteralUserSecretNames,
	readDeclaredCredentialSlots,
} from '#worker/credentials/credential-allowed-packages-publish-warning.ts'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import type { AllowedPackagesWouldBlockAccessKind } from '#worker/credentials/allowed-packages-would-block.ts'
import { savedPackageImplicitUserSecretReadAccessKind } from '#mcp/secrets/package-access.ts'
import { parseAllowedPackages } from '#mcp/secrets/allowed-packages.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { listCandidatePackages } from '#worker/package-runtime/published-importable-artifact-backfill.ts'
import { readPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { loadPackageSourceRowForUser } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import {
	grantGrandfatheredPackageAccess,
	type AllowedPackagesGrandfatherSource,
} from './allowed-packages-grant.ts'
import { memoizeCredentialEffect } from './credential-effect-cache.ts'

export {
	allowedPackagesGrandfatherReason,
	grantGrandfatheredPackageAccess,
	type AllowedPackagesGrandfatherSource,
} from './allowed-packages-grant.ts'

export const allowedPackagesGrandfatherScanLimitDefault = 50
export const allowedPackagesGrandfatherScanLimitMax = 200

export type AllowedPackagesGrandfatherPair = {
	ownerId: string
	credentialId: string
	packageId: string
	accessKind: AllowedPackagesWouldBlockAccessKind
	source: AllowedPackagesGrandfatherSource
	/** Package source has names static analysis cannot resolve. */
	packageUnresolved: boolean
	logLastSeenAt: string | null
	logObservations: number
	outcome:
		| 'would_grant'
		| 'granted'
		| 'already_allowed'
		| 'missing'
		| 'conflict'
}

export type AllowedPackagesGrandfatherResult = {
	dryRun: boolean
	scannedPackages: number
	staticScannedPackages: number
	skippedUnpublished: number
	skippedNoSnapshot: number
	skippedUnadoptedFork: number
	/** Eligibility (adoption or publication) lookup failed; never granted. */
	skippedEligibilityUnknown: number
	unparsedPackages: number
	unresolvedPackages: number
	pairs: number
	staticPairs: number
	logPairs: number
	bothPairs: number
	staticOnlyPairs: number
	logOnlyPairs: number
	logOnlyUnresolvedPairs: number
	logOnlyAdoptedPairs: number
	owners: number
	credentials: number
	packages: number
	wouldGrant: number
	granted: number
	alreadyAllowed: number
	missing: number
	conflicts: number
	nextCursor: string | null
	details: Array<AllowedPackagesGrandfatherPair>
}

type ExcludingCredential = {
	id: string
	name: string
	allowedPackages: Array<string>
}

const listExcludingUserCredentials = Effect.fn(
	'allowed-packages-grandfather.listExcludingUserCredentials',
)(function* (
	db: D1Database,
	ownerId: string,
): Effect.fn.Return<Array<ExcludingCredential>, unknown> {
	const result = yield* d1(
		'allowed-packages-grandfather.listExcludingUserCredentials.all',
		() =>
			db
				.prepare(
					`SELECT e.id AS id, e.name AS name, e.allowed_packages AS allowed_packages
			 FROM secret_entries e
			 JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE b.user_id = ? AND b.scope = 'user' AND b.binding_key = ''
			   AND e.id IS NOT NULL
			   AND COALESCE(e.kind, 'secret') = 'secret'
			   AND e.allowed_packages != '[]'${andLiveDeletedAtSql('e')}${andLiveDeletedAtSql('b')}`,
				)
				.bind(ownerId)
				.all<{ id: string; name: string; allowed_packages: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? [])
		.map((row) => ({
			id: row.id,
			name: row.name,
			allowedPackages: parseAllowedPackages(row.allowed_packages),
		}))
		.filter((row) => row.allowedPackages.length > 0)
})

type StaticPackageScan =
	| {
			status:
				| 'unpublished'
				| 'no_snapshot'
				| 'unadopted_fork'
				| 'eligibility_unknown'
	  }
	| {
			status: 'scanned'
			accessKind: AllowedPackagesWouldBlockAccessKind
			names: Array<string>
			unparsed: boolean
			unresolved: boolean
	  }

/** Literal user credential names the package's own published source reads. */
export const scanPackageUserCredentialNames = Effect.fn(
	'allowed-packages-grandfather.scanPackageUserCredentialNames',
)(function* (input: {
	env: Env
	savedPackage: SavedPackageRecord
}): Effect.fn.Return<StaticPackageScan, unknown> {
	const eligibility = yield* Effect.gen(function* () {
		const accessKind = yield* legacy(
			'savedPackageImplicitUserSecretReadAccessKind',
			() =>
				savedPackageImplicitUserSecretReadAccessKind({
					db: input.env.APP_DB,
					userId: input.savedPackage.userId,
					savedPackage: input.savedPackage,
				}),
		)
		if (!accessKind) return { status: 'unadopted_fork' as const }
		const source = yield* legacy('loadPackageSourceRowForUser', () =>
			loadPackageSourceRowForUser({
				env: input.env,
				userId: input.savedPackage.userId,
				sourceId: input.savedPackage.sourceId,
			}),
		)

		return { status: 'eligible' as const, accessKind, source }
	}).pipe(
		Effect.catchCauseIf(
			(cause) => !Cause.hasInterruptsOnly(cause),
			// Current publication or adoption is unknown: never grant from a marker.
			() => Effect.succeed({ status: 'eligibility_unknown' as const }),
		),
	)
	if (eligibility.status !== 'eligible') return eligibility
	const { source, accessKind } = eligibility
	const publishedCommit = source.published_commit?.trim() || null
	if (!publishedCommit) return { status: 'unpublished' }
	const snapshot = yield* legacy('readPublishedSourceSnapshot', () =>
		readPublishedSourceSnapshot({
			env: input.env,
			sourceId: source.id,
			publishedCommit,
		}),
	)
	if (!snapshot) return { status: 'no_snapshot' }
	const files = packageSourceFiles({ source, files: snapshot.files }).files
	const scan = yield* scanPackageCredentials({
		files,
		slots: readDeclaredCredentialSlots(files['package.json']),
	})
	return {
		status: 'scanned',
		accessKind,
		names: collectLiteralUserSecretNames(scan),
		unparsed: scan.unparsedModules > 0,
		unresolved: scan.placeholders.computed > 0 || scan.unparsedModules > 0,
	}
})

type LogPairRow = {
	owner_id: string
	credential_id: string
	package_id: string
	access_kind: AllowedPackagesWouldBlockAccessKind
	last_seen_at: string
	observations: number
}

const logPairPackageChunkSize = 90

const listLogPairsForPackages = Effect.fn(
	'allowed-packages-grandfather.listLogPairsForPackages',
)(function* (input: {
	db: D1Database
	packageIds: ReadonlyArray<string>
	since: string
	lastSeenAfter: string | null
}): Effect.fn.Return<Array<LogPairRow>, unknown> {
	if (input.packageIds.length === 0) return []
	// D1 allows 100 bound parameters per query; `since` takes one.
	const rows: Array<LogPairRow> = []
	for (
		let index = 0;
		index < input.packageIds.length;
		index += logPairPackageChunkSize
	) {
		const chunk = input.packageIds.slice(index, index + logPairPackageChunkSize)
		const placeholders = chunk.map(() => '?').join(', ')
		const result = yield* d1(
			'allowed-packages-grandfather.listLogPairsForPackages.all',
			() =>
				input.db
					.prepare(
						`SELECT w.owner_id AS owner_id, w.credential_id AS credential_id,
					w.package_id AS package_id, MAX(w.access_kind) AS access_kind,
					MAX(w.last_seen_at) AS last_seen_at, SUM(w.observations) AS observations
				 FROM credential_allowed_packages_would_block w
				 WHERE w.day >= ? AND w.package_id IN (${placeholders})
				 GROUP BY w.owner_id, w.credential_id, w.package_id`,
					)
					.bind(input.since, ...chunk)
					.all<LogPairRow>(),
		).pipe(Effect.mapError(outboundCause))
		rows.push(...(result.results ?? []))
	}
	return rows.filter(
		(row) => !input.lastSeenAfter || row.last_seen_at > input.lastSeenAfter,
	)
})

/**
 * One page of the static join plus log cross-check, and (apply only) the
 * grants. dryRun (default) changes nothing.
 */
export const runAllowedPackagesGrandfather = Effect.fn(
	'allowed-packages-grandfather.runAllowedPackagesGrandfather',
)(function* (input: {
	env: Env
	audit: OrgAuditWriter | null
	dryRun?: boolean
	afterId?: string | null
	limit?: number
	logSince: string
	logLastSeenAfter?: string | null
	includeLogOnly?: boolean
	packageIds?: ReadonlyArray<string>
	ownerUserIds?: ReadonlyArray<string>
}): Effect.fn.Return<AllowedPackagesGrandfatherResult, unknown> {
	const dryRun = input.dryRun !== false
	const includeLogOnly = input.includeLogOnly !== false
	const limit = Math.max(
		1,
		Math.min(
			input.limit ?? allowedPackagesGrandfatherScanLimitDefault,
			allowedPackagesGrandfatherScanLimitMax,
		),
	)
	const toSet = (values?: ReadonlyArray<string>) =>
		values?.length
			? new Set(values.map((value) => value.trim()).filter(Boolean))
			: undefined
	const { packages, nextCursor } = yield* legacy('listCandidatePackages', () =>
		listCandidatePackages({
			env: input.env,
			afterId: input.afterId ?? null,
			limit,
			packageIds: toSet(input.packageIds),
			ownerUserIds: toSet(input.ownerUserIds),
		}),
	)
	const result: AllowedPackagesGrandfatherResult = {
		dryRun,
		scannedPackages: packages.length,
		staticScannedPackages: 0,
		skippedUnpublished: 0,
		skippedNoSnapshot: 0,
		skippedUnadoptedFork: 0,
		skippedEligibilityUnknown: 0,
		unparsedPackages: 0,
		unresolvedPackages: 0,
		pairs: 0,
		staticPairs: 0,
		logPairs: 0,
		bothPairs: 0,
		staticOnlyPairs: 0,
		logOnlyPairs: 0,
		logOnlyUnresolvedPairs: 0,
		logOnlyAdoptedPairs: 0,
		owners: 0,
		credentials: 0,
		packages: 0,
		wouldGrant: 0,
		granted: 0,
		alreadyAllowed: 0,
		missing: 0,
		conflicts: 0,
		nextCursor,
		details: [],
	}

	const excludingByOwner = new Map<
		string,
		Effect.Effect<Array<ExcludingCredential>, unknown>
	>()
	const excludingFor = (ownerId: string) =>
		memoizeCredentialEffect(
			excludingByOwner,
			ownerId,
			listExcludingUserCredentials(input.env.APP_DB, ownerId),
		)

	const byKey = new Map<string, AllowedPackagesGrandfatherPair>()
	const unresolvedPackages = new Set<string>()
	// Unpublished packages and unadopted forks cannot use the credential today,
	// so a log marker for one never earns a grant.
	const ineligiblePackages = new Set<string>()
	for (const savedPackage of packages) {
		const scan = yield* scanPackageUserCredentialNames({
			env: input.env,
			savedPackage,
		}).pipe(
			Effect.catchCauseIf(
				(cause) => !Cause.hasInterruptsOnly(cause),
				() => Effect.succeed({ status: 'no_snapshot' as const }),
			),
		)
		if (scan.status !== 'scanned') {
			if (scan.status === 'unpublished') result.skippedUnpublished += 1
			if (scan.status === 'unadopted_fork') result.skippedUnadoptedFork += 1
			if (
				scan.status === 'unpublished' ||
				scan.status === 'unadopted_fork' ||
				scan.status === 'eligibility_unknown'
			) {
				ineligiblePackages.add(savedPackage.id)
			}
			if (scan.status === 'eligibility_unknown') {
				result.skippedEligibilityUnknown += 1
				unresolvedPackages.add(savedPackage.id)
			}
			if (scan.status === 'no_snapshot') {
				result.skippedNoSnapshot += 1
				unresolvedPackages.add(savedPackage.id)
			}
			continue
		}
		result.staticScannedPackages += 1
		if (scan.unparsed) result.unparsedPackages += 1
		if (scan.unresolved) unresolvedPackages.add(savedPackage.id)
		if (scan.names.length === 0) continue
		const names = new Set(scan.names)
		for (const credential of yield* excludingFor(savedPackage.userId)) {
			if (!names.has(credential.name)) continue
			if (credential.allowedPackages.includes(savedPackage.id)) continue
			byKey.set(`${credential.id}\0${savedPackage.id}`, {
				ownerId: savedPackage.userId,
				credentialId: credential.id,
				packageId: savedPackage.id,
				accessKind: scan.accessKind,
				source: 'static',
				packageUnresolved: scan.unresolved,
				logLastSeenAt: null,
				logObservations: 0,
				outcome: 'would_grant',
			})
		}
	}
	result.unresolvedPackages = unresolvedPackages.size

	const logRows = yield* listLogPairsForPackages({
		db: input.env.APP_DB,
		packageIds: packages.map((savedPackage) => savedPackage.id),
		since: input.logSince,
		lastSeenAfter: input.logLastSeenAfter ?? null,
	})
	for (const row of logRows) {
		if (ineligiblePackages.has(row.package_id)) continue
		const key = `${row.credential_id}\0${row.package_id}`
		const existing = byKey.get(key)
		if (existing) {
			existing.source = 'static+log'
			existing.logLastSeenAt = row.last_seen_at
			existing.logObservations = Number(row.observations)
			continue
		}
		if (!includeLogOnly) continue
		byKey.set(key, {
			ownerId: row.owner_id,
			credentialId: row.credential_id,
			packageId: row.package_id,
			accessKind: row.access_kind,
			source: 'log',
			packageUnresolved: unresolvedPackages.has(row.package_id),
			logLastSeenAt: row.last_seen_at,
			logObservations: Number(row.observations),
			outcome: 'would_grant',
		})
	}

	const owners = new Set<string>()
	const credentials = new Set<string>()
	const packageIds = new Set<string>()
	for (const pair of byKey.values()) {
		if (pair.source === 'log') {
			// The marker may predate an allow-list edit; only count live gaps.
			const excluding = yield* excludingFor(pair.ownerId)
			const credential = excluding.find((row) => row.id === pair.credentialId)
			if (!credential || credential.allowedPackages.includes(pair.packageId)) {
				pair.outcome = credential ? 'already_allowed' : 'missing'
			}
		}
		if (!dryRun && pair.outcome === 'would_grant') {
			pair.outcome = yield* grantGrandfatheredPackageAccess({
				db: input.env.APP_DB,
				audit: input.audit,
				ownerId: pair.ownerId,
				credentialId: pair.credentialId,
				packageId: pair.packageId,
				source: pair.source,
			})
		}
		switch (pair.outcome) {
			case 'would_grant':
				result.wouldGrant += 1
				break
			case 'granted':
				result.granted += 1
				break
			case 'already_allowed':
				result.alreadyAllowed += 1
				continue
			case 'missing':
				result.missing += 1
				continue
			case 'conflict':
				result.conflicts += 1
				break
		}
		result.pairs += 1
		owners.add(pair.ownerId)
		credentials.add(pair.credentialId)
		packageIds.add(pair.packageId)
		if (pair.source === 'static') result.staticOnlyPairs += 1
		if (pair.source === 'log') {
			result.logOnlyPairs += 1
			if (pair.packageUnresolved) result.logOnlyUnresolvedPairs += 1
			if (pair.accessKind === 'adopted') result.logOnlyAdoptedPairs += 1
		}
		if (pair.source === 'static+log') result.bothPairs += 1
		if (pair.source !== 'log') result.staticPairs += 1
		if (pair.source !== 'static') result.logPairs += 1
	}
	result.owners = owners.size
	result.credentials = credentials.size
	result.packages = packageIds.size
	result.details = [...byKey.values()]
	return result
})
