import { timingSafeEqualString } from './timing-safe.ts'

export const defaultPackageCanaryExport = 'kody:@kody-ops/status-canary/check'
export const packageCanaryVerifyPath = '/__maintenance/package-canary-verify'

export function packageCanaryExecuteCode(packageExport: string) {
	return `import check from ${JSON.stringify(packageExport)}; export default check;`
}

export function looksLikePackageCanary(
	code: string,
	params: Record<string, unknown> | undefined,
) {
	const { nonce, verifierUrl } = params ?? {}
	return (
		typeof nonce === 'string' &&
		/^[a-f0-9]{32}$/.test(nonce) &&
		typeof verifierUrl === 'string' &&
		URL.parse(verifierUrl)?.pathname === packageCanaryVerifyPath &&
		/^import check from "(?:[^"\\]|\\.)*"; export default check;$/.test(code)
	)
}

export async function signPackageCanaryEvidence(
	secret: string,
	code: string,
	nonce: string,
) {
	const encode = new TextEncoder()
	const key = await crypto.subtle.importKey(
		'raw',
		encode.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	const signature = await crypto.subtle.sign(
		'HMAC',
		key,
		encode.encode(JSON.stringify(['package-canary-evidence:v1', code, nonce])),
	)
	return Array.from(new Uint8Array(signature), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
}

export async function verifyPackageCanaryEvidence(
	secret: string | undefined,
	code: string,
	params: Record<string, unknown> | undefined,
) {
	if (code === packageCanaryExecuteCode(defaultPackageCanaryExport)) return true
	const { nonce, statusCanaryEvidence } = params ?? {}
	if (
		!secret ||
		typeof nonce !== 'string' ||
		!/^[a-f0-9]{32}$/.test(nonce) ||
		typeof statusCanaryEvidence !== 'string' ||
		!/^[a-f0-9]{64}$/.test(statusCanaryEvidence)
	)
		return false
	return timingSafeEqualString(
		statusCanaryEvidence,
		await signPackageCanaryEvidence(secret, code, nonce),
	)
}
