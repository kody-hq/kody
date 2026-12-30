import {
	packagePreferences,
	preferredPick,
	type PackagePreferences,
} from './credential-preferences.ts'
/**
 * A package's credential needs as an agent reads them in `packageGet`
 * (ADR 0068): the published closure, each need with how it resolves for the
 * caller. A stored default mapping (the caller's own, then the org's) wins
 * over auto-resolve, the same order a run uses. Options are filtered by the
 * caller's Use and never carry values.
 */
import * as Sentry from '@sentry/cloudflare'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	listUsableCredentials,
	resolveNeedCandidates,
	type UsableCredential,
} from './credential-candidates.ts'
import {
	loadCredentialMappings,
	type CredentialMappingRow,
} from './credential-mappings.ts'
import {
	acceptsPublisherCredential,
	isRecordedCredentialPublisher,
	resolveDeclaredCredentialNeed,
} from './resolve-declared-credential-need.ts'
import { loadPublishedCredentialNeeds } from './credential-needs-closure.ts'
import { findNeedNearMisses } from './need-near-misses.ts'
import { loadLegacyMigrationApprovalKeys } from './legacy-migration-approvals.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	savedCredentialNeeds,
	type SavedCredentialNeed,
} from './credential-needs.ts'

type NeedStatus =
	| 'ready'
	| 'ambiguous'
	| 'unbound'
	| 'expired'
	| 'executor_supplied'

/**
 * How one need resolves with no call map entry: a stored default mapping
 * first, then auto-resolve. Trigger overrides are per run and not shown here.
 */
function resolveNeedForCaller(
	need: SavedCredentialNeed,
	usable: ReadonlyArray<UsableCredential>,
	rows: ReadonlyArray<CredentialMappingRow>,
	isPublisher: boolean,
	migrationApprovalRequired: boolean,
	preferences: PackagePreferences,
): {
	status: NeedStatus
	autoPick: string | null
	source:
		| 'mine'
		| 'org'
		| 'auto'
		| 'visitor'
		| ReturnType<typeof preferredPick>['source']
} {
	// Each visitor picks on consent; the caller's own defaults never fill it.
	if (need.supplier === 'executor') {
		return { status: 'executor_supplied', autoPick: null, source: 'visitor' }
	}
	const layer = (target: 'mine' | 'org') =>
		rows.find((row) => row.needKey === need.key && row.target.target === target)
			?.credentialIds ?? null
	const resolution = resolveDeclaredCredentialNeed(
		need,
		usable,
		{
			mine: layer('mine'),
			org: layer('org'),
			grandfatheredJson: rows.find(
				(row) => row.needKey === need.key && row.target.target === 'org',
			)?.grandfatheredJson,
		},
		isPublisher,
	)
	const stored = resolution.mapping
	if (stored?.status === 'ready') {
		const [first] = stored.credentials
		return {
			status: stored.credentials.some((credential) => credential.expired)
				? 'expired'
				: 'ready',
			autoPick: first?.name ?? null,
			source: stored.source === 'mine' ? 'mine' : 'org',
		}
	}
	if (stored) {
		return {
			status: 'unbound',
			autoPick: null,
			source: stored.source === 'mine' ? 'mine' : 'org',
		}
	}
	if (migrationApprovalRequired) {
		return { status: 'unbound', autoPick: null, source: 'auto' }
	}
	const { source, credential } = preferredPick(
		need,
		resolution.auto,
		preferences,
	)
	return {
		source,
		autoPick: credential?.name ?? null,
		status: credential
			? credential.expired
				? 'expired'
				: 'ready'
			: source === 'auto'
				? resolution.auto.status
				: 'unbound',
	}
}

export async function describePackageCredentialNeeds(input: {
	env: Env
	request: RequestContext
	ownerUserId: string
	sourceId: string
	/** Saved package id so Keys bound to this package can fill its needs. */
	packageId: string
	/** The caller's already-read flag result, so the needs agree with it. */

	/**
	 * The source row to read the needs at, for a caller that describes a
	 * commit other than the latest publish (the serving commit while a publish
	 * is held for approval). Omit to read the latest publish.
	 */
	source?: EntitySourceRow
}) {
	try {
		const needs = savedCredentialNeeds(
			await loadPublishedCredentialNeeds({
				env: input.env,
				userId: input.ownerUserId,
				sourceId: input.sourceId,
				...(input.source ? { source: input.source } : {}),
				request: input.request,
			}),
		)
		if (needs.length === 0) return []
		const [preferences, usable, rows, isPublisher, migrationApprovals] =
			await Promise.all([
				packagePreferences(input.env.APP_DB, input.request, input.packageId),
				listUsableCredentials({
					env: input.env,
					request: input.request,
					packageId: input.packageId,
				}),
				loadCredentialMappings({
					db: input.env.APP_DB,
					// Same scope a run reads (credential-client resolveMappedNeed).
					orgId: input.request.org.id,
					packageId: input.packageId,
					personId: input.request.actor?.userId ?? null,
				}),
				needs.some((need) => need.supplier === 'publisher') &&
					isRecordedCredentialPublisher({
						db: input.env.APP_DB,
						orgId: input.request.org.id,
						packageId: input.packageId,
						personId: input.request.actor?.userId ?? null,
					}),
				loadLegacyMigrationApprovalKeys({
					db: input.env.APP_DB,
					orgId: input.request.org.id,
					packageId: input.packageId,
					commit: input.source?.published_commit,
				}),
			])
		return needs.map((need) => {
			const candidates = usable.filter((credential) =>
				acceptsPublisherCredential(need, credential, isPublisher),
			)
			const resolution = resolveNeedCandidates(need, candidates)
			const forCaller = resolveNeedForCaller(
				need,
				usable,
				rows,
				isPublisher,
				migrationApprovals.has(need.key),
				preferences,
			)
			return {
				...need,
				...forCaller,
				// Provider matches only. Same-kind credentials with no provider
				// are counted, not listed, so a GitHub need does not list every
				// unlabeled Key.
				possibleMatchCount: resolution.possibleMatches.length,
				yourOptions: resolution.candidates.map((option) => ({
					name: option.name,
					scope: option.scope,
					...(option.scope === 'org' && input.request.org.slug
						? { org: input.request.org.slug }
						: {}),
					hosts: option.hosts,
				})),
				// A default mapped to none on purpose wins over any fix here.
				nearMisses:
					forCaller.status === 'unbound' && forCaller.source === 'auto'
						? findNeedNearMisses(need, candidates).map(
								({ credential, reason, hint }) => ({
									id: credential.id,
									name: credential.name,
									scope: credential.scope,
									kind: credential.kind,
									provider: credential.provider,
									reason,
									hint,
								}),
							)
						: [],
			}
		})
	} catch (error) {
		// packageGet keeps working when needs cannot be read.
		Sentry.captureException(error, {
			tags: { scope: 'packages.get.credential-needs' },
			extra: { sourceId: input.sourceId },
		})
		return []
	}
}
