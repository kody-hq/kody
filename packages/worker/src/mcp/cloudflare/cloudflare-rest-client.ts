import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	isDeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
/**
 * Minimal Cloudflare API v4 HTTP client (Bearer token) for internal Worker-side
 * Cloudflare API calls and tests. User-facing Cloudflare API access is via
 * saved package exports and secret-aware `fetch`; see
 * `docs/contributing/execute-patterns/cloudflare-api-v4.md`.
 *
 * @see https://developers.cloudflare.com/fundamentals/api/how-to/make-api-calls/
 */

/** `.` / `..`, including percent-encoded forms that `URL` also resolves. */
const dotSegmentPattern = /^(?:\.|%2e){1,2}$/i

export function assertSafeCloudflareApiV4Path(path: string) {
	const trimmed = path.trim()
	if (!trimmed.startsWith('/')) {
		throw new Error(
			'path must start with `/` and must not include a host (for example use `/client/v4/accounts`, not a full URL).',
		)
	}
	if (!trimmed.startsWith('/client/v4/')) {
		throw new Error(
			'path must start with `/client/v4/` — see https://developers.cloudflare.com/fundamentals/api/how-to/make-api-calls/',
		)
	}
	const [pathname = ''] = trimmed.split('?', 1)
	if (pathname.split('/').some((segment) => dotSegmentPattern.test(segment))) {
		throw new Error('path must not contain `..` segments.')
	}
	if (/[\s#]/.test(trimmed)) {
		throw new Error('path contains disallowed characters.')
	}
	if (trimmed.length > 2048) {
		throw new Error('path exceeds maximum length.')
	}
}

export type CloudflareRestClientOptions = {
	apiToken: string
	baseUrl?: string
	userAgent?: string
	fetcher?: Fetcher
}

export class CloudflareApiError extends Error {
	readonly status: number
	constructor(message: string, options: { status: number; cause?: unknown }) {
		super(message, { cause: options.cause })
		this.name = 'CloudflareApiError'
		this.status = options.status
	}
}

/**
 * A request that got no HTTP response: the `cloudflare_api.request` deadline
 * expired, or the fetch failed in transport (connection lost, DNS, reset).
 */
export class CloudflareApiUnreachableError extends Error {
	readonly reason: 'deadline_exceeded' | 'transport'
	constructor(reason: 'deadline_exceeded' | 'transport', cause: unknown) {
		super(
			reason === 'deadline_exceeded'
				? getErrorMessage(cause)
				: `Cloudflare API request failed without a response: ${getErrorMessage(cause)}`,
			{ cause },
		)
		this.name = 'CloudflareApiUnreachableError'
		this.reason = reason
	}
}

export function isCloudflareApiUnavailableStatus(status: number) {
	return status === 429 || status >= 500
}

/**
 * Cloudflare could not serve the request right now: a 429/5xx, an expired
 * deadline, or a transport failure. Callers with a tolerant path (warn and
 * read again next tick) use this one check.
 */
export function isCloudflareApiUnavailableError(error: unknown) {
	if (error instanceof CloudflareApiUnreachableError) return true
	return (
		error instanceof CloudflareApiError &&
		isCloudflareApiUnavailableStatus(error.status)
	)
}

const defaultUserAgent = 'kody-cloudflare-rest/1.0'
const defaultBaseUrl = 'https://api.cloudflare.com'

function assertSafeCloudflareApiBase(baseUrl: string) {
	let url: URL
	try {
		url = new URL(baseUrl)
	} catch {
		throw new Error(`Invalid Cloudflare API base URL: ${baseUrl}`)
	}
	const hostname = url.hostname.toLowerCase()
	const isLoopback =
		hostname === 'localhost' ||
		hostname === '127.0.0.1' ||
		hostname === '::1' ||
		hostname === '[::1]'
	// Bearer tokens go on every request; allow HTTP only for local mocks.
	if (url.protocol !== 'https:' && !isLoopback) {
		throw new Error('Cloudflare API base URL must use HTTPS.')
	}
}

export class CloudflareRestClient {
	private readonly apiToken: string
	private readonly baseUrl: string
	private readonly userAgent: string
	private readonly fetcher: Fetcher | undefined

	constructor(options: CloudflareRestClientOptions) {
		this.apiToken = options.apiToken.trim()
		this.baseUrl = (options.baseUrl ?? defaultBaseUrl).replace(/\/$/, '')
		assertSafeCloudflareApiBase(this.baseUrl)
		this.userAgent = options.userAgent?.trim() || defaultUserAgent
		this.fetcher = options.fetcher
	}

	async rawRequest(input: {
		method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
		path: string
		query?: Record<string, string | ReadonlyArray<string>>
		body?: unknown
	}): Promise<{
		status: number
		body: unknown | null
		cfRay: string | null
	}> {
		assertSafeCloudflareApiV4Path(input.path)
		const pathPart = input.path.startsWith('/') ? input.path : `/${input.path}`
		const url = new URL(`${this.baseUrl}${pathPart}`)
		if (input.query) {
			for (const [key, value] of Object.entries(input.query)) {
				for (const item of typeof value === 'string' ? [value] : value) {
					url.searchParams.append(key, item)
				}
			}
		}

		const headers: Record<string, string> = {
			accept: 'application/json',
			authorization: `Bearer ${this.apiToken}`,
			'user-agent': this.userAgent,
		}

		const init: RequestInit = {
			method: input.method,
			headers,
		}

		if (
			input.body !== undefined &&
			(input.method === 'POST' ||
				input.method === 'PUT' ||
				input.method === 'PATCH' ||
				input.method === 'DELETE')
		) {
			headers['content-type'] = 'application/json'
			init.body = JSON.stringify(input.body)
		}

		const { response, text } = await this.send(url, init)
		const cfRay = response.headers.get('cf-ray')

		if (response.status === 204 || !text.trim()) {
			return { status: response.status, body: null, cfRay }
		}

		try {
			return {
				status: response.status,
				body: JSON.parse(text) as unknown,
				cfRay,
			}
		} catch {
			throw new CloudflareApiError(
				`Cloudflare API returned non-JSON (${response.status}).`,
				{ status: response.status },
			)
		}
	}

	/** Fetch and read the body under one deadline; no response is a typed error. */
	private async send(url: URL, init: RequestInit) {
		try {
			return await withDeadline(
				{ label: 'cloudflare_api.request', timeoutMs: outboundTimeoutMs.http },
				async (signal) => {
					const signaled = { ...init, signal }
					const response = await (this.fetcher?.fetch(
						url.toString(),
						signaled,
					) ?? fetch(url.toString(), signaled))
					return { response, text: await response.text() }
				},
			)
		} catch (error) {
			throw new CloudflareApiUnreachableError(
				isDeadlineExceededError(error) ? 'deadline_exceeded' : 'transport',
				error,
			)
		}
	}
}

export function createCloudflareRestClient(
	env: Pick<Env, 'CLOUDFLARE_API_TOKEN' | 'CLOUDFLARE_API_BASE_URL'> & {
		CLOUDFLARE_API_MOCK?: Fetcher
	},
): CloudflareRestClient {
	const apiToken = env.CLOUDFLARE_API_TOKEN?.trim()
	if (!apiToken) {
		throw new Error(
			'CLOUDFLARE_API_TOKEN is not set. For local dev, run `pnpm run dev` so the Cloudflare mock sets a token, or configure a Cloudflare API token from the Cloudflare dashboard.',
		)
	}
	const baseUrl = env.CLOUDFLARE_API_BASE_URL?.trim() || defaultBaseUrl
	return new CloudflareRestClient({
		apiToken,
		baseUrl,
		fetcher: env.CLOUDFLARE_API_MOCK,
	})
}
