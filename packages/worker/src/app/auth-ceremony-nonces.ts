import { bytesToBase64Url } from '@kody-internal/shared/base64.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'

/**
 * Server-side single-use nonces for short-lived auth ceremonies whose state
 * rides in a signed cookie (WebAuthn challenge, social-login state). The
 * cookie carries the plaintext nonce; D1 holds only its hash, so a cleared or
 * copied cookie cannot be replayed once the first verify/callback consumes it.
 */
export type AuthCeremonyPurpose = 'webauthn' | 'oauth_login'

function randomNonce() {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	return bytesToBase64Url(bytes)
}

export async function issueAuthCeremonyNonce(input: {
	db: D1Database
	purpose: AuthCeremonyPurpose
	ttlMs: number
	now?: number
}) {
	const now = input.now ?? Date.now()
	const nowIso = new Date(now).toISOString()
	await input.db
		.prepare(`DELETE FROM auth_ceremony_nonces WHERE expires_at <= ?`)
		.bind(nowIso)
		.run()
	const nonce = randomNonce()
	await input.db
		.prepare(
			`INSERT INTO auth_ceremony_nonces
			 (nonce_hash, purpose, expires_at, created_at)
			 VALUES (?, ?, ?, ?)`,
		)
		.bind(
			await sha256Base64Url(nonce),
			input.purpose,
			new Date(now + input.ttlMs).toISOString(),
			nowIso,
		)
		.run()
	return nonce
}

/** Atomic single-use: only one concurrent DELETE wins and receives the row. */
export async function consumeAuthCeremonyNonce(input: {
	db: D1Database
	purpose: AuthCeremonyPurpose
	nonce: string
	now?: number
}) {
	if (!input.nonce) return false
	const now = input.now ?? Date.now()
	const deleted = await input.db
		.prepare(
			`DELETE FROM auth_ceremony_nonces
			 WHERE nonce_hash = ? AND purpose = ? AND expires_at > ?
			 RETURNING nonce_hash`,
		)
		.bind(
			await sha256Base64Url(input.nonce),
			input.purpose,
			new Date(now).toISOString(),
		)
		.first<{ nonce_hash: string }>()
	return Boolean(deleted?.nonce_hash)
}

/** Signed `issuedAt` must be within the ceremony window (small clock skew). */
export function isAuthCeremonyIssuedAtFresh(
	issuedAt: unknown,
	maxAgeMs: number,
	now = Date.now(),
) {
	return (
		typeof issuedAt === 'number' &&
		Number.isFinite(issuedAt) &&
		issuedAt <= now + 60_000 &&
		now - issuedAt < maxAgeMs
	)
}
