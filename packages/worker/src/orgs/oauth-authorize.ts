import * as Effect from 'effect/Effect'
import {
	normalizeOrgSlug,
	readOrgSlugFromUrl,
	stripOrgFromResourceUri,
} from '#universal/org-binding/url.ts'
import type { AuthRequest } from '@cloudflare/workers-oauth-provider'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { mcpOAuthResourceUri } from '#worker/oauth-provider-options.ts'
import { OrgAuthorizeError } from '#worker/orgs/authorize-error.ts'
import {
	getOrgBySlug,
	listOrgsForPerson,
	loadOrgBindingForOrg,
	type PersonOrg,
} from '#worker/orgs/repo.ts'

export type AuthorizeOrg = {
	orgId: string
	slug: string
}

export type AuthorizeConsentOrg = {
	slug: string
	displayName: string | null
	role: string | null
}

/**
 * Resolve `?org=` on the authorize URL and OAuth resource, then normalize the
 * resource to the canonical `/mcp` audience.
 * Returns null when neither source names an org.
 */
export const resolveAuthorizeOrg = Effect.fn(
	'orgs/oauth-authorize.resolveAuthorizeOrg',
)(function* (input: {
	authorizeUrl?: URL
	env: Env
	request: Request
	authRequest: AuthRequest
	userId: string
}): Effect.fn.Return<AuthorizeOrg | null, unknown> {
	const fromAuthorizeUrl = readOrgSlugFromUrl(
		input.authorizeUrl?.href ?? input.request.url,
	)
	let fromResource: string | null = null
	if (typeof input.authRequest.resource === 'string') {
		const stripped = stripOrgFromResourceUri(input.authRequest.resource)
		fromResource = stripped.orgSlug
		input.authRequest.resource = stripped.canonicalResource
		const origin = getAppBaseUrl({
			env: input.env,
			requestUrl: input.request.url,
		})
		const canonical = mcpOAuthResourceUri(origin)
		yield* Effect.gen(function* () {
			const resourceUrl = new URL(stripped.canonicalResource)
			const canonicalUrl = new URL(canonical)
			// Retired connection profiles used `?profile=`; old client URLs may
			// still carry it, and it must not change the `/mcp` audience.
			resourceUrl.searchParams.delete('profile')
			if (
				resourceUrl.searchParams.size === 0 &&
				resourceUrl.origin === canonicalUrl.origin &&
				resourceUrl.pathname.replace(/\/$/, '') ===
					canonicalUrl.pathname.replace(/\/$/, '')
			) {
				input.authRequest.resource = canonical
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					void cause

					// Leave resource unchanged when it is not a URL we can normalize.
				}),
			),
		)
	}

	if (fromAuthorizeUrl && fromResource && fromAuthorizeUrl !== fromResource) {
		return yield* Effect.fail(
			new OrgAuthorizeError(
				'Organization on the authorize URL and OAuth resource do not match.',
			),
		)
	}

	const candidate = fromAuthorizeUrl ?? fromResource
	if (!candidate) return null

	return yield* resolveAccessibleOrgBySlug({
		db: input.env.APP_DB,
		userId: input.userId,
		slug: candidate,
	})
})

export const resolveAccessibleOrgBySlug = Effect.fn(
	'orgs/oauth-authorize.resolveAccessibleOrgBySlug',
)(function* (input: {
	db: D1Database
	userId: string
	slug: string
}): Effect.fn.Return<AuthorizeOrg, unknown> {
	const slug = normalizeOrgSlug(input.slug)
	if (!slug) {
		return yield* Effect.fail(
			new OrgAuthorizeError('Organization slug is required.'),
		)
	}
	const org = yield* getOrgBySlug(input.db, slug)
	if (!org) {
		return yield* Effect.fail(
			new OrgAuthorizeError(`Organization @${slug} was not found.`),
		)
	}
	const binding = yield* loadOrgBindingForOrg(input.db, input.userId, org.id)
	if (!binding) {
		return yield* Effect.fail(
			new OrgAuthorizeError(`You do not have access to organization @${slug}.`),
		)
	}
	return { orgId: org.id, slug: org.slug }
})

/**
 * Consent / silent-OIDC org: form slug → `?org=` → sole accessible org.
 * When both form and `?org=`/resource name an org, they must agree.
 */
export const selectConsentOrg = Effect.fn(
	'orgs/oauth-authorize.selectConsentOrg',
)(function* (input: {
	db: D1Database
	userId: string
	formSlug: string | null
	urlOrg: AuthorizeOrg | null
}): Effect.fn.Return<AuthorizeOrg, unknown> {
	const formSlug = input.formSlug ? normalizeOrgSlug(input.formSlug) : null
	if (formSlug) {
		const fromForm = yield* resolveAccessibleOrgBySlug({
			db: input.db,
			userId: input.userId,
			slug: formSlug,
		})
		if (input.urlOrg && input.urlOrg.orgId !== fromForm.orgId) {
			return yield* Effect.fail(
				new OrgAuthorizeError(
					'Organization on the form and authorize request do not match.',
				),
			)
		}
		return fromForm
	}
	if (input.urlOrg) return input.urlOrg
	const orgs = yield* listOrgsForPerson(input.db, input.userId)
	if (orgs.length === 1) {
		const sole = orgs[0]
		if (!sole) {
			return yield* Effect.fail(
				new OrgAuthorizeError(
					'This account has no organization to bind this connection to.',
				),
			)
		}
		return { orgId: sole.id, slug: sole.slug }
	}
	if (orgs.length === 0) {
		return yield* Effect.fail(
			new OrgAuthorizeError(
				'This account has no organization to bind this connection to.',
			),
		)
	}
	return yield* Effect.fail(
		new OrgAuthorizeError(
			'Choose an organization before approving this connection.',
		),
	)
})

export function selectConsentOrgsForLoader(
	accessible: ReadonlyArray<PersonOrg>,
	requestedSlug: string | null,
): {
	orgs: Array<AuthorizeConsentOrg>
	selectedOrgSlug: string | null
} {
	const orgs = accessible.map((org) => ({
		slug: org.slug,
		displayName: org.display_name,
		role: org.role,
	}))
	const requested = requestedSlug ? normalizeOrgSlug(requestedSlug) : null
	if (requested && orgs.some((org) => org.slug === requested)) {
		return { orgs, selectedOrgSlug: requested }
	}
	if (orgs.length === 1) {
		return { orgs, selectedOrgSlug: orgs[0]?.slug ?? null }
	}
	return { orgs, selectedOrgSlug: null }
}

export function readOrgSlugFromForm(formData: FormData): string | null {
	const value = formData.get('org')
	if (typeof value !== 'string') return null
	const slug = normalizeOrgSlug(value)
	return slug.length > 0 ? slug : null
}

export { stripLoginFromAuthorizePrompt } from '#universal/safe-redirect.ts'
