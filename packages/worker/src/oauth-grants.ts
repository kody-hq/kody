import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { forgetRefreshFamilyGrant } from '#worker/oauth-refresh-family.ts'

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

export type OAuthGrantPage = {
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

export const listUserOAuthGrants = Effect.fn(
	'oauth-grants.listUserOAuthGrants',
)(function* (
	helpers: OAuthGrantListHelpers,
	userId: string,
): Effect.fn.Return<Array<OAuthGrantListItem>, unknown> {
	const grants = new Array<OAuthGrantListItem>()
	let cursor: string | undefined
	do {
		const page = yield* outbound(
			'oauth-grants.listUserOAuthGrants.listUserGrants',
			() => helpers.listUserGrants(userId, { cursor }),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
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
})

export const listUserOAuthGrantsForClient = Effect.fn(
	'oauth-grants.listUserOAuthGrantsForClient',
)(function* (
	helpers: OAuthGrantListHelpers,
	userId: string,
	clientId: string,
): Effect.fn.Return<Array<OAuthGrantListItem>, unknown> {
	const grants = yield* listUserOAuthGrants(helpers, userId)
	return grants.filter((grant) => grant.clientId === clientId)
})

const maxRevokePasses = 3

export const revokeOAuthGrant = Effect.fn('oauth-grants.revokeOAuthGrant')(
	function* (helpers: OAuthGrantHelpers, grantId: string, userId: string) {
		const result = yield* outbound(
			'oauth-grants.revokeOAuthGrant.revokeGrant',
			() => helpers.revokeGrant(grantId, userId),
			{ timeout: 5000 },
		).pipe(Effect.mapError(outboundCause))
		yield* forgetRefreshFamilyGrant(userId, grantId)
		return result
	},
)

/**
 * Revoke every grant for `userId`. Re-lists after each pass so a grant
 * created while the previous snapshot was being revoked cannot survive.
 * Throws if listing, any revoke, or leftover grants after
 * `maxRevokePasses` fail so password-reset lockout cannot succeed while
 * MCP refresh tokens remain.
 */
export const revokeAllOAuthGrantsForUser = Effect.fn(
	'oauth-grants.revokeAllOAuthGrantsForUser',
)(function* (input: {
	helpers: OAuthGrantHelpers
	userId: string
}): Effect.fn.Return<number, unknown> {
	let revoked = 0
	for (let pass = 0; pass < maxRevokePasses; pass++) {
		const grants = yield* listUserOAuthGrants(input.helpers, input.userId)
		if (grants.length === 0) return revoked
		for (const grant of grants) {
			yield* revokeOAuthGrant(input.helpers, grant.id, input.userId)
			revoked += 1
		}
	}
	const leftover = yield* listUserOAuthGrants(input.helpers, input.userId)
	if (leftover.length > 0) {
		return yield* Effect.fail(new Error('oauth_grants_still_present'))
	}
	return revoked
})

/**
 * Best-effort revoke used by account deletion: listing or per-grant failures
 * become warnings so the rest of the cascade can continue.
 */
export const revokeAllOAuthGrantsBestEffort = Effect.fn(
	'oauth-grants.revokeAllOAuthGrantsBestEffort',
)(function* (input: {
	helpers: OAuthGrantHelpers
	userId: string
	warnings: Array<string>
}): Effect.fn.Return<number, unknown> {
	let cursor: string | undefined
	let revoked = 0
	while (true) {
		let page!: OAuthGrantPage
		const result1 = yield* Effect.gen(function* () {
			page = yield* outbound(
				'oauth-grants.revokeAllOAuthGrantsBestEffort.listUserGrants',
				() => input.helpers.listUserGrants(input.userId, { cursor }),
				{ timeout: 5000 },
			).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause2) =>
				Cause.hasInterrupts(cause2)
					? Effect.failCause(cause2)
					: Effect.sync(() => {
							const error = Cause.squash(cause2)
							input.warnings.push(
								`OAuth grant listing failed; revoked ${revoked} grant(s) before the failure: ${getErrorMessage(error)}`,
							)
							return { value: revoked } as const
						}),
			),
		)
		if (result1) return result1.value
		for (const grant of page.items) {
			yield* Effect.gen(function* () {
				yield* revokeOAuthGrant(input.helpers, grant.id, input.userId)
				revoked += 1
			}).pipe(
				Effect.catchCause((cause4) =>
					Cause.hasInterrupts(cause4)
						? Effect.failCause(cause4)
						: Effect.sync(() => {
								const error = Cause.squash(cause4)
								input.warnings.push(
									`OAuth grant revoke failed for grant ${grant.id}: ${getErrorMessage(error)}`,
								)
							}),
				),
			)
		}
		if (!page.cursor) return revoked
		cursor = page.cursor
	}
})
