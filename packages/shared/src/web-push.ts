/**
 * Web push delivery with VAPID (RFC 8292) and aes128gcm payload encryption
 * (RFC 8291), on WebCrypto so it runs in Workers without a Node polyfill.
 */

export type WebPushSubscriptionKeys = {
	endpoint: string
	/** Browser's P-256 public key, base64url uncompressed point. */
	p256dh: string
	/** Browser's 16-byte auth secret, base64url. */
	auth: string
}

const pushServiceHostPattern =
	/(^|\.)(googleapis\.com|mozilla\.com|mozaws\.net|push\.apple\.com|notify\.windows\.com)$/

export function isAllowedPushEndpoint(endpoint: string): boolean {
	try {
		const url = new URL(endpoint)
		return (
			url.protocol === 'https:' && pushServiceHostPattern.test(url.hostname)
		)
	} catch {
		return false
	}
}

export type VapidKeys = {
	publicKey: string
	privateKey: CryptoKey
}

const encoder = new TextEncoder()

export function base64UrlEncode(bytes: Uint8Array<ArrayBuffer>): string {
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> {
	const padded = value.replace(/-/g, '+').replace(/_/g, '/')
	const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
	return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

function concat(
	...parts: Array<Uint8Array<ArrayBuffer>>
): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
	let offset = 0
	for (const part of parts) {
		out.set(part, offset)
		offset += part.length
	}
	return out
}

// DER prefix of a PKCS#8 P-256 private key that omits the public point.
const pkcs8P256Prefix = Uint8Array.from([
	0x30, 0x41, 0x02, 0x01, 0x00, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce,
	0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07,
	0x04, 0x27, 0x30, 0x25, 0x02, 0x01, 0x01, 0x04, 0x20,
])

/** Imports a VAPID signing key from its 32-byte private scalar. */
export async function importVapidKeys(
	privateScalar: Uint8Array<ArrayBuffer>,
): Promise<VapidKeys> {
	if (privateScalar.length !== 32) {
		throw new Error('VAPID private key must be 32 bytes.')
	}
	const extractable = await crypto.subtle.importKey(
		'pkcs8',
		concat(pkcs8P256Prefix, privateScalar),
		{ name: 'ECDSA', namedCurve: 'P-256' },
		true,
		['sign'],
	)
	const jwk = await crypto.subtle.exportKey('jwk', extractable)
	if (!jwk.x || !jwk.y || !jwk.d) throw new Error('Invalid VAPID private key.')
	const privateKey = await crypto.subtle.importKey(
		'jwk',
		{ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d },
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['sign'],
	)
	const publicKey = base64UrlEncode(
		concat(Uint8Array.of(0x04), base64UrlDecode(jwk.x), base64UrlDecode(jwk.y)),
	)
	return { publicKey, privateKey }
}

/**
 * VAPID keys from the `VAPID_PRIVATE_KEY` Worker secret (base64url 32-byte
 * P-256 scalar). Browser push is off when it is unset.
 */
export async function loadVapidKeys(env: {
	VAPID_PRIVATE_KEY?: string
}): Promise<VapidKeys | null> {
	const configured = env.VAPID_PRIVATE_KEY?.trim()
	return configured ? importVapidKeys(base64UrlDecode(configured)) : null
}

async function hmac(
	key: Uint8Array<ArrayBuffer>,
	data: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
	const cryptoKey = await crypto.subtle.importKey(
		'raw',
		key,
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, data))
}

/** Signed `Authorization` header for one push service origin. */
export async function vapidAuthorization(input: {
	keys: VapidKeys
	endpoint: string
	subject: string
	now?: Date
}): Promise<string> {
	const header = base64UrlEncode(
		encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })),
	)
	const expiresAt =
		Math.floor((input.now ?? new Date()).getTime() / 1000) + 12 * 60 * 60
	const claims = base64UrlEncode(
		encoder.encode(
			JSON.stringify({
				aud: new URL(input.endpoint).origin,
				exp: expiresAt,
				sub: input.subject,
			}),
		),
	)
	const signature = new Uint8Array(
		await crypto.subtle.sign(
			{ name: 'ECDSA', hash: 'SHA-256' },
			input.keys.privateKey,
			encoder.encode(`${header}.${claims}`),
		),
	)
	return `vapid t=${header}.${claims}.${base64UrlEncode(signature)}, k=${input.keys.publicKey}`
}

const recordSize = 4096
/** A stalled push service must not hold up the email send that follows. */
const webPushTimeoutMs = 10_000

/** RFC 8291 aes128gcm body for one subscription, as a single record. */
export async function encryptWebPushPayload(input: {
	subscription: Pick<WebPushSubscriptionKeys, 'p256dh' | 'auth'>
	payload: Uint8Array<ArrayBuffer>
	/** Test hook for the RFC 8291 example vector. */
	senderKeyPair?: CryptoKeyPair
	salt?: Uint8Array<ArrayBuffer>
}): Promise<Uint8Array<ArrayBuffer>> {
	const receiverPublic = base64UrlDecode(input.subscription.p256dh)
	const authSecret = base64UrlDecode(input.subscription.auth)
	const sender =
		input.senderKeyPair ??
		((await crypto.subtle.generateKey(
			{ name: 'ECDH', namedCurve: 'P-256' },
			true,
			['deriveBits'],
		)) as CryptoKeyPair)
	const senderPublic = new Uint8Array(
		(await crypto.subtle.exportKey('raw', sender.publicKey)) as ArrayBuffer,
	)
	const receiverKey = await crypto.subtle.importKey(
		'raw',
		receiverPublic,
		{ name: 'ECDH', namedCurve: 'P-256' },
		false,
		[],
	)
	const sharedSecret = new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: 'ECDH', public: receiverKey },
			sender.privateKey,
			256,
		),
	)
	const prkKey = await hmac(authSecret, sharedSecret)
	const keyInfo = concat(
		encoder.encode('WebPush: info\0'),
		receiverPublic,
		senderPublic,
	)
	const ikm = await hmac(prkKey, concat(keyInfo, Uint8Array.of(1)))
	const salt = input.salt ?? crypto.getRandomValues(new Uint8Array(16))
	const prk = await hmac(salt, ikm)
	const contentKey = (
		await hmac(
			prk,
			concat(encoder.encode('Content-Encoding: aes128gcm\0'), Uint8Array.of(1)),
		)
	).slice(0, 16)
	const nonce = (
		await hmac(
			prk,
			concat(encoder.encode('Content-Encoding: nonce\0'), Uint8Array.of(1)),
		)
	).slice(0, 12)
	if (input.payload.length + 17 >= recordSize) {
		throw new Error('Web push payload is too large.')
	}
	const aesKey = await crypto.subtle.importKey(
		'raw',
		contentKey,
		'AES-GCM',
		false,
		['encrypt'],
	)
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv: nonce },
			aesKey,
			concat(input.payload, Uint8Array.of(2)),
		),
	)
	const header = new Uint8Array(16 + 4 + 1 + senderPublic.length)
	header.set(salt, 0)
	new DataView(header.buffer).setUint32(16, recordSize)
	header[20] = senderPublic.length
	header.set(senderPublic, 21)
	return concat(header, ciphertext)
}

export type WebPushSendResult =
	| { ok: true }
	| { ok: false; gone: boolean; status: number }

/** Sends one encrypted message to one subscription's push service. */
export async function sendWebPush(input: {
	subscription: WebPushSubscriptionKeys
	payload: unknown
	keys: VapidKeys
	subject: string
	ttlSeconds?: number
	urgency?: 'normal' | 'high'
	fetchImpl?: typeof fetch
}): Promise<WebPushSendResult> {
	const body = await encryptWebPushPayload({
		subscription: input.subscription,
		payload: encoder.encode(JSON.stringify(input.payload)),
	})
	const response = await (input.fetchImpl ?? fetch)(
		input.subscription.endpoint,
		{
			method: 'POST',
			redirect: 'manual',
			signal: AbortSignal.timeout(webPushTimeoutMs),
			headers: {
				Authorization: await vapidAuthorization({
					keys: input.keys,
					endpoint: input.subscription.endpoint,
					subject: input.subject,
				}),
				'Content-Encoding': 'aes128gcm',
				'Content-Type': 'application/octet-stream',
				TTL: String(input.ttlSeconds ?? 24 * 60 * 60),
				Urgency: input.urgency ?? 'normal',
			},
			body,
		},
	)
	if (response.ok) return { ok: true }
	return {
		ok: false,
		gone: response.status === 404 || response.status === 410,
		status: response.status,
	}
}
