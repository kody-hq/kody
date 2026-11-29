import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { loadOrgBindingForSlug, type OrgBinding } from '#worker/orgs/repo.ts'
import { readOrgSlugFromUrl } from '#universal/org-binding/url.ts'
import {
	orgSlugFromOrgOwnedPath,
	type OrgOwnedAccountSection,
} from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'

export type RequestOrgResolution = OrgBinding | 'personal' | 'denied'

const resolutions = new WeakMap<
	Request,
	Effect.Effect<RequestOrgResolution, unknown>
>()

/** Organization pages and explicit OAuth/download query scopes bind the session principal. */
export const loadRequestOrgResolution = Effect.fn(
	'org-request-binding.loadRequestOrgResolution',
)(function* (
	request: Request,
	env: Env,
	personId: string,
): Effect.fn.Return<RequestOrgResolution, unknown> {
	const cached = resolutions.get(request)
	if (cached) return yield* cached
	const pending = yield* Effect.cached(
		resolveRequestOrg(request, env, personId),
	)
	resolutions.set(request, pending)
	return yield* pending
})

/**
 * Why `/@slug/-/<section>` is closed to this person, or null when it is open.
 */
export function orgSectionDenial(
	resolution: RequestOrgResolution,
	section: OrgOwnedAccountSection,
): string | null {
	if (resolution === 'denied' || resolution === 'personal') {
		return 'Organization unavailable'
	}
	// A grant without a membership is not access to the whole workspace.
	// Connections only lists the viewer's own agents bound to this org, which
	// is how a collaborator starts using what was shared with them. Execution
	// contexts is where a collaborator opts into a machine shared with them;
	// its capabilities authorize every read and write per context.
	if (
		resolution.role == null &&
		section !== 'agents' &&
		section !== 'execution-contexts' &&
		section !== 'files'
	) {
		return 'Organization resources unavailable'
	}
	return null
}

function hasInvalidExplicitOrg(url: URL): boolean {
	return (
		hasExplicitOrgQuery(url.pathname) &&
		url.searchParams.has('org') &&
		readOrgSlugFromUrl(url) === null
	)
}

function orgSlugFromPageUrl(pathname: string): string | null {
	return orgSlugFromOrgOwnedPath(pathname)
}

/** OAuth uses a fixed callback URL, downloads use an explicit org query. */
function hasExplicitOrgQuery(pathname: string) {
	return (
		pathname === routes.connectOauth.href() ||
		pathname === routes.accountMemoriesExport.href()
	)
}
function orgSlugFromExplicitOrgUrl(url: URL): string | null {
	return hasExplicitOrgQuery(url.pathname) ? readOrgSlugFromUrl(url) : null
}

const resolveRequestOrg = Effect.fn('org-request-binding.resolveRequestOrg')(
	function* (
		request: Request,
		env: Env,
		personId: string,
	): Effect.fn.Return<RequestOrgResolution, unknown> {
		const url = new URL(request.url)
		if (hasInvalidExplicitOrg(url)) return 'denied'
		const slug =
			orgSlugFromPageUrl(url.pathname) ?? orgSlugFromExplicitOrgUrl(url)
		if (!slug) return 'personal'
		const binding = yield* legacy('repo.loadOrgBindingForSlug', () =>
			loadOrgBindingForSlug(env.APP_DB, personId, slug),
		)
		return binding ?? 'denied'
	},
)
