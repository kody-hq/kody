import { expect, test } from 'vitest'
import {
	base64UrlDecode,
	base64UrlEncode,
	encryptWebPushPayload,
	importVapidKeys,
	loadVapidKeys,
	vapidAuthorization,
} from './web-push.ts'

// RFC 8291 appendix A.
const rfc = {
	plaintext: 'When I grow up, I want to be a watermelon',
	receiverPublic:
		'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
	receiverPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
	senderPublic:
		'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
	senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
	auth: 'BTBZMqHH6r4Tts7J_aSIgg',
	salt: 'DGv6ra1nlYgDCS1FRnbzlw',
	body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
}

async function importEcdhPair(publicKey: string, privateKey: string) {
	const point = base64UrlDecode(publicKey)
	const jwk = {
		kty: 'EC',
		crv: 'P-256',
		x: base64UrlEncode(point.slice(1, 33)),
		y: base64UrlEncode(point.slice(33, 65)),
	}
	return {
		publicKey: await crypto.subtle.importKey(
			'jwk',
			jwk,
			{ name: 'ECDH', namedCurve: 'P-256' },
			true,
			[],
		),
		privateKey: await crypto.subtle.importKey(
			'jwk',
			{ ...jwk, d: privateKey },
			{ name: 'ECDH', namedCurve: 'P-256' },
			true,
			['deriveBits'],
		),
	} as CryptoKeyPair
}

async function hmac(
	key: Uint8Array<ArrayBuffer>,
	data: Uint8Array<ArrayBuffer>,
) {
	const cryptoKey = await crypto.subtle.importKey(
		'raw',
		key,
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, data))
}

/** Receiver side of RFC 8291, written independently of the sender code. */
async function decrypt(
	body: Uint8Array<ArrayBuffer>,
	receiver: CryptoKeyPair,
	auth: Uint8Array<ArrayBuffer>,
) {
	const encoder = new TextEncoder()
	const salt = body.slice(0, 16)
	const keyLength = body[20]!
	const senderPublic = body.slice(21, 21 + keyLength)
	const ciphertext = body.slice(21 + keyLength)
	const receiverPublic = new Uint8Array(
		(await crypto.subtle.exportKey('raw', receiver.publicKey)) as ArrayBuffer,
	)
	const senderKey = await crypto.subtle.importKey(
		'raw',
		senderPublic,
		{ name: 'ECDH', namedCurve: 'P-256' },
		false,
		[],
	)
	const shared = new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: 'ECDH', public: senderKey },
			receiver.privateKey,
			256,
		),
	)
	const join = (...parts: Array<Uint8Array>) => {
		const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
		let offset = 0
		for (const part of parts) {
			out.set(part, offset)
			offset += part.length
		}
		return out
	}
	const ikm = await hmac(
		await hmac(auth, shared),
		join(
			encoder.encode('WebPush: info\0'),
			receiverPublic,
			senderPublic,
			Uint8Array.of(1),
		),
	)
	const prk = await hmac(salt, ikm)
	const cek = (
		await hmac(
			prk,
			join(encoder.encode('Content-Encoding: aes128gcm\0'), Uint8Array.of(1)),
		)
	).slice(0, 16)
	const nonce = (
		await hmac(
			prk,
			join(encoder.encode('Content-Encoding: nonce\0'), Uint8Array.of(1)),
		)
	).slice(0, 12)
	const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, [
		'decrypt',
	])
	const padded = new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: nonce },
			key,
			ciphertext,
		),
	)
	expect(padded.at(-1)).toBe(2)
	return new TextDecoder().decode(padded.slice(0, -1))
}

test('aes128gcm encryption matches the RFC 8291 example', async () => {
	const body = await encryptWebPushPayload({
		subscription: { p256dh: rfc.receiverPublic, auth: rfc.auth },
		payload: new TextEncoder().encode(rfc.plaintext),
		senderKeyPair: await importEcdhPair(rfc.senderPublic, rfc.senderPrivate),
		salt: base64UrlDecode(rfc.salt),
	})
	expect(base64UrlEncode(body)).toBe(rfc.body)
	const receiver = await importEcdhPair(rfc.receiverPublic, rfc.receiverPrivate)
	expect(await decrypt(body, receiver, base64UrlDecode(rfc.auth))).toBe(
		rfc.plaintext,
	)
})

test('a fresh browser key pair decrypts what Kody sends', async () => {
	const receiver = (await crypto.subtle.generateKey(
		{ name: 'ECDH', namedCurve: 'P-256' },
		true,
		['deriveBits'],
	)) as CryptoKeyPair
	const auth = crypto.getRandomValues(new Uint8Array(16))
	const payload = JSON.stringify({ title: 'Kody', body: 'New sign-in' })
	const body = await encryptWebPushPayload({
		subscription: {
			p256dh: base64UrlEncode(
				new Uint8Array(
					(await crypto.subtle.exportKey(
						'raw',
						receiver.publicKey,
					)) as ArrayBuffer,
				),
			),
			auth: base64UrlEncode(auth),
		},
		payload: new TextEncoder().encode(payload),
	})
	expect(await decrypt(body, receiver, auth)).toBe(payload)
})

test('VAPID headers carry an ES256 JWT for the push origin that verifies with the public key', async () => {
	const keys = await importVapidKeys(base64UrlDecode(rfc.senderPrivate))
	expect(keys.publicKey).toBe(rfc.senderPublic)
	const now = new Date('2026-12-01T00:00:00.000Z')
	const header = await vapidAuthorization({
		keys,
		endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
		subject: 'mailto:support@kody.codes',
		now,
	})
	const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)
	expect(match).not.toBeNull()
	const [, jwtHeader, claims, signature, publicKey] = match!
	expect(publicKey).toBe(keys.publicKey)
	expect(
		JSON.parse(new TextDecoder().decode(base64UrlDecode(jwtHeader!))),
	).toEqual({ typ: 'JWT', alg: 'ES256' })
	expect(
		JSON.parse(new TextDecoder().decode(base64UrlDecode(claims!))),
	).toEqual({
		aud: 'https://fcm.googleapis.com',
		exp: now.getTime() / 1000 + 12 * 60 * 60,
		sub: 'mailto:support@kody.codes',
	})
	const verifyKey = await crypto.subtle.importKey(
		'raw',
		base64UrlDecode(publicKey!),
		{ name: 'ECDSA', namedCurve: 'P-256' },
		false,
		['verify'],
	)
	expect(base64UrlDecode(signature!).length).toBe(64)
	expect(
		await crypto.subtle.verify(
			{ name: 'ECDSA', hash: 'SHA-256' },
			verifyKey,
			base64UrlDecode(signature!),
			new TextEncoder().encode(`${jwtHeader}.${claims}`),
		),
	).toBe(true)
})

test('VAPID keys come from the configured secret, else a stable COOKIE_SECRET derivation', async () => {
	expect(await loadVapidKeys({})).toBeNull()
	const configured = await loadVapidKeys({
		VAPID_PRIVATE_KEY: rfc.senderPrivate,
		COOKIE_SECRET: 'ignored',
	})
	expect(configured?.publicKey).toBe(rfc.senderPublic)
	const derived = await loadVapidKeys({ COOKIE_SECRET: 'preview-secret' })
	const again = await loadVapidKeys({ COOKIE_SECRET: 'preview-secret' })
	expect(derived?.publicKey).toBe(again?.publicKey)
	expect(base64UrlDecode(derived!.publicKey).length).toBe(65)
	await expect(importVapidKeys(new Uint8Array(31))).rejects.toThrow('32 bytes')
})
