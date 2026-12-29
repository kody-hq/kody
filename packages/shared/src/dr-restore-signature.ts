import { bytesToBase64Url, base64UrlToBytes } from './base64.ts'

const encoder = new TextEncoder()
function key(secret: string) {
	if (!secret || secret.length < 32)
		throw new Error('Restore signing key is missing or too short.')
	return crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign', 'verify'],
	)
}
function message(url: string, body: string, time: string, nonce: string) {
	return encoder.encode(
		JSON.stringify([
			'kody-production-d1-backups/v1',
			'POST',
			url,
			time,
			nonce,
			body,
		]),
	)
}

export async function signedRestoreHeaders(
	secret: string,
	url: string,
	body: string,
) {
	const time = String(Date.now())
	const nonce = crypto.randomUUID()
	const signature = await crypto.subtle.sign(
		'HMAC',
		await key(secret),
		message(url, body, time, nonce),
	)
	return {
		'content-type': 'application/json',
		'x-dr-time': time,
		'x-dr-nonce': nonce,
		'x-dr-signature': bytesToBase64Url(new Uint8Array(signature)),
	}
}

export async function verifyRestoreSignature(
	request: Request,
	secret: string,
	body: string,
) {
	const time = request.headers.get('x-dr-time') ?? ''
	const nonce = request.headers.get('x-dr-nonce') ?? ''
	const signature = request.headers.get('x-dr-signature') ?? ''
	if (
		request.method !== 'POST' ||
		!/^\d{13}$/.test(time) ||
		Math.abs(Date.now() - Number(time)) > 60000 ||
		!/^[a-f0-9-]{36}$/.test(nonce) ||
		!/^[\w-]{43}$/.test(signature)
	)
		return null
	return (await crypto.subtle.verify(
		'HMAC',
		await key(secret),
		new Uint8Array(base64UrlToBytes(signature)),
		message(request.url, body, time, nonce),
	))
		? nonce
		: null
}
