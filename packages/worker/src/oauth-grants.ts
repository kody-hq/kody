import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { forgetRefreshFamilyGrant } from '#worker/oauth-refresh-family.ts'
import { invalidateMcpTasksForGrant } from '#mcp/tasks/store.ts'

export async function oauthGrantExists(
	env: Env,
	userId: string,
	grantId: string,
) {
	return (await env.OAUTH_KV?.get(`grant:${userId}:${grantId}`)) != null
}

export type OAuthGrantListItem = {
	id: string
	clientId: string
	scope: Array<string>
	createdAt?: number
	redirectUri?: string
	metadata?: unknown
}

export type OAuthClientInfo = {
	clientId: string
	clientName?: string
	redirectUris?: Array<string>
	clientUri?: string
}

type OAuthGrantPage = {
	items: Array<OAuthGrantListItem>
	cursor?: string
}

export type OAuthGrantListHelpers = {
	listUserGrants(
		userId: string,
		options?: { cursor?: string },
	): Promise<OAuthGrantPage>
	lookupClient?(clientId: string): Promise<OAuthClientInfo | null>
}

export type OAuthGrantHelpers = OAuthGrantListHelpers & {
	revokeGrant(grantId: string, userId: string): Promise<unknown>
}

export async function listUserOAuthGrants(
	helpers: OAuthGrantListHelpers,
	userId: string,
): Promise<Array<OAuthGrantListItem>> {
	const grants = new Array<OAuthGrantListItem>()
	let cursor: string | undefined
	do {
		const page = await helpers.listUserGrants(userId, { cursor })
		for (const grant of page.items) {
			if (!grant.id) continue
			const clientId = grant.clientId?.trim() ?? ''
			grants.push({
				id: grant.id,
				clientId,
				scope: Array.isArray(grant.scope) ? grant.scope : [],
				...(typeof grant.createdAt === 'number'
					? { createdAt: grant.createdAt }
					: {}),
				...(typeof grant.redirectUri === 'string' && grant.redirectUri
					? { redirectUri: grant.redirectUri }
					: {}),
				...(grant.metadata === undefined ? {} : { metadata: grant.metadata }),
			})
		}
		cursor = page.cursor
	} while (cursor)
	return grants
}

export async function listUserOAuthGrantsForClient(
	helpers: OAuthGrantListHelpers,
	userId: string,
	clientId: string,
): Promise<Array<OAuthGrantListItem>> {
	const grants = await listUserOAuthGrants(helpers, userId)
	return grants.filter((grant) => grant.clientId === clientId)
}

const maxRevokePasses = 3

export async function revokeOAuthGrant(
	helpers: OAuthGrantHelpers,
	grantId: string,
	userId: string,
	db?: D1Database,
) {
	try {
		const result = await helpers.revokeGrant(grantId, userId)
		await forgetRefreshFamilyGrant(userId, grantId)
		return result
	} finally {
		if (db) await invalidateMcpTasksForGrant(db, userId, grantId)
	}
}

/**
 * Revoke every grant for `userId`. Re-lists after each pass so a grant
 * created while the previous snapshot was being revoked cannot survive.
 * Throws if listing, any revoke, or leftover grants after
 * `maxRevokePasses` fail so password-reset lockout cannot succeed while
 * MCP refresh tokens remain.
 */
export async function revokeAllOAuthGrantsForUser(input: {
	helpers: OAuthGrantHelpers
	userId: string
	db?: D1Database
}): Promise<number> {
	let revoked = 0
	for (let pass = 0; pass < maxRevokePasses; pass++) {
		const grants = await listUserOAuthGrants(input.helpers, input.userId)
		if (grants.length === 0) return revoked
		for (const grant of grants) {
			await revokeOAuthGrant(input.helpers, grant.id, input.userId, input.db)
			revoked += 1
		}
	}
	const leftover = await listUserOAuthGrants(input.helpers, input.userId)
	if (leftover.length > 0) {
		throw new Error('oauth_grants_still_present')
	}
	return revoked
}

/**
 * Best-effort revoke used by account deletion: listing or per-grant failures
 * become warnings so the rest of the cascade can continue.
 */
export async function revokeAllOAuthGrantsBestEffort(input: {
	helpers: OAuthGrantHelpers
	userId: string
	db?: D1Database
	warnings: Array<string>
}): Promise<number> {
	let cursor: string | undefined
	let revoked = 0
	while (true) {
		let page: OAuthGrantPage
		try {
			page = await input.helpers.listUserGrants(input.userId, { cursor })
		} catch (error) {
			input.warnings.push(
				`OAuth grant listing failed; revoked ${revoked} grant(s) before the failure: ${getErrorMessage(error)}`,
			)
			return revoked
		}
		for (const grant of page.items) {
			try {
				await revokeOAuthGrant(input.helpers, grant.id, input.userId, input.db)
				revoked += 1
			} catch (error) {
				input.warnings.push(
					`OAuth grant revoke failed for grant ${grant.id}: ${getErrorMessage(error)}`,
				)
			}
		}
		if (!page.cursor) return revoked
		cursor = page.cursor
	}
}
