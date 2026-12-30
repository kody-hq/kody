/**
 * Node-side handlers for the workerd → bridge `POST /gateway-fetch` hop:
 * mock MSW path (buffered) or prod CapabilityProxy streaming hop.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CredentialCallMapInput } from './credential-call-map.js'
import {
	callCapabilityProxyGatewayFetchStream,
	gatewayFetchErrorHeaderName,
	gatewayFetchHeadersHeaderName,
	gatewayFetchMethodHeaderName,
	gatewayFetchPackageIdHeaderName,
	gatewayFetchUrlHeaderName,
	secretResolutionHeaderName,
	type CapabilityProxyClientInput,
} from './capability-proxy.js'
import { readBodyBuffer, writeWebResponse } from './local-runtime-bridge.js'
import { parseJson, readRateLimit } from './rate-limit.js'
import type { MockFetchGateway } from './mock/mock-fetch-gateway.js'

function headerValue(
	headers: IncomingMessage['headers'],
	name: string,
): string | undefined {
	const value = headers[name.toLowerCase()]
	if (Array.isArray(value)) return value[0]
	return value
}

export async function forwardLocalGatewayFetchStream(input: {
	request: IncomingMessage
	response: ServerResponse
	signal: AbortSignal
	client: CapabilityProxyClientInput
	credentialSelections?: CredentialCallMapInput
	pinnedCredentials?: CredentialCallMapInput
	mockFetchGateway?: MockFetchGateway
}): Promise<void> {
	const unresolved = Object.entries(input.credentialSelections ?? {}).filter(
		([key, selection]) => {
			const pinned = input.pinnedCredentials?.[key]
			return (
				!Array.isArray(pinned) ||
				pinned.length !== (Array.isArray(selection) ? selection.length : 1)
			)
		},
	)
	if (unresolved.length) {
		throw new Error(
			`Cannot stream with unresolved --credential selections: ${unresolved.map(([key]) => key).join(', ')}. Check your credential selections and try again.`,
		)
	}
	const url = headerValue(
		input.request.headers,
		gatewayFetchUrlHeaderName,
	)?.trim()
	if (!url) {
		await writeWebResponse(
			input.response,
			Response.json(
				{
					error: {
						code: 'invalid_request',
						message:
							'X-Kody-Gateway-Url is required and must be a non-empty absolute URL.',
					},
				},
				{
					status: 400,
					headers: {
						'Cache-Control': 'no-store',
						[gatewayFetchErrorHeaderName]: 'invalid_request',
					},
				},
			),
		)
		return
	}

	if (input.mockFetchGateway) {
		const body = await readBodyBuffer(input.request)
		const method =
			headerValue(
				input.request.headers,
				gatewayFetchMethodHeaderName,
			)?.trim() || 'GET'
		const packageId = headerValue(
			input.request.headers,
			gatewayFetchPackageIdHeaderName,
		)?.trim()
		const rawHeaders = headerValue(
			input.request.headers,
			gatewayFetchHeadersHeaderName,
		)
		let headers: Record<string, string> = {}
		if (rawHeaders) {
			try {
				const parsed = JSON.parse(rawHeaders) as unknown
				if (
					parsed != null &&
					typeof parsed === 'object' &&
					!Array.isArray(parsed)
				) {
					headers = Object.fromEntries(
						Object.entries(parsed as Record<string, unknown>).flatMap(
							([key, value]) =>
								typeof value === 'string' ? [[key, value] as const] : [],
						),
					)
				}
			} catch {
				await writeWebResponse(
					input.response,
					Response.json(
						{
							error: {
								code: 'invalid_request',
								message:
									'X-Kody-Gateway-Headers must be valid JSON: an object of header names to string values.',
							},
						},
						{
							status: 400,
							headers: {
								'Cache-Control': 'no-store',
								[gatewayFetchErrorHeaderName]: 'invalid_request',
							},
						},
					),
				)
				return
			}
		}
		const contentType = headerValue(input.request.headers, 'content-type')
		if (contentType) headers['content-type'] = contentType
		const resolution = headerValue(
			input.request.headers,
			secretResolutionHeaderName,
		)
		if (resolution) headers[secretResolutionHeaderName] = resolution
		const result = await input.mockFetchGateway.handle(
			{
				...(packageId ? { packageId } : {}),
				request: {
					url,
					method,
					headers,
					...(body.byteLength > 0
						? { bodyBase64: body.toString('base64') }
						: {}),
				},
			},
			input.signal,
		)
		const nullBody =
			result.status === 101 ||
			result.status === 103 ||
			result.status === 204 ||
			result.status === 205 ||
			result.status === 304
		const bytes = Buffer.from(result.bodyBase64 ?? '', 'base64')
		await writeWebResponse(
			input.response,
			new Response(nullBody ? null : bytes, {
				status: result.status,
				statusText: result.statusText,
				headers: result.headers,
			}),
		)
		return
	}

	const method = headerValue(
		input.request.headers,
		gatewayFetchMethodHeaderName,
	)
	const packageId = headerValue(
		input.request.headers,
		gatewayFetchPackageIdHeaderName,
	)
	const rawHeaders = headerValue(
		input.request.headers,
		gatewayFetchHeadersHeaderName,
	)
	let outboundHeaders: Record<string, string> | undefined
	if (rawHeaders) {
		try {
			const parsed = JSON.parse(rawHeaders) as unknown
			if (
				parsed != null &&
				typeof parsed === 'object' &&
				!Array.isArray(parsed)
			) {
				outboundHeaders = Object.fromEntries(
					Object.entries(parsed as Record<string, unknown>).flatMap(
						([key, value]) =>
							typeof value === 'string' ? [[key, value] as const] : [],
					),
				)
			}
		} catch {
			await writeWebResponse(
				input.response,
				Response.json(
					{
						error: {
							code: 'invalid_request',
							message:
								'X-Kody-Gateway-Headers must be valid JSON: an object of header names to string values.',
						},
					},
					{
						status: 400,
						headers: {
							'Cache-Control': 'no-store',
							[gatewayFetchErrorHeaderName]: 'invalid_request',
						},
					},
				),
			)
			return
		}
	}
	const contentType = headerValue(input.request.headers, 'content-type')
	const secretResolution = headerValue(
		input.request.headers,
		secretResolutionHeaderName,
	)
	const contentLength = headerValue(input.request.headers, 'content-length')
	const upstream = await callCapabilityProxyGatewayFetchStream({
		...input.client,
		signal: input.signal,
		gateway: {
			url,
			...(method ? { method } : {}),
			...(packageId ? { packageId } : {}),
			...(outboundHeaders ? { headers: outboundHeaders } : {}),
			...(input.pinnedCredentials
				? { credentials: input.pinnedCredentials }
				: {}),
			...(contentType ? { contentType } : {}),
			...(secretResolution ? { secretResolution } : {}),
		},
		body: input.request,
		...(contentLength ? { contentLength } : {}),
	})
	await writeWebResponse(input.response, await withRateLimitFields(upstream))
}

/** Lift a Kody 429 on the hop into the fields `gatewayFetchStream` throws with. */
async function withRateLimitFields(upstream: Response): Promise<Response> {
	if (
		upstream.status !== 429 ||
		!upstream.headers.has(gatewayFetchErrorHeaderName)
	) {
		return upstream
	}
	const text = await upstream.text()
	const body = parseJson(text) as { error?: object } | null
	const rateLimit = readRateLimit(upstream, body)
	const headers = new Headers(upstream.headers)
	headers.delete('content-length')
	return new Response(
		rateLimit && typeof body?.error === 'object'
			? JSON.stringify({ error: { ...body.error, ...rateLimit } })
			: text,
		{ status: upstream.status, headers },
	)
}
