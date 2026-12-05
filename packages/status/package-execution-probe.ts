import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import type { ProbeOutcome } from './status-types.ts'

export const packageCanaryVerifyPath = '/__maintenance/package-canary-verify'
const defaultCanaryExport = 'kody:@kody/status-canary/check'
const noncePattern = /^[a-f0-9]{32}$/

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

export async function verifyPackageCanary(request: Request, secret?: string) {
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
	return new Response(await canaryMarker(credential, nonce), {
		headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain' },
	})
}

export type PackageExecutionProbeConfig = {
	apiOrigin: string
	statusUrl: string
	token?: string
	credential?: string
	packageExport?: string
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
	const startedAt = Date.now()
	try {
		const nonce = crypto.randomUUID().replaceAll('-', '')
		const packageExport = config.packageExport?.trim() || defaultCanaryExport
		const expected = await canaryMarker(secret, nonce)
		const response = await fetcher(new URL('/v1/execute', config.apiOrigin), {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				code: `import check from ${JSON.stringify(packageExport)}; export default check;`,
				params: {
					verifierUrl: new URL(packageCanaryVerifyPath, config.statusUrl).href,
					nonce,
				},
			}),
			redirect: 'manual',
			signal: AbortSignal.timeout(15_000),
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
	} catch {
		// No provider or package error is safe to include in the public detail.
	}
	return { ...outcome, latencyMs: Date.now() - startedAt }
}
