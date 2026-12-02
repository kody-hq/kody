import {
	base64UrlToBytes,
	bytesToBase64Url,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'
import { isolateMemoByKey } from '#worker/isolate-memo.ts'

export const packageGitRemoteCredentialPrefix = 'kody_gr1.'

export type PackageGitRemoteClaims = {
	v: 1
	pkg: string
	own: string
	per: string
	scp: 'read' | 'write'
	exp: number
}

const signingInfo = new TextEncoder().encode('kody-package-git-remote-v1')
const signingKeys = isolateMemoByKey(async (secret: string) => {
	const base = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(secret),
		'HKDF',
		false,
		['deriveKey'],
	)
	return await crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(),
			info: signingInfo,
		},
		base,
		{ name: 'HMAC', hash: 'SHA-256', length: 256 },
		false,
		['sign', 'verify'],
	)
})

function signingKey(env: Env) {
	const secret = env.COOKIE_SECRET?.trim()
	if (!secret) {
		throw new Error('Missing COOKIE_SECRET for package git remote signing.')
	}
	return signingKeys(secret)
}

export function looksLikePackageGitRemoteCredential(value: string) {
	return value.startsWith(packageGitRemoteCredentialPrefix)
}

export async function mintPackageGitRemoteCredential(input: {
	env: Env
	packageId: string
	ownerId: string
	personId: string
	scope: 'read' | 'write'
	ttlSeconds: number
	now?: Date
}): Promise<{ token: string; expiresAt: string }> {
	const exp =
		Math.floor((input.now ?? new Date()).getTime() / 1000) + input.ttlSeconds
	const claims: PackageGitRemoteClaims = {
		v: 1,
		pkg: input.packageId,
		own: input.ownerId,
		per: input.personId,
		scp: input.scope,
		exp,
	}
	const payload = utf8ToBase64Url(JSON.stringify(claims))
	const signed = `${packageGitRemoteCredentialPrefix}${payload}`
	const signature = await crypto.subtle.sign(
		'HMAC',
		await signingKey(input.env),
		new TextEncoder().encode(signed),
	)
	return {
		token: `${signed}.${bytesToBase64Url(new Uint8Array(signature))}`,
		expiresAt: new Date(exp * 1000).toISOString(),
	}
}

function isPackageGitRemoteClaims(
	value: unknown,
): value is PackageGitRemoteClaims {
	if (value === null || typeof value !== 'object') return false
	const claims = value as Record<string, unknown>
	return (
		claims.v === 1 &&
		typeof claims.pkg === 'string' &&
		claims.pkg.length > 0 &&
		typeof claims.own === 'string' &&
		claims.own.length > 0 &&
		typeof claims.per === 'string' &&
		claims.per.length > 0 &&
		(claims.scp === 'read' || claims.scp === 'write') &&
		typeof claims.exp === 'number' &&
		Number.isSafeInteger(claims.exp)
	)
}

export async function verifyPackageGitRemoteCredential(input: {
	env: Env
	token: string
	now?: Date
}): Promise<PackageGitRemoteClaims | null> {
	const key = await signingKey(input.env)
	if (!looksLikePackageGitRemoteCredential(input.token)) return null
	const [prefix, payload, signature, ...extra] = input.token.split('.')
	if (
		prefix !== 'kody_gr1' ||
		!payload ||
		!signature ||
		extra.length > 0 ||
		!/^[A-Za-z0-9_-]+$/.test(payload) ||
		!/^[A-Za-z0-9_-]+$/.test(signature)
	) {
		return null
	}
	let claims: unknown
	let signatureBytes: Uint8Array
	try {
		claims = JSON.parse(
			new TextDecoder().decode(base64UrlToBytes(payload)),
		) as unknown
		signatureBytes = base64UrlToBytes(signature)
	} catch {
		return null
	}
	if (!isPackageGitRemoteClaims(claims)) return null
	const signatureBuffer = new Uint8Array(signatureBytes.byteLength)
	signatureBuffer.set(signatureBytes)
	const valid = await crypto.subtle.verify(
		'HMAC',
		key,
		signatureBuffer.buffer,
		new TextEncoder().encode(`${packageGitRemoteCredentialPrefix}${payload}`),
	)
	if (
		!valid ||
		claims.exp <= Math.floor((input.now ?? new Date()).getTime() / 1000)
	) {
		return null
	}
	return claims
}
