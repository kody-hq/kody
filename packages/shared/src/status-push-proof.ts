import { toHex } from './hex.ts'
import { timingSafeEqualString } from './timing-safe.ts'

export async function statusHmac(
	secret: string,
	bytes: Uint8Array<ArrayBuffer>,
) {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		{
			name: 'HMAC',
			hash: 'SHA-256',
		},
		false,
		['sign'],
	)
	return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes)))
}

const proofLifetimeMs = 5 * 60_000

function signProof(secret: string, payload: string) {
	return statusHmac(
		secret,
		new TextEncoder().encode(`status-push-enrollment:${payload}`),
	)
}

export async function mintStatusPushProof(secret: string, now = Date.now()) {
	const expiresAt = now + proofLifetimeMs
	const payload = `${expiresAt}.${crypto.randomUUID()}`
	return { proof: `${payload}.${await signProof(secret, payload)}`, expiresAt }
}

export async function validateStatusPushProof(
	proof: string,
	secret: string,
	now = Date.now(),
) {
	const match = /^(\d{13})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(proof)
	if (!match) return null
	const [, expiry, nonce, signature] = match
	const expiresAt = Number(expiry)
	if (expiresAt <= now || expiresAt > now + proofLifetimeMs) return null
	const expected = await signProof(secret, `${expiry}.${nonce}`)
	return (await timingSafeEqualString(expected, signature!))
		? { nonce: nonce!, expiresAt }
		: null
}
