import {
	base64UrlToBytes,
	bytesToBase64Url,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'

export const packageAppPrewarmHeader = 'X-Kody-App-Prewarm'
// Older Workers answer health without executing package code.
export const packageAppPrewarmPath = '/-/health'
export const packageAppPrewarmMountParam = 'mount'
export const packageAppPrewarmFailureLabel =
	'package-app-prewarm-failed: the first visitor may experience a cold start'
const tokenLifetimeMs = 60_000
const encoder = new TextEncoder()

function prewarmKey(secret: string) {
	return crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign', 'verify'],
	)
}

function prewarmMessage(url: string, revision: string) {
	return encoder.encode(JSON.stringify(['kody.app.prewarm.v2', url, revision]))
}

export async function createPackageAppPrewarmHeader(input: {
	secret: string
	url: string
	packageId: string
	commit: string
}) {
	const packageId = utf8ToBase64Url(input.packageId)
	const commit = utf8ToBase64Url(input.commit)
	const revision = `${packageId}.${commit}.${Date.now() + tokenLifetimeMs}`
	const mac = await crypto.subtle.sign(
		'HMAC',
		await prewarmKey(input.secret),
		prewarmMessage(input.url, revision),
	)
	return `${revision}.${bytesToBase64Url(new Uint8Array(mac))}`
}

export async function readPackageAppPrewarmRequest(env: Env, request: Request) {
	const header = request.headers.get(packageAppPrewarmHeader)
	if (!env.COOKIE_SECRET || request.method !== 'HEAD' || !header) return null
	const [packageId, commit, expiry, mac, extra] = header.split('.')
	const now = Date.now()
	if (
		!packageId ||
		!commit ||
		!/^[a-zA-Z0-9_-]+$/.test(packageId) ||
		!/^[a-zA-Z0-9_-]+$/.test(commit) ||
		!expiry ||
		!mac ||
		extra !== undefined ||
		!/^[a-zA-Z0-9_-]{43}$/.test(mac) ||
		!/^\d{13}$/.test(expiry) ||
		Number(expiry) <= now ||
		Number(expiry) > now + tokenLifetimeMs
	)
		return null
	const valid = await crypto.subtle.verify(
		'HMAC',
		await prewarmKey(env.COOKIE_SECRET),
		Uint8Array.from(base64UrlToBytes(mac)),
		prewarmMessage(request.url, `${packageId}.${commit}.${expiry}`),
	)
	if (!valid) return null
	const decoder = new TextDecoder()
	return {
		packageId: decoder.decode(base64UrlToBytes(packageId)),
		commit: decoder.decode(base64UrlToBytes(commit)),
	}
}
