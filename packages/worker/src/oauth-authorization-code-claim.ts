import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { oauthErrorResponse } from '#worker/oauth-device/oauth-errors.ts'
import type { OAuthGrantHelpers } from '#worker/oauth-grants.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

/**
 * Makes MCP OAuth authorization codes single-use across isolates.
 *
 * `@cloudflare/workers-oauth-provider` redeems a code by reading the grant from
 * `OAUTH_KV`, checking the code is unused and writing the consumed grant back,
 * so two concurrent exchanges can both pass the check and both mint tokens.
 * Before the provider sees an `authorization_code` exchange, `/oauth/token`
 * claims the code's hash in D1 (`oauth_authorization_code_claims`); only the
 * INSERT winner is forwarded. A success marks the claim consumed (KV may still
 * serve the unconsumed grant to other colos for a while); a rejection releases
 * it so a wrong verifier cannot burn a code. A loser gets `invalid_grant`, and
 * a replay of a consumed code revokes the grant like the provider's own replay
 * check (RFC 6749 section 4.1.2).
 */

/** How long a pending claim blocks other exchanges if its isolate dies. */
const pendingClaimLeaseMs = 60_000
/** Outlives the provider's 10-minute code TTL and KV propagation. */
const consumedClaimRetentionMs = 60 * 60 * 1000

type AuthorizationCodeParts = { userId: string; grantId: string }

function parseAuthorizationCode(code: string): AuthorizationCodeParts | null {
	const parts = code.split(':')
	const [userId, grantId, secret] = parts
	if (parts.length !== 3 || !userId || !grantId || !secret) return null
	return { userId, grantId }
}

function isoAt(ms: number) {
	return new Date(ms).toISOString()
}

function codeAlreadyUsedResponse() {
	return oauthErrorResponse('invalid_grant', 'Authorization code already used')
}

async function claimAuthorizationCode(input: {
	db: D1Database
	codeHash: string
	now: number
}) {
	const nowIso = isoAt(input.now)
	const claimed = await input.db
		.prepare(
			`INSERT INTO oauth_authorization_code_claims
			 (code_hash, state, expires_at, created_at)
			 VALUES (?, 'pending', ?, ?)
			 ON CONFLICT (code_hash) DO UPDATE SET
				state = excluded.state,
				expires_at = excluded.expires_at,
				created_at = excluded.created_at
			 WHERE oauth_authorization_code_claims.expires_at <= ?
			 RETURNING code_hash`,
		)
		.bind(
			input.codeHash,
			isoAt(input.now + pendingClaimLeaseMs),
			nowIso,
			nowIso,
		)
		.first<{ code_hash: string }>()
	return claimed !== null
}

async function readClaimState(db: D1Database, codeHash: string) {
	const row = await db
		.prepare(
			`SELECT state FROM oauth_authorization_code_claims WHERE code_hash = ?`,
		)
		.bind(codeHash)
		.first<{ state: string }>()
	return row?.state ?? null
}

async function revokeReplayedGrant(env: Env, code: AuthorizationCodeParts) {
	try {
		const helpers = await resolveOAuthHelpers<OAuthGrantHelpers>(env)
		if (!helpers) return
		const { revokeOAuthGrant } = await import('#worker/oauth-grants.ts')
		await revokeOAuthGrant(helpers, code.grantId, code.userId, env.APP_DB)
	} catch (error) {
		reportHandledError('oauth-authorization-code-replay-revoke', error)
	}
}

async function settleClaim(input: {
	db: D1Database
	codeHash: string
	consumed: boolean
	now: number
}) {
	try {
		if (input.consumed) {
			await input.db
				.prepare(
					`UPDATE oauth_authorization_code_claims
					 SET state = 'consumed', expires_at = ?
					 WHERE code_hash = ?`,
				)
				.bind(isoAt(input.now + consumedClaimRetentionMs), input.codeHash)
				.run()
		} else {
			await input.db
				.prepare(
					`DELETE FROM oauth_authorization_code_claims
					 WHERE code_hash = ? AND state = 'pending'`,
				)
				.bind(input.codeHash)
				.run()
		}
		await input.db
			.prepare(
				`DELETE FROM oauth_authorization_code_claims WHERE expires_at <= ?`,
			)
			.bind(isoAt(input.now))
			.run()
	} catch (error) {
		reportHandledError('oauth-authorization-code-claim-settle', error)
	}
}

/**
 * Runs `exchange` only if this request wins the code's claim. Requests without
 * a well-formed code go straight to `exchange` so the provider answers them.
 */
export async function runSingleUseAuthorizationCodeExchange(input: {
	env: Env
	code: string | null
	exchange: () => Promise<Response>
	/** Applied to the responses this guard writes itself (CORS headers). */
	decorateRejection?: (response: Response) => Response
	now?: () => number
}): Promise<Response> {
	const reject = (response: Response) =>
		input.decorateRejection ? input.decorateRejection(response) : response
	const parsed = input.code ? parseAuthorizationCode(input.code) : null
	if (!input.code || !parsed) return input.exchange()
	const now = input.now ?? Date.now
	const db = input.env.APP_DB
	const codeHash = await sha256Hex(input.code)
	let claimed: boolean
	try {
		claimed = await claimAuthorizationCode({ db, codeHash, now: now() })
	} catch (error) {
		reportHandledError('oauth-authorization-code-claim', error)
		return reject(
			oauthErrorResponse(
				'temporarily_unavailable',
				'Authorization code exchange is temporarily unavailable. Try again.',
				503,
			),
		)
	}
	if (!claimed) {
		const state = await readClaimState(db, codeHash).catch((error: unknown) => {
			reportHandledError('oauth-authorization-code-claim-read', error)
			return null
		})
		// A pending winner may still be writing its grant; revoking now could be
		// overwritten by that write, so only a settled replay revokes.
		if (state === 'consumed') await revokeReplayedGrant(input.env, parsed)
		return reject(codeAlreadyUsedResponse())
	}
	let response: Response
	try {
		response = await input.exchange()
	} catch (error) {
		await settleClaim({ db, codeHash, consumed: false, now: now() })
		throw error
	}
	await settleClaim({ db, codeHash, consumed: response.ok, now: now() })
	return response
}
