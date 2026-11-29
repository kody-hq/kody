import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { filesWorkspaceOverride } from '#worker/files/feature.ts'
/**
 * Per-request feature-flag evaluation cache.
 *
 * Used by `loadSessionInfo` (SSR app shell + `/session` refresh) so flag
 * evaluation happens at most once per HTTP request. Authenticated HTML pages
 * opt in via `readAuthenticatedAppUser({ prefetchFeatureFlags: true })` as
 * soon as the user id is known so `renderAppPage` awaits an already-in-flight
 * promise while the handler loads page data. MCP, package-app, and JSON API
 * auth paths do not start this load. Anonymous callers still receive registry
 * defaults without touching D1.
 *
 * Evaluation also records success-metric exposures for measured flags (see
 * `#worker/feature-flags/exposure.ts`), which is why authenticated
 * evaluation needs the caller's stable user id alongside the numeric one.
 *
 * On evaluation failure for an authenticated user, every flag is forced off
 * (fail closed) so a default-on registry flag cannot bypass a kill switch when
 * D1 is unavailable. Anonymous requests still use registry defaults.
 *
 * Org context: the org in the page path (`/@slug/...`), so per-org rows apply
 * on that org's pages for its members. Pages outside an org path have no org
 * context and ignore org rows.
 */

import { recordFeatureFlagExposures } from '#worker/feature-flags/exposure.ts'
import { getFeatureFlagEvaluationsForUser } from '#worker/feature-flags/service.ts'
import { getOrgBySlug } from '#worker/orgs/repo.ts'
import {
	featureFlagDefinitions,
	featureFlagKeys,
	type FeatureFlagKey,
} from '#universal/feature-flags/registry.ts'

export type EvaluatedFeatureFlags = Record<FeatureFlagKey, boolean>

export type FeatureFlagRequestUser = {
	userId: number
	stableUserId: string
}

const requestFeatureFlagsStore = new WeakMap<
	Request,
	Map<string, Effect.Effect<EvaluatedFeatureFlags, unknown>>
>()

const orgPathPattern = /^\/@([^/]+)(?:\/|$)/

/** Org slug of an org-scoped page path (`/@slug/...`), else null. */
export function featureFlagOrgSlugFromPathname(pathname: string) {
	const match = orgPathPattern.exec(pathname)
	if (!match?.[1]) return null
	return Result.match(
		Result.try(() => {
			return decodeURIComponent(match[1]!).trim().toLowerCase() || null
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return null
			},
		},
	)
}

function requestPathname(request: Request) {
	return Result.match(
		Result.try(() => {
			return new URL(request.url).pathname
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return '/'
			},
		},
	)
}

function defaultFeatureFlags(): EvaluatedFeatureFlags {
	const flags = {} as EvaluatedFeatureFlags
	for (const definition of featureFlagDefinitions) {
		flags[definition.key] = definition.defaultEnabled
	}
	return flags
}

function disabledFeatureFlags(): EvaluatedFeatureFlags {
	const flags = {} as EvaluatedFeatureFlags
	for (const key of featureFlagKeys) {
		flags[key] = false
	}
	return flags
}

const resolveRequestFeatureFlags = Effect.fn(
	'request-feature-flags-cache.resolveRequestFeatureFlags',
)(function* (
	env: Env,
	user: FeatureFlagRequestUser | null,
	orgSlug: string | null,
): Effect.fn.Return<EvaluatedFeatureFlags, unknown> {
	if (user === null) {
		return defaultFeatureFlags()
	}
	return yield* Effect.gen(function* () {
		const org = orgSlug
			? yield* legacy('repo.getOrgBySlug', () =>
					getOrgBySlug(env.APP_DB, orgSlug),
				)
			: null
		const evaluations = yield* legacy(
			'service.getFeatureFlagEvaluationsForUser',
			() =>
				getFeatureFlagEvaluationsForUser(
					env.APP_DB,
					user.userId,
					org ? { orgId: org.id } : null,
				),
		)
		yield* legacy('exposure.recordFeatureFlagExposures', () =>
			recordFeatureFlagExposures(env, {
				stableUserId: user.stableUserId,
				evaluations,
			}),
		)
		const flags = {} as EvaluatedFeatureFlags
		for (const key of featureFlagKeys) {
			flags[key] = evaluations[key].enabled
		}
		flags['files-workspace'] =
			filesWorkspaceOverride(env) ?? flags['files-workspace']
		return flags
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.interrupt
				const error = Cause.squash(cause)
				console.error(
					'Failed to load feature flags for authenticated user:',
					error,
				)
				return disabledFeatureFlags()
			}),
		),
	)
})

/**
 * `pathname` is the page being rendered when it differs from `request.url`
 * (the shell server function); it supplies the org context.
 */
export const loadRequestFeatureFlags = Effect.fn(
	'request-feature-flags-cache.loadRequestFeatureFlags',
)(function* (
	request: Request,
	env: Env,
	user: FeatureFlagRequestUser | null,
	pathname: string = requestPathname(request),
): Effect.fn.Return<EvaluatedFeatureFlags, unknown> {
	const orgSlug = featureFlagOrgSlugFromPathname(pathname)
	let byOrg = requestFeatureFlagsStore.get(request)
	if (!byOrg) {
		byOrg = new Map()
		requestFeatureFlagsStore.set(request, byOrg)
	}
	const cacheKey = orgSlug ?? ''
	let pending = byOrg.get(cacheKey)
	if (!pending) {
		pending = yield* Effect.cached(
			resolveRequestFeatureFlags(env, user, orgSlug),
		)
		byOrg.set(cacheKey, pending)
	}
	return yield* pending
})

/**
 * Start flag evaluation for an authenticated first-party HTML render so
 * `loadSessionInfo` can await an already-in-flight promise. Callers opt in
 * explicitly. No-ops for test stubs whose D1 fake has no `prepare`/`batch`.
 */
export const prefetchRequestFeatureFlagsForHtmlPage = Effect.fn(
	'request-feature-flags-cache.prefetchRequestFeatureFlagsForHtmlPage',
)(function* (request: Request, env: Env, user: FeatureFlagRequestUser) {
	if (
		typeof env.APP_DB?.prepare !== 'function' ||
		typeof env.APP_DB.batch !== 'function'
	) {
		return
	}
	// Overlap flag evaluation with page-data loading. `loadSessionInfo`
	// joins the same cached evaluation.
	yield* Effect.forkDetach(
		loadRequestFeatureFlags(request, env, user).pipe(
			Effect.catchCause(() => Effect.void),
		),
	)
})

/** True when this request already resolved (and recorded) feature-flag exposures. */
export function hasResolvedRequestFeatureFlags(request: Request): boolean {
	return requestFeatureFlagsStore.has(request)
}
