/**
 * What the Credentials detail pane adds to a list row: the placeholder that
 * fills it, the team orgs a personal credential is granted to, and which of
 * the org's package needs it can fill. Reads no value.
 */
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import * as Sentry from '@sentry/cloudflare'
import type { CredentialListItem } from '#universal/credential-contracts.ts'
import type {
	AccountCredentialDetail,
	CredentialNeedFit,
} from '#universal/credentials-list.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { listEntitySourcesByIds } from '#worker/repo/entity-sources.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import {
	listUsableCredentialsByPackage,
	resolveNeedCandidates,
} from './credential-candidates.ts'
import { readCredentialHostSettings } from './credential-hosts.ts'
import { loadPublishedCredentialNeeds } from './credential-needs-closure.ts'
import { savedCredentialNeeds } from './credential-needs.ts'
import { isPackageCredentialSuppliersEnabled } from './credential-suppliers-flag.ts'
import { readFillPlacementObservation } from './fill-placement-observations.ts'

/** Each package costs a closure read, so usage checks the most recent ones. */
export const maxUsagePackages = 40

const placeholderNamePattern = /^[a-zA-Z0-9._-]+$/

/**
 * The placeholder code writes for `credential`, or null when none reaches it.
 * Placeholders and `credential()` resolve the same set, so a personal
 * credential granted to the bound org shows the same placeholder as an org
 * credential (it still only works in the owner's runs).
 */
export function credentialPlaceholder(credential: CredentialListItem) {
	if (!placeholderNamePattern.test(credential.name)) return null
	switch (credential.kind) {
		case 'secret':
			return credential.packageId
				? `{{secret:${credential.name}|scope=package}}`
				: `{{secret:${credential.name}}}`
		case 'oauth':
			return `{{integration-token:${credential.name}}}`
		case 'mcp':
		case 'url':
		case 'login':
		case 'signing':
			return null
		default: {
			const exhaustive: never = credential.kind
			return exhaustive
		}
	}
}

const listGrants = Effect.fn('credential-detail.listGrants')(function* (
	db: D1Database,
	credentialId: string,
) {
	// Personal-org detail always loads grants (`ownedByViewer`). Soft-fail to
	// null (unavailable, not "none") so a D1 blip cannot 500 the whole
	// credentials pane (and often never reaches http-entry Sentry when Start
	// renders InternalErrorPage instead).
	return yield* Effect.gen(function* () {
		const result = yield* d1('credential-detail.listGrants.all', () =>
			db
				.prepare(
					`SELECT o.slug AS slug, COALESCE(o.display_name, o.slug) AS name,
				g.created_at AS created_at
			FROM credential_org_grants g JOIN orgs o ON o.id = g.org_id
			WHERE g.credential_id = ? AND o.deleted_at IS NULL
			ORDER BY o.slug`,
				)
				.bind(credentialId)
				.all<{ slug: string; name: string; created_at: string }>(),
		).pipe(Effect.mapError(outboundCause))
		return (result.results ?? []).map((row) => ({
			orgSlug: row.slug,
			orgName: row.name,
			grantedAt: row.created_at,
		}))
	}).pipe(
		Effect.catchCauseIf(
			(cause) => !Cause.hasInterruptsOnly(cause),
			(cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)

					Sentry.captureException(error, {
						tags: { scope: 'credentials.detail.grants' },
						extra: { credentialId },
					})
					return null
				}),
		),
	)
})

const listUsage = Effect.fn('credential-detail.listUsage')(function* (input: {
	env: Env
	request: RequestContext
	orgId: string
	credentialId: string
	packages: ReadonlyArray<SavedPackageRecord>
}) {
	// Shared org/personal/MCP rows load once; package-bound Keys are batched
	// (KODY-BD). Closures still run per package in parallel, but the suppliers
	// flag is evaluated once for the org and threaded with `request` so nested
	// dependency walks share the same memo (Sentry KODY-BW / KODY-BT /
	// KODY-BV), and every package's entity-source row loads in one batch
	// (KODY-C1). A flag failure marks usage unreadable once instead of failing
	// the whole detail.

	const completion2 = yield* Effect.result(
		isPackageCredentialSuppliersEnabled({
			db: input.env.APP_DB,
			orgId: input.orgId,
			request: input.request,
		}),
	)
	if (Result.isFailure(completion2)) {
		const error = completion2.failure
		Sentry.captureException(error, {
			tags: { scope: 'credentials.detail.usage' },
			extra: { orgId: input.orgId },
		})
		return { usage: [], unreadable: input.packages.length }
	}
	const supplierSemanticsEnabled = Result.getOrThrow(completion2)
	const packageData = yield* Effect.all(
		[
			listUsableCredentialsByPackage({
				env: input.env,
				request: input.request,
				packageIds: input.packages.map((pkg) => pkg.id),
			}),
			loadPackageNeeds({
				env: input.env,
				request: input.request,
				orgId: input.orgId,
				packages: input.packages,
				supplierSemanticsEnabled,
			}),
		],
		{ concurrency: 'unbounded' },
	).pipe(
		Effect.catchCauseIf(
			(cause) => !Cause.hasInterruptsOnly(cause),
			(cause) =>
				Effect.sync(() => {
					const error = Cause.squash(cause)

					// Usable-credential load was uncaught before: any org with packages
					// turned every credential detail into a 500 while the list still worked.
					Sentry.captureException(error, {
						tags: { scope: 'credentials.detail.usage' },
						extra: { orgId: input.orgId },
					})
					return null
				}),
		),
	)
	if (!packageData) return { usage: [], unreadable: input.packages.length }
	const [usableByPackage, needResults] = packageData
	const packageViews = needResults.map(({ pkg, needs }) => ({
		pkg,
		needs,
		usable: usableByPackage.get(pkg.id) ?? [],
	}))
	const usage: AccountCredentialDetail['usage'] = []
	let unreadable = 0
	for (const { pkg, needs, usable } of packageViews) {
		if (needs === null) {
			unreadable += 1
			continue
		}
		for (const need of needs) {
			const resolution = resolveNeedCandidates(need, usable)
			const fit: CredentialNeedFit | null =
				resolution.autoPick?.id === input.credentialId
					? 'auto'
					: resolution.candidates.some((c) => c.id === input.credentialId)
						? 'candidate'
						: resolution.possibleMatches.some(
									(c) => c.id === input.credentialId,
							  )
							? 'possible'
							: null
			if (fit) {
				usage.push({
					packageId: pkg.id,
					kodyId: pkg.kodyId,
					needKey: need.key,
					fit,
				})
			}
		}
	}
	return {
		usage: usage.sort(
			(left, right) =>
				left.kodyId.localeCompare(right.kodyId) ||
				left.needKey.localeCompare(right.needKey),
		),
		unreadable,
	}
})

/**
 * Each package's published needs, or null when they could not be read. A
 * package whose source row is missing or deleted has no needs.
 */
const loadPackageNeeds = Effect.fn('credential-detail.loadPackageNeeds')(
	function* (input: {
		env: Env
		request: RequestContext
		orgId: string
		packages: ReadonlyArray<SavedPackageRecord>
		supplierSemanticsEnabled: boolean
	}) {
		let sourcesById: Map<string, EntitySourceRow>
		{
			const completion4 = yield* Effect.gen(function* () {
				const rows = yield* legacy('listEntitySourcesByIds', () =>
					listEntitySourcesByIds(
						input.env.APP_DB,
						input.packages.map((pkg) => pkg.sourceId),
					),
				)
				sourcesById = new Map(rows.map((row) => [row.id, row]))

				return { kind: 'fallthrough' as const }
			}).pipe(
				Effect.catchCauseIf(
					(cause) => !Cause.hasInterruptsOnly(cause),
					(cause) =>
						Effect.sync(() => {
							const error = Cause.squash(cause)

							Sentry.captureException(error, {
								tags: { scope: 'credentials.detail.usage' },
								extra: { orgId: input.orgId },
							})
							return {
								kind: 'return' as const,
								value: input.packages.map((pkg) => ({ pkg, needs: null })),
							}
						}),
				),
			)
			if (completion4.kind === 'return') return completion4.value
		}
		return yield* Effect.forEach(
			input.packages,
			(pkg) =>
				Effect.gen(function* () {
					return yield* Effect.gen(function* () {
						const needs = savedCredentialNeeds(
							yield* loadPublishedCredentialNeeds({
								env: input.env,
								userId: input.orgId,
								sourceId: pkg.sourceId,
								source: sourcesById.get(pkg.sourceId) ?? null,
								supplierSemanticsEnabled: input.supplierSemanticsEnabled,
								request: input.request,
							}),
						)
						return { pkg, needs }
					}).pipe(
						Effect.catchCauseIf(
							(cause) => !Cause.hasInterruptsOnly(cause),
							(cause) =>
								Effect.sync(() => {
									const error = Cause.squash(cause)

									Sentry.captureException(error, {
										tags: { scope: 'credentials.detail.usage' },
										extra: { packageId: pkg.id },
									})
									return { pkg, needs: null }
								}),
						),
					)
				}),
			{ concurrency: 'unbounded' },
		)
	},
)

/**
 * A personal credential granted into a team org is edited from the personal
 * org that owns it, so only the org's own Keys and OAuth connections qualify.
 */
const readEditableHostSettings = Effect.fn(
	'credential-detail.readEditableHostSettings',
)(function* (input: {
	db: D1Database
	orgId: string
	credential: CredentialListItem
}) {
	if (input.credential.scope === 'personal') return null
	switch (input.credential.kind) {
		case 'secret':
		case 'oauth':
			return yield* readCredentialHostSettings({
				db: input.db,
				orgId: input.orgId,
				credential: {
					id: input.credential.id,
					kind: input.credential.kind === 'oauth' ? 'integration' : 'secret',
					name: input.credential.name,
					live: true,
				},
			})
		case 'mcp':
		case 'url':
		case 'login':
		case 'signing':
			return null
		default: {
			const exhaustive: never = input.credential.kind
			return exhaustive
		}
	}
})

export const loadCredentialDetail = Effect.fn(
	'credential-detail.loadCredentialDetail',
)(function* (input: {
	env: Env
	request: RequestContext
	orgId: string
	/** The viewer's own credential, so its team-org grants are theirs to see. */
	ownedByViewer: boolean
	credential: CredentialListItem
	/** The org's packages, most recently updated first. */
	packages: ReadonlyArray<SavedPackageRecord>
}): Effect.fn.Return<AccountCredentialDetail, unknown> {
	// A package key fills its own package's placeholders and that package's
	// declared needs. A locked credential is never picked for a package
	// outside its locks.
	const locks = input.credential.lockedToPackageIds
	const reachable =
		locks.length > 0
			? input.packages.filter((pkg) => locks.includes(pkg.id))
			: input.packages
	const checked = input.credential.packageId
		? reachable.filter((pkg) => pkg.id === input.credential.packageId)
		: reachable.slice(0, maxUsagePackages)
	const [grants, usage, hostSettings, fillPlacementObservation] =
		yield* Effect.all(
			[
				input.ownedByViewer
					? listGrants(input.env.APP_DB, input.credential.id)
					: Effect.succeed([]),
				checked.length > 0
					? listUsage({
							env: input.env,
							request: input.request,
							orgId: input.orgId,
							credentialId: input.credential.id,
							packages: checked,
						})
					: Effect.succeed({ usage: [], unreadable: 0 }),
				readEditableHostSettings({
					db: input.env.APP_DB,
					orgId: input.orgId,
					credential: input.credential,
				}).pipe(
					Effect.catch((error: unknown) =>
						Effect.sync(() => {
							Sentry.captureException(error, {
								tags: { scope: 'credentials.detail.hosts' },
								extra: { credentialId: input.credential.id },
							})
							return null
						}),
					),
				),
				showsFillPlacementObservation(input.credential.kind)
					? readFillPlacementObservation(
							input.env.APP_DB,
							input.credential.id,
						).pipe(
							Effect.catch((error: unknown) =>
								Effect.sync(() => {
									Sentry.captureException(error, {
										tags: { scope: 'credentials.detail.fill_placement' },
										extra: { credentialId: input.credential.id },
									})
									return null
								}),
							),
						)
					: Effect.succeed(null),
			],
			{ concurrency: 'unbounded' },
		)
	return {
		id: input.credential.id,
		placeholder: credentialPlaceholder(input.credential),
		grants: grants ?? [],
		grantsUnavailable: grants === null,
		usage: usage.usage,
		usageTruncated:
			!input.credential.packageId && reachable.length > checked.length,
		usageUnreadable: usage.unreadable,
		hostSettings,
		fillPlacementObservation,
	}
})

function showsFillPlacementObservation(
	kind: CredentialListItem['kind'],
): boolean {
	switch (kind) {
		case 'secret':
		case 'oauth':
		case 'url':
		case 'login':
		case 'signing':
			return true
		case 'mcp':
			return false
		default: {
			const exhaustive: never = kind
			return exhaustive
		}
	}
}
