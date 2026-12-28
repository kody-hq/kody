import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	assertAppVisitConsent,
	resolveAppVisitTarget,
} from '#mcp/capabilities/packages/app-visit-target.ts'
import { assertValidRequestHeader } from '#worker/outbound/request-header-validation.ts'
import { servePackageAppRequest } from '#worker/package-runtime/package-app-serve.ts'
import {
	appFetchCapabilityName,
	packageAppSyntheticHeaderName,
} from '#worker/package-runtime/package-app-synthetic.ts'

/** Body cap for a request, and for a response unless the caller raises it. */
const appFetchDefaultMaxBodyBytes = 102_400
/** The most a response body may ever return, whatever the caller asks for. */
const appFetchHardMaxBodyBytes = 10 * 1024 * 1024

const runtimeCallerErrorMessage =
	'appFetch runs for a person or their agent. Call it from an interactive MCP session, execute, the Open API, or the kody CLI. Package app and job code cannot call it.'

/**
 * MCP OAuth credentials use the default cap; other credentials can raise it
 * up to the hard cap.
 */
function responseBodyCap(
	request: RequestContext,
	requested: number | undefined,
) {
	if (request.credential.kind === 'mcp-oauth')
		return appFetchDefaultMaxBodyBytes
	return Math.min(
		requested ?? appFetchDefaultMaxBodyBytes,
		appFetchHardMaxBodyBytes,
	)
}

const blockedRequestHeaderNames = new Set([
	'cookie',
	'authorization',
	'connection',
	'content-length',
	'host',
	'proxy-authorization',
	'transfer-encoding',
	'upgrade',
	'forwarded',
	packageAppSyntheticHeaderName.toLowerCase(),
])

const blockedResponseHeaderNames = new Set([
	'set-cookie',
	'authorization',
	'connection',
	'content-encoding',
	'content-length',
	'proxy-authorization',
	'transfer-encoding',
])

/** Redirects within the app that one call follows before it returns the last one. */
const appFetchMaxRedirects = 10

const redirectStatuses = new Set([301, 302, 303, 307, 308])

const allowedMethods = new Set([
	'GET',
	'HEAD',
	'POST',
	'PUT',
	'PATCH',
	'DELETE',
	'OPTIONS',
])

export function collectSafeRequestHeaders(
	headers: Record<string, string> | undefined,
) {
	const collected = new Headers()
	if (!headers) return collected
	for (const [name, value] of Object.entries(headers)) {
		const normalized = name.trim().toLowerCase()
		if (blockedRequestHeaderNames.has(normalized)) {
			continue
		}
		if (
			normalized.startsWith('x-kody-') ||
			normalized.startsWith('x-forwarded-') ||
			normalized.startsWith('cf-')
		) {
			continue
		}
		assertValidRequestHeader(name, value)
		collected.set(name, value)
	}
	return collected
}

export function collectSafeResponseHeaders(response: Response) {
	const headers: Record<string, string> = {}
	response.headers.forEach((value, name) => {
		const normalized = name.toLowerCase()
		if (blockedResponseHeaderNames.has(normalized)) {
			return
		}
		if (normalized.startsWith('x-kody-')) {
			return
		}
		headers[normalized] = value
	})
	return headers
}

/**
 * The next request when a response redirects within the app, or null when it
 * does not redirect or points somewhere appFetch does not send requests to.
 */
function nextRedirectRequest(input: {
	response: Response
	requestUrl: string
	method: string
	headers: Headers
	body: string | undefined
	appBaseUrl: string
}) {
	if (!redirectStatuses.has(input.response.status)) return null
	const location = input.response.headers.get('Location')
	if (!location) return null
	const next = URL.parse(location, input.requestUrl)
	const base = URL.parse(input.appBaseUrl)
	if (!next || !base || next.origin !== base.origin) return null
	const basePath = base.pathname.replace(/\/+$/, '')
	if (
		basePath &&
		next.pathname !== basePath &&
		!next.pathname.startsWith(`${basePath}/`)
	) {
		return null
	}
	// Like fetch: 303, and 301 or 302 after a POST, become a GET with no body.
	const toGet =
		(input.response.status === 303 && input.method !== 'HEAD') ||
		((input.response.status === 301 || input.response.status === 302) &&
			input.method === 'POST')
	const headers = new Headers(input.headers)
	if (toGet) {
		for (const name of [
			'content-type',
			'content-encoding',
			'content-language',
			'content-location',
		]) {
			headers.delete(name)
		}
	}
	return {
		url: next.toString(),
		location: next.toString(),
		restPath: next.pathname.slice(basePath.length) || '/',
		method: toGet ? 'GET' : input.method,
		headers,
		body: toGet ? undefined : input.body,
	}
}

const utf8FatalDecoder = new TextDecoder('utf-8', {
	fatal: true,
	ignoreBOM: true,
})
const utf8Encoder = new TextEncoder()

function decodeUtf8Body(bytes: Uint8Array) {
	try {
		return utf8FatalDecoder.decode(bytes)
	} catch {
		return null
	}
}

function isTextualResponse(response: Response) {
	const contentType = response.headers
		.get('Content-Type')
		?.split(';', 1)[0]
		?.trim()
		.toLowerCase()
	if (!contentType) return null
	return (
		contentType.startsWith('text/') ||
		contentType.endsWith('+json') ||
		contentType.endsWith('+xml') ||
		[
			'application/json',
			'application/xml',
			'application/javascript',
			'application/x-www-form-urlencoded',
			'application/graphql',
			'application/sql',
		].includes(contentType)
	)
}

export function encodeAppFetchBody(
	response: Response,
	bytes: Uint8Array,
	options?: { maxBase64SourceBytes?: number },
) {
	if (
		isTextualResponse(response) === true ||
		!response.headers.has('Content-Type')
	) {
		const text = decodeUtf8Body(bytes)
		if (text !== null) {
			return { body: text, encoding: 'text' as const, base64Truncated: false }
		}
	}
	const cap = options?.maxBase64SourceBytes
	if (cap !== undefined && bytes.byteLength > cap) {
		return {
			body: bytesToBase64(bytes.subarray(0, cap)),
			encoding: 'base64' as const,
			base64Truncated: true,
		}
	}
	return {
		body: bytesToBase64(bytes),
		encoding: 'base64' as const,
		base64Truncated: false,
	}
}

export async function readResponseBodyWithTruncation(
	response: Response,
	maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
	if (response.body == null) {
		const bytes = new Uint8Array(await response.arrayBuffer())
		if (bytes.byteLength <= maxBytes) {
			return { bytes, truncated: false }
		}
		return { bytes: bytes.subarray(0, maxBytes), truncated: true }
	}

	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let totalBytes = 0
	let truncated = false
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) {
				break
			}
			if (!value || value.byteLength === 0) {
				continue
			}
			if (totalBytes + value.byteLength > maxBytes) {
				const remaining = maxBytes - totalBytes
				if (remaining > 0) {
					chunks.push(value.subarray(0, remaining))
					totalBytes += remaining
				}
				truncated = true
				// A failed cancel only means the upstream is already gone.
				void reader.cancel().catch(() => {})
				break
			}
			totalBytes += value.byteLength
			chunks.push(value)
		}
	} catch (error) {
		// A failed cancel only means the upstream is already gone.
		void reader.cancel().catch(() => {})
		throw error
	}

	if (chunks.length === 0) {
		return { bytes: new Uint8Array(0), truncated }
	}
	if (chunks.length === 1) {
		return { bytes: chunks[0]!, truncated }
	}

	const merged = new Uint8Array(totalBytes)
	let offset = 0
	for (const chunk of chunks) {
		merged.set(chunk, offset)
		offset += chunk.byteLength
	}
	return { bytes: merged, truncated }
}

function assertRequestBodyWithinLimit(body: string | undefined) {
	if (body == null) return
	if (body.length * 3 <= appFetchDefaultMaxBodyBytes) return
	const byteLength = utf8Encoder.encode(body).byteLength
	if (byteLength > appFetchDefaultMaxBodyBytes) {
		throw new McpCallerError(
			`appFetch request body exceeds ${appFetchDefaultMaxBodyBytes} bytes. Send a smaller body.`,
		)
	}
}

export const appFetchCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: appFetchCapabilityName,
		contextRuns: 'allow',
		orgPermission: 'none',
		description:
			'Call a hosted package app as the signed-in person: appFetch({ app: "@example/board", path: "/api/cards" }). Find shared apps with appList. Calls can have real side effects even with synthetic: true. Set redirect: "manual" to return the 3xx instead of following it within the app. See /docs/agent-apps.',
		keywords: [
			'app',
			'package app',
			'app fetch',
			'call app',
			'use app',
			'visit',
			'shared app',
			'synthetic',
			'smoke test',
			'redirect',
			'hosted app',
			'kody.run',
		],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z
			.object({
				app: z
					.string()
					.min(1)
					.optional()
					.describe(
						'The app: @org/app (the owning org handle and the app name) or its hosted URL. A path in the address is used when path is omitted.',
					),
				app_id: z
					.string()
					.min(1)
					.optional()
					.describe(
						'Named app of the package, when it declares more than one (appList lists them). Omit for the primary app. Same as @org/app@name in app.',
					),
				package_id: z
					.string()
					.min(1)
					.optional()
					.describe(
						'Saved package id of the app, as appList and packageList return it. Use instead of app.',
					),
				path: z
					.string()
					.optional()
					.describe(
						'Path after the app mount that the handler sees, with any query string. Defaults to /.',
					),
				method: z
					.string()
					.optional()
					.describe(
						'HTTP method, case-insensitive: GET, HEAD, POST, PUT, PATCH, DELETE, or OPTIONS. Defaults to GET.',
					),
				headers: z
					.record(z.string(), z.string())
					.optional()
					.describe(
						'Extra request headers. Credential, internal, upgrade, and Kody-Synthetic headers are stripped.',
					),
				body: z
					.string()
					.max(appFetchDefaultMaxBodyBytes)
					.optional()
					.describe(
						'Raw request body string for POST, PUT, or PATCH. At most 102,400 UTF-8 bytes; the schema bounds characters and the bytes are checked when the request is sent.',
					),
				synthetic: z
					.boolean()
					.optional()
					.describe(
						'True marks the request as a smoke test with the Kody-Synthetic: true header. Omit it for a real visit. The handler still runs with real side effects either way.',
					),
				redirect: z
					.enum(['follow', 'manual'])
					.optional()
					.describe(
						`follow (default) sends each redirect within the app as a new request, up to ${appFetchMaxRedirects}, and returns the last response; a redirect to another site or app comes back as is. manual returns the first response, so a 3xx keeps its status and Location header.`,
					),
				max_bytes: z
					.number()
					.int()
					.min(1)
					.max(appFetchHardMaxBodyBytes)
					.optional()
					.describe(
						'Most response body bytes to return before truncating. Defaults to 102,400. The Open API and the CLI (kody app fetch --out) may raise it to 10,485,760; MCP OAuth calls stay at 102,400.',
					),
			})
			.superRefine((value, ctx) => {
				if ((value.app === undefined) === (value.package_id === undefined)) {
					ctx.addIssue({
						code: 'custom',
						message: 'Provide exactly one of `app` or `package_id`.',
					})
				}
			}),
		outputSchema: z.object({
			status: z.number().int(),
			headers: z.record(z.string(), z.string()),
			body: z.string(),
			body_encoding: z
				.enum(['text', 'base64'])
				.describe('base64 when the response body is not text.'),
			truncated: z.boolean(),
			redirected: z
				.boolean()
				.describe('True when appFetch followed at least one redirect.'),
			url: z
				.string()
				.describe('Hosted URL of the request that returned this response.'),
			redirects: z
				.array(
					z.object({
						status: z.number().int(),
						url: z.string().describe('The request that redirected.'),
						location: z.string().describe('Where it redirected to.'),
					}),
				)
				.describe('Each redirect appFetch followed, in order.'),
		}),
		async handler(args, ctx) {
			const method = (args.method?.trim().toUpperCase() || 'GET') as string
			if (!allowedMethods.has(method)) {
				throw new McpCallerError(
					`appFetch does not support HTTP method "${method}". Use GET, HEAD, POST, PUT, PATCH, DELETE, or OPTIONS.`,
				)
			}
			if (
				args.headers &&
				Object.entries(args.headers).some(([name, value]) => {
					const normalizedName = name.toLowerCase()
					return (
						normalizedName === 'upgrade' ||
						(normalizedName === 'connection' &&
							value
								.toLowerCase()
								.split(',')
								.some((token) => token.trim() === 'upgrade'))
					)
				})
			) {
				throw new McpCallerError(
					'appFetch does not support websocket Upgrade requests. Open the hosted URL in a browser for realtime.',
				)
			}
			assertRequestBodyWithinLimit(args.body)
			const requestHeaders = collectSafeRequestHeaders(args.headers)

			const target = await resolveAppVisitTarget(
				ctx,
				args,
				appFetchCapabilityName,
				runtimeCallerErrorMessage,
			)

			if (!requestHeaders.has('accept')) {
				requestHeaders.set('Accept', 'application/json')
			}
			const followRedirects = args.redirect !== 'manual'
			let hop = {
				url: target.url,
				packagePath: target.packagePath,
				method,
				headers: requestHeaders,
				body: args.body,
			}
			const redirects: Array<{
				status: number
				url: string
				location: string
			}> = []
			let response: Response
			while (true) {
				const request = new Request(hop.url, {
					method: hop.method,
					headers: hop.headers,
					redirect: 'manual',
					...(hop.body != null && hop.method !== 'GET' && hop.method !== 'HEAD'
						? { body: hop.body }
						: {}),
				})
				response = await servePackageAppRequest({
					request,
					env: ctx.env,
					owner: target.owner,
					visitor: target.visitor,
					packagePath: hop.packagePath,
					dispatch: { agent: true, synthetic: args.synthetic === true },
				})
				await assertAppVisitConsent(target, response, request.url)
				if (!followRedirects || redirects.length >= appFetchMaxRedirects) break
				const next = nextRedirectRequest({
					response,
					requestUrl: hop.url,
					method: hop.method,
					headers: hop.headers,
					body: hop.body,
					appBaseUrl: target.appBaseUrl,
				})
				if (!next) break
				redirects.push({
					status: response.status,
					url: hop.url,
					location: next.location,
				})
				// The caller only gets the next hop, so a failed cancel loses nothing
				// they see; the runtime collects the body.
				void response.body?.cancel().catch((error: unknown) => {
					console.warn('app_fetch: could not cancel a redirect hop body', error)
				})
				hop = {
					url: next.url,
					packagePath: { ...hop.packagePath, restPath: next.restPath },
					method: next.method,
					headers: next.headers,
					body: next.body,
				}
			}

			const maxBytes = responseBodyCap(target.callerRequest, args.max_bytes)
			const { bytes, truncated } = await readResponseBodyWithTruncation(
				response,
				maxBytes,
			)
			// Base64 only has to fit the cap where the body lands in an agent's
			// context. A larger requested cap counts the bytes written to disk.
			const maxBase64SourceBytes =
				maxBytes <= appFetchDefaultMaxBodyBytes
					? Math.floor(maxBytes / 4) * 3
					: undefined
			const encoded = encodeAppFetchBody(
				response,
				bytes,
				maxBase64SourceBytes !== undefined ? { maxBase64SourceBytes } : {},
			)
			return {
				status: response.status,
				headers: collectSafeResponseHeaders(response),
				body: encoded.body,
				body_encoding: encoded.encoding,
				truncated: truncated || encoded.base64Truncated,
				redirected: redirects.length > 0,
				url: hop.url,
				redirects,
			}
		},
	},
)
