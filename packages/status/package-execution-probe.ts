import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import type { ProbeOutcome } from './status-types.ts'

export const packageCanaryVerifyPath = '/__maintenance/package-canary-verify'
const defaultCanaryExport = 'kody:@kody-ops/status-canary/check'
const noncePattern = /^[a-f0-9]{32}$/
const executeTimeoutMs = 30_000
const callbackGraceMs = 2_000

async function canaryMarker(secret: string, nonce: string) {
	const encode = new TextEncoder()
	const key = await crypto.subtle.importKey(
		'raw',
		encode.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign'],
	)
	const signature = await crypto.subtle.sign('HMAC', key, encode.encode(nonce))
	return Array.from(new Uint8Array(signature), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
}

export async function verifyPackageCanary(
	request: Request,
	secret?: string,
	recordVerification?: (nonce: string) => Promise<void>,
) {
	if (request.method !== 'POST')
		return new Response(null, { status: 405, headers: { Allow: 'POST' } })
	const nonce = request.headers.get('X-Canary-Nonce') ?? ''
	const authorization = request.headers.get('Authorization') ?? ''
	const credential = secret?.trim()
	if (!credential) return new Response(null, { status: 503 })
	if (
		!noncePattern.test(nonce) ||
		!authorization.startsWith('Bearer ') ||
		!(await timingSafeEqualString(authorization.slice(7), credential))
	) {
		return new Response(null, { status: 401 })
	}
	const marker = await canaryMarker(credential, nonce)
	await recordVerification?.(nonce)
	return new Response(marker, {
		headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' },
	})
}

export type PackageExecutionProbeConfig = {
	apiOrigin: string
	statusUrl: string
	token?: string
	credential?: string
	packageExport?: string
	verification?: {
		begin: (nonce: string, expiresAt: number) => void
		succeeded: (nonce: string) => boolean
		end: (nonce: string) => void
	}
}

export async function probePackageExecution(
	fetcher: typeof fetch,
	config?: PackageExecutionProbeConfig,
): Promise<ProbeOutcome> {
	const outcome = {
		component: 'package_execution',
		ok: false,
		latencyMs: null,
		detail: 'Package execution check failed.',
	} as const
	const token = config?.token?.trim()
	const secret = config?.credential?.trim()
	if (!config || !token || !secret) {
		if (config) console.warn('status-package-execution-not-configured')
		return {
			...outcome,
			detail: 'Package execution check is not configured.',
			skip: true,
		}
	}
	const nonce = crypto.randomUUID().replaceAll('-', '')
	const packageExport = config.packageExport?.trim() || defaultCanaryExport
	const expected = await canaryMarker(secret, nonce)
	const startedAt = Date.now()
	const verificationDeadline = startedAt + executeTimeoutMs + callbackGraceMs
	const verification = config.verification
	verification?.begin(nonce, verificationDeadline)
	try {
		const signal = AbortSignal.timeout(executeTimeoutMs)
		let detail: string = outcome.detail
		try {
			const response = await fetcher(new URL('/v1/execute', config.apiOrigin), {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					code: `import check from ${JSON.stringify(packageExport)}; export default check;`,
					params: {
						verifierUrl: new URL(packageCanaryVerifyPath, config.statusUrl)
							.href,
						nonce,
					},
				}),
				redirect: 'manual',
				signal,
			})
			const result = response.ok
				? ((await response.json()) as {
						isError?: unknown
						structuredContent?: { result?: unknown }
					})
				: null
			if (
				result?.isError === false &&
				result.structuredContent?.result === expected
			) {
				return {
					...outcome,
					ok: true,
					latencyMs: Date.now() - startedAt,
					detail: null,
				}
			}
		} catch (error) {
			const name = error instanceof Error ? error.name : null
			if (signal.aborted || name === 'TimeoutError')
				detail = 'Package execution probe timed out.'
			else if (name === 'AbortError')
				detail = 'Package execution probe was canceled.'
		}
		const failed = { ...outcome, latencyMs: Date.now() - startedAt, detail }
		if (!verification) return failed
		if (!verification.succeeded(nonce)) {
			const remaining = verificationDeadline - Date.now()
			if (remaining > 0)
				await new Promise((resolve) => setTimeout(resolve, remaining))
		}
		return { ...failed, verifiedSuccess: verification.succeeded(nonce) }
	} finally {
		verification?.end(nonce)
	}
}
