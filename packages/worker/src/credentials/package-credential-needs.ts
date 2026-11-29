import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
	resolveStoredMapping,
	type CredentialMappingRow,
} from './credential-mappings.ts'
import { mappedCredentialFitsNeed } from './credential-need-fit.ts'
import { loadPublishedCredentialNeeds } from './credential-needs-closure.ts'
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
): {
	status: NeedStatus
	autoPick: string | null
	source: 'mine' | 'org' | 'auto' | 'visitor'
} {
	// Each visitor picks on consent; the caller's own defaults never fill it.
	if (need.supplier === 'executor') {
		return { status: 'executor_supplied', autoPick: null, source: 'visitor' }
	}
	const layer = (target: 'mine' | 'org') =>
		rows.find((row) => row.needKey === need.key && row.target.target === target)
			?.credentialIds ?? null
	const stored = resolveStoredMapping({
		trigger: null,
		mine: layer('mine'),
		org: layer('org'),
		usable,
		accepts: (credential) => mappedCredentialFitsNeed(credential, need),
	})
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
	if (stored?.status === 'none') {
		return {
			status: 'unbound',
			autoPick: null,
			source: stored.source === 'mine' ? 'mine' : 'org',
		}
	}
	const resolution = resolveNeedCandidates(
		need,
		need.supplier === 'publisher'
			? usable.filter((credential) => credential.scope === 'org')
			: usable,
	)
	return {
		status: resolution.status,
		autoPick: resolution.autoPick?.name ?? null,
		source: 'auto',
	}
}

export const describePackageCredentialNeeds = Effect.fn(
	'package-credential-needs.describePackageCredentialNeeds',
)(function* (input: {
	env: Env
	request: RequestContext
	ownerUserId: string
	sourceId: string
	/** Saved package id so Keys bound to this package can fill its needs. */
	packageId: string
	/** The caller's already-read flag result, so the needs agree with it. */
	supplierSemanticsEnabled?: boolean
	/**
	 * The source row to read the needs at, for a caller that describes a
	 * commit other than the latest publish (the serving commit while a publish
	 * is held for approval). Omit to read the latest publish.
	 */
	source?: EntitySourceRow
}) {
	return yield* Effect.gen(function* () {
		const needs = savedCredentialNeeds(
			yield* legacy('loadPublishedCredentialNeeds', () =>
				loadPublishedCredentialNeeds({
					env: input.env,
					userId: input.ownerUserId,
					sourceId: input.sourceId,
					...(input.source ? { source: input.source } : {}),
					request: input.request,
					supplierSemanticsEnabled: input.supplierSemanticsEnabled,
				}),
			),
		)
		if (needs.length === 0) return []
		const [usable, rows] = yield* Effect.all(
			[
				legacy('listUsableCredentials', () =>
					listUsableCredentials({
						env: input.env,
						request: input.request,
						packageId: input.packageId,
					}),
				),
				legacy('loadCredentialMappings', () =>
					loadCredentialMappings({
						db: input.env.APP_DB,
						// Same scope a run reads (credential-client resolveMappedNeed).
						orgId: input.request.org.id,
						packageId: input.packageId,
						personId: input.request.actor?.userId ?? null,
					}),
				),
			],
			{ concurrency: 'unbounded' },
		)
		return needs.map((need) => {
			const resolution = resolveNeedCandidates(need, usable)
			return {
				...need,
				...resolveNeedForCaller(need, usable, rows),
				// Provider matches only. Same-kind credentials with no provider
				// are counted, not listed, so a GitHub need does not list every
				// unlabeled Key.
				possibleMatchCount: resolution.possibleMatches.filter(
					(option) => need.supplier !== 'publisher' || option.scope === 'org',
				).length,
				yourOptions: resolution.candidates
					.filter(
						(option) => need.supplier !== 'publisher' || option.scope === 'org',
					)
					.map((option) => ({
						name: option.name,
						scope: option.scope,
						...(option.scope === 'org' && input.request.org.slug
							? { org: input.request.org.slug }
							: {}),
						hosts: option.hosts,
					})),
			}
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.sync(() => {
				const error = Cause.squash(cause)
				// packageGet keeps working when needs cannot be read.
				Sentry.captureException(error, {
					tags: { scope: 'packages.get.credential-needs' },
					extra: { sourceId: input.sourceId },
				})
				return []
			}),
		),
	)
})
