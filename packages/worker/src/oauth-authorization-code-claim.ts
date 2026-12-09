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
 * Before the provider sees an `authorization_code` exchange whose code matches
 * a live grant, `/oauth/token` claims the code's hash in D1
 * (`oauth_authorization_code_claims`); only the claim holder is forwarded.
 *
 * - A provider 4xx releases the claim, so a wrong verifier cannot burn a code.
 *   A success, 5xx or throw marks it consumed: the provider may already have
 *   written the consumed grant, which KV can serve stale to other colos.
 * - A loser to a pending claim gets `invalid_grant`. A replay of a consumed
 *   code goes to the provider, which authenticates the client and revokes the
 *   grant (RFC 6749 section 4.1.2); if stale KV lets it mint again, those tokens
 *   are revoked with the grant and never returned.
 * - The provider commits a redemption by writing the grant. The holder's
 *   exchange writes it through a fenced `OAUTH_KV` that renews the lease before
 *   the write starts, so a holder whose lease already expired never commits; a
 *   request that took over redeems the code alone. KV has no conditional
 *   write: a grant write that stalls past the renewed lease can still land
 *   after a takeover. That costs the replacement its refresh token, never a
 *   second redemption.
 * - A holder that loses its lease after committing does not return its
 *   tokens and deletes only its own access token. Grant-wide revocation would
 *   also revoke the replacement's tokens, and its refresh token was never
 *   disclosed.
 */

/** How long a pending claim blocks other exchanges if its isolate dies. */
const pendingClaimLeaseMs = 60_000
/** Outlives the provider's 10-minute code TTL and KV propagation. */
const consumedClaimRetentionMs = 60 * 60 * 1000

type AuthorizationCodeParts = { userId: string; grantId: string }

type ClaimResult =
	| { kind: 'won'; claimId: string }
	| { kind: 'pending' }
	| { kind: 'consumed' }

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

function temporarilyUnavailableResponse() {
	return oauthErrorResponse(
		'temporarily_unavailable',
		'Authorization code exchange is temporarily unavailable. Try again.',
		503,
	)
}

/**
 * Whether `code` is the current code of a stored grant, so codes that cannot
 * redeem anything never write a claim. Same check as the provider's
 * `authCodeId` (SHA-256 hex of the code).
 */
async function codeMatchesStoredGrant(
	env: Env,
	code: AuthorizationCodeParts,
	codeHash: string,
) {
	if (!env.OAUTH_KV) throw new Error('OAUTH_KV is not bound')
	const grant = await env.OAUTH_KV.get<{ authCodeId?: unknown }>(
		`grant:${code.userId}:${code.grantId}`,
		{ type: 'json' },
	)
	return grant?.authCodeId === codeHash
}

async function claimAuthorizationCode(input: {
	db: D1Database
	codeHash: string
	now: number
}): Promise<ClaimResult> {
	const nowIso = isoAt(input.now)
	const claimId = crypto.randomUUID()
	const claimed = await input.db
		.prepare(
			`INSERT INTO oauth_authorization_code_claims
			 (code_hash, claim_id, state, expires_at, created_at)
			 VALUES (?, ?, 'pending', ?, ?)
			 ON CONFLICT (code_hash) DO UPDATE SET
				claim_id = excluded.claim_id,
				state = excluded.state,
				expires_at = excluded.expires_at,
				created_at = excluded.created_at
			 WHERE oauth_authorization_code_claims.expires_at <= ?
			 RETURNING claim_id`,
		)
		.bind(
			input.codeHash,
			claimId,
			isoAt(input.now + pendingClaimLeaseMs),
			nowIso,
			nowIso,
		)
		.first<{ claim_id: string }>()
	if (claimed?.claim_id === claimId) return { kind: 'won', claimId }
	const row = await input.db
		.prepare(
			`SELECT state FROM oauth_authorization_code_claims WHERE code_hash = ?`,
		)
		.bind(input.codeHash)
		.first<{ state: string }>()
	return row?.state === 'consumed' ? { kind: 'consumed' } : { kind: 'pending' }
}

/**
 * Renews a held pending claim, so its holder may commit. False when the lease
 * already expired or another request took the claim over.
 */
async function renewClaim(input: {
	db: D1Database
	codeHash: string
	claimId: string
	now: number
}) {
	const row = await input.db
		.prepare(
			`UPDATE oauth_authorization_code_claims
			 SET expires_at = ?
			 WHERE code_hash = ? AND claim_id = ? AND state = 'pending'
				AND expires_at > ?
			 RETURNING code_hash`,
		)
		.bind(
			isoAt(input.now + pendingClaimLeaseMs),
			input.codeHash,
			input.claimId,
			isoAt(input.now),
		)
		.first<{ code_hash: string }>()
	return row !== null
}

class AuthorizationCodeLeaseLostError extends Error {
	constructor() {
		super('Authorization code claim lease was lost before the grant write.')
	}
}

/** `env` whose `OAUTH_KV` renews the claim before writing `grantKey`. */
function fenceGrantWrite(
	env: Env,
	grantKey: string,
	renew: () => Promise<boolean>,
	onLeaseLost: () => void,
): Env {
	const kv = env.OAUTH_KV
	if (!kv) return env
	const fencedKv = new Proxy(kv, {
		get(target, property) {
			if (property === 'put') {
				return async (key: string, ...rest: Array<unknown>) => {
					if (key === grantKey && !(await renew())) {
						onLeaseLost()
						throw new AuthorizationCodeLeaseLostError()
					}
					return (target.put as (...args: Array<unknown>) => unknown)(
						key,
						...rest,
					)
				}
			}
			const value = Reflect.get(target, property, target) as unknown
			return typeof value === 'function' ? value.bind(target) : value
		},
	})
	return new Proxy(env, {
		get(target, property) {
			return property === 'OAUTH_KV'
				? fencedKv
				: Reflect.get(target, property, target)
		},
	})
}

/** Deletes the access token a successful exchange minted, keeping the grant. */
async function deleteMintedAccessToken(
	env: Env,
	code: AuthorizationCodeParts,
	response: Response,
) {
	try {
		const body = await response.clone().json<{ access_token?: unknown }>()
		if (typeof body.access_token !== 'string') return
		const tokenId = await sha256Hex(body.access_token)
		await env.OAUTH_KV?.delete(
			`token:${code.userId}:${code.grantId}:${tokenId}`,
		)
	} catch (error) {
		reportHandledError('oauth-authorization-code-token-delete', error)
	}
}

async function revokeGrant(env: Env, code: AuthorizationCodeParts) {
	try {
		const helpers = await resolveOAuthHelpers<OAuthGrantHelpers>(env)
		if (!helpers) return
		const { revokeOAuthGrant } = await import('#worker/oauth-grants.ts')
		await revokeOAuthGrant(helpers, code.grantId, code.userId, env.APP_DB)
	} catch (error) {
		reportHandledError('oauth-authorization-code-revoke', error)
	}
}

/**
 * Settles a won claim. Returns false when the lease was lost to another
 * request, so the caller must not hand out what its exchange minted.
 */
async function settleClaim(input: {
	db: D1Database
	codeHash: string
	claimId: string
	consumed: boolean
	now: number
}) {
	let held = true
	try {
		if (input.consumed) {
			const row = await input.db
				.prepare(
					`UPDATE oauth_authorization_code_claims
					 SET state = 'consumed', expires_at = ?
					 WHERE code_hash = ? AND claim_id = ?
					 RETURNING code_hash`,
				)
				.bind(
					isoAt(input.now + consumedClaimRetentionMs),
					input.codeHash,
					input.claimId,
				)
				.first<{ code_hash: string }>()
			held = row !== null
		} else {
			await input.db
				.prepare(
					`DELETE FROM oauth_authorization_code_claims
					 WHERE code_hash = ? AND claim_id = ?`,
				)
				.bind(input.codeHash, input.claimId)
				.run()
		}
		await input.db
			.prepare(
				`DELETE FROM oauth_authorization_code_claims WHERE expires_at <= ?`,
			)
			.bind(isoAt(input.now))
			.run()
	} catch (error) {
		// The pending claim then blocks the code until its lease expires.
		reportHandledError('oauth-authorization-code-claim-settle', error)
	}
	return held
}

/**
 * Runs `exchange` only if this request may redeem the code. Requests without a
 * well-formed code go straight to `exchange` so the provider answers them.
 */
export async function runSingleUseAuthorizationCodeExchange(input: {
	env: Env
	code: string | null
	/** Runs the provider with `env`, whose grant write is fenced by the claim. */
	exchange: (env: Env) => Promise<Response>
	/** Applied to the responses this guard writes itself (CORS headers). */
	decorateRejection?: (response: Response) => Response
	now?: () => number
}): Promise<Response> {
	const reject = (response: Response) =>
		input.decorateRejection ? input.decorateRejection(response) : response
	const parsed = input.code ? parseAuthorizationCode(input.code) : null
	if (!input.code || !parsed) return input.exchange(input.env)
	const now = input.now ?? Date.now
	const db = input.env.APP_DB
	const codeHash = await sha256Hex(input.code)
	let claim: ClaimResult
	try {
		if (!(await codeMatchesStoredGrant(input.env, parsed, codeHash))) {
			return reject(
				oauthErrorResponse('invalid_grant', 'Invalid authorization code'),
			)
		}
		claim = await claimAuthorizationCode({ db, codeHash, now: now() })
	} catch (error) {
		reportHandledError('oauth-authorization-code-claim', error)
		return reject(temporarilyUnavailableResponse())
	}
	// The holder may still be writing its grant; nothing to revoke safely yet.
	if (claim.kind === 'pending') return reject(codeAlreadyUsedResponse())
	if (claim.kind === 'consumed') {
		const response = await input.exchange(input.env)
		if (!response.ok) return response
		await revokeGrant(input.env, parsed)
		return reject(codeAlreadyUsedResponse())
	}
	const { claimId } = claim
	let leaseLost = false
	const fencedEnv = fenceGrantWrite(
		input.env,
		`grant:${parsed.userId}:${parsed.grantId}`,
		() => renewClaim({ db, codeHash, claimId, now: now() }),
		() => {
			leaseLost = true
		},
	)
	let response: Response
	try {
		response = await input.exchange(fencedEnv)
	} catch (error) {
		if (leaseLost) return reject(codeAlreadyUsedResponse())
		await settleClaim({ db, codeHash, claimId, consumed: true, now: now() })
		throw error
	}
	// The fence stopped the grant write, so this exchange redeemed nothing.
	if (leaseLost) {
		await settleClaim({ db, codeHash, claimId, consumed: false, now: now() })
		return reject(codeAlreadyUsedResponse())
	}
	const rejectedByProvider = response.status >= 400 && response.status < 500
	const held = await settleClaim({
		db,
		codeHash,
		claimId,
		consumed: !rejectedByProvider,
		now: now(),
	})
	if (!held && response.ok) {
		await deleteMintedAccessToken(input.env, parsed, response)
		return reject(codeAlreadyUsedResponse())
	}
	return response
}
