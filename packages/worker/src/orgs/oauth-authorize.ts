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
	listOrgsForPerson,
	loadOrgBindingForSlug,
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

export function parseScopedMcpResource(resource: string, origin: string) {
	const { canonicalResource: strippedResource, orgSlug } =
		stripOrgFromResourceUri(resource)
	if (!orgSlug) return null
	const resourceUrl = new URL(strippedResource)
	resourceUrl.searchParams.delete('profile')
	const canonicalResource = mcpOAuthResourceUri(origin)
	if (resourceUrl.href !== canonicalResource) return null
	return { canonicalResource, orgSlug }
}

export function readRequestedAuthorizeOrg(
	authorizeUrl: URL,
	authRequest: AuthRequest,
) {
	const fromAuthorizeUrl = readOrgSlugFromUrl(authorizeUrl)
	const fromResource =
		typeof authRequest.resource === 'string'
			? stripOrgFromResourceUri(authRequest.resource).orgSlug
			: null
	if (fromAuthorizeUrl && fromResource && fromAuthorizeUrl !== fromResource) {
		throw new OrgAuthorizeError(
			'Organization on the authorize URL and OAuth resource do not match.',
		)
	}
	return fromAuthorizeUrl ?? fromResource
}

/**
 * Resolve `?org=` on the authorize URL and OAuth resource, then normalize the
 * resource to the canonical `/mcp` audience.
 * Returns null when neither source names an org.
 */
export async function resolveAuthorizeOrg(input: {
	authorizeUrl?: URL
	env: Env
	request: Request
	authRequest: AuthRequest
	userId: string
}): Promise<AuthorizeOrg | null> {
	const candidate = readRequestedAuthorizeOrg(
		input.authorizeUrl ?? new URL(input.request.url),
		input.authRequest,
	)
	if (typeof input.authRequest.resource === 'string') {
		const stripped = stripOrgFromResourceUri(input.authRequest.resource)
		input.authRequest.resource = stripped.canonicalResource
		const origin = getAppBaseUrl({
			env: input.env,
			requestUrl: input.request.url,
		})
		const canonical = mcpOAuthResourceUri(origin)
		try {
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
		} catch {
			// Leave resource unchanged when it is not a URL we can normalize.
		}
	}

	if (!candidate) return null

	const binding = await loadOrgBindingForSlug(
		input.env.APP_DB,
		input.userId,
		candidate,
	)
	if (!binding) {
		throw new OrgAuthorizeError(
			`You don't have access to @${candidate}. Sign in with an account that can access this organization.`,
		)
	}
	return { orgId: binding.org.id, slug: candidate }
}

export async function resolveAccessibleOrgBySlug(input: {
	db: D1Database
	userId: string
	slug: string
}): Promise<AuthorizeOrg> {
	const slug = normalizeOrgSlug(input.slug)
	if (!slug) {
		throw new OrgAuthorizeError('Organization slug is required.')
	}
	const binding = await loadOrgBindingForSlug(input.db, input.userId, slug)
	if (!binding) {
		throw new OrgAuthorizeError('Organization unavailable.')
	}
	return { orgId: binding.org.id, slug }
}

/**
 * Consent / silent-OIDC org: form slug → `?org=` → sole accessible org.
 * When both form and `?org=`/resource name an org, they must agree.
 */
export async function selectConsentOrg(input: {
	db: D1Database
	userId: string
	formSlug: string | null
	urlOrg: AuthorizeOrg | null
}): Promise<AuthorizeOrg> {
	const formSlug = input.formSlug ? normalizeOrgSlug(input.formSlug) : null
	if (formSlug) {
		const fromForm = await resolveAccessibleOrgBySlug({
			db: input.db,
			userId: input.userId,
			slug: formSlug,
		})
		if (input.urlOrg && input.urlOrg.orgId !== fromForm.orgId) {
			throw new OrgAuthorizeError(
				'Organization on the form and authorize request do not match.',
			)
		}
		return fromForm
	}
	if (input.urlOrg) return input.urlOrg
	const orgs = await listOrgsForPerson(input.db, input.userId)
	if (orgs.length === 1) {
		const sole = orgs[0]
		if (!sole) {
			throw new OrgAuthorizeError(
				'This account has no organization to bind this connection to.',
			)
		}
		return { orgId: sole.id, slug: sole.slug }
	}
	if (orgs.length === 0) {
		throw new OrgAuthorizeError(
			'This account has no organization to bind this connection to.',
		)
	}
	throw new OrgAuthorizeError(
		'Choose an organization before approving this connection.',
	)
}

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
