import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	defaultPackageCanaryExport,
	packageCanaryExecuteCode,
	packageCanaryVerifyPath,
	signPackageCanaryEvidence,
} from '@kody-internal/shared/package-execution-canary.ts'
import type { ProbeOutcome } from './status-types.ts'

export { packageCanaryVerifyPath } from '@kody-internal/shared/package-execution-canary.ts'
const noncePattern = /^[a-f0-9]{32}$/
const executeTimeoutMs = 30_000
const callbackGraceMs = 2_000
const retryDelayMs = 500

type CanaryExecuteResult = {
	isError?: unknown
	structuredContent?: {
		result?: unknown
		error?: unknown
		executionFailure?: {
			started?: unknown
			safe_to_retry?: unknown
			kind?: unknown
		}
	}
}

function describeExecuteFailure(result: CanaryExecuteResult) {
	const failure = result.structuredContent?.executionFailure
	const kind = failure?.kind
	const transient =
		kind === 'd1_transient' ||
		kind === 'durable_object_transient' ||
		kind === 'artifact_preparation_failed'
	const error = result.structuredContent?.error
	const detail =
		typeof error === 'string' && /D1 DB is overloaded/i.test(error)
			? 'Package execution check failed: D1 DB is overloaded.'
			: transient
				? `Package execution check failed: ${kind}.`
				: 'Package execution check failed: execute returned an error.'
	return {
		detail,
		safeToRetry:
			transient && failure?.started === false && failure.safe_to_retry === true,
	}
}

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
	evidenceSecret?: string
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
	const packageExport =
		config.packageExport?.trim() || defaultPackageCanaryExport
	const code = packageCanaryExecuteCode(packageExport)
	const evidenceSecret = config.evidenceSecret?.trim()
	const statusCanaryEvidence =
		evidenceSecret && packageExport !== defaultPackageCanaryExport
			? await signPackageCanaryEvidence(evidenceSecret, code, nonce)
			: undefined
	const expected = await canaryMarker(secret, nonce)
	const startedAt = Date.now()
	const verificationDeadline = startedAt + executeTimeoutMs + callbackGraceMs
	const verification = config.verification
	verification?.begin(nonce, verificationDeadline)
	try {
		const signal = AbortSignal.timeout(
			Math.max(1, startedAt + executeTimeoutMs - Date.now()),
		)
		let detail: string = outcome.detail
		let definitelyDidNotStart = false
		for (let attempt = 0; attempt < 2; attempt++) {
			definitelyDidNotStart = false
			try {
				const response = await fetcher(
					new URL('/v1/execute', config.apiOrigin),
					{
						method: 'POST',
						headers: {
							Authorization: `Bearer ${token}`,
							'Content-Type': 'application/json',
						},
						body: JSON.stringify({
							code,
							params: {
								verifierUrl: new URL(packageCanaryVerifyPath, config.statusUrl)
									.href,
								nonce,
								statusCanaryEvidence,
							},
						}),
						redirect: 'manual',
						signal,
					},
				)
				const result = response.ok
					? ((await response.json()) as CanaryExecuteResult | null)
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
				if (result?.isError === true) {
					const failure = describeExecuteFailure(result)
					detail = failure.detail
					definitelyDidNotStart = failure.safeToRetry
				} else if (response.status >= 400) {
					detail = `Package execution check failed: HTTP ${response.status}.`
				}
			} catch (error) {
				const name = error instanceof Error ? error.name : null
				detail =
					signal.aborted || name === 'TimeoutError'
						? 'Package execution probe timed out.'
						: name === 'AbortError'
							? 'Package execution probe was canceled.'
							: 'Package execution check failed: invalid response or transport error.'
			}
			if (
				attempt !== 0 ||
				!definitelyDidNotStart ||
				verification?.succeeded(nonce) ||
				startedAt + executeTimeoutMs - Date.now() <= retryDelayMs
			)
				break
			await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
			if (signal.aborted || Date.now() >= startedAt + executeTimeoutMs) break
			detail = outcome.detail
		}
		const failed = { ...outcome, latencyMs: Date.now() - startedAt, detail }
		if (!verification) return failed
		if (!definitelyDidNotStart && !verification.succeeded(nonce)) {
			const remaining = verificationDeadline - Date.now()
			if (remaining > 0)
				await new Promise((resolve) => setTimeout(resolve, remaining))
		}
		return { ...failed, verifiedSuccess: verification.succeeded(nonce) }
	} finally {
		verification?.end(nonce)
	}
}
