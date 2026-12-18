import type { OrgHostClient } from '../org-host/loader.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { executeGatewayFetch } from '#mcp/fetch-gateway.ts'
import { secretAuthorityHeaderName } from '#worker/secrets/secret-authority.ts'
import { capabilityProxyCredentialClientBinding } from '#worker/credentials/credential-client-handle.ts'
import {
	credentialCallMapToJson,
	type CredentialCallMap,
} from '#worker/credentials/credential-call-map.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { entitlementEmailForOwner } from '#worker/request-context/owner-id.ts'
import { capabilityProxyAuthenticatedFetchMaxBodyBytes } from './capability-proxy-authenticated-fetch.ts'
import { authorizeLocalExecutePackageBinding } from './capability-proxy-package-grants.ts'
import { capabilityProxyWorkflowStepRunId } from './capability-proxy-workflow-step-run.ts'
import type { ApiInvocationContext } from './context.ts'
import { invalidRequest } from './errors.ts'

/**
 * CapabilityProxy bridge for local ambient `fetch` that carries
 * secret and integration-token placeholders. Origin runs the
 * same `executeGatewayFetch` / `expandSecretPlaceholders` path as cloud
 * execute, so secret plaintext never enters local workerd and missing
 * secrets fail closed before any third-party request.
 *
 * Optional `packageId` is the package graph's signed binding from local
 * workerd (never a bare id). Origin verifies it and `package:execute`, then passes it as a `claimed` package stamp: it binds
 * package-scoped secrets / package-limited integrations, but the actor still
 * needs `secret:use` / `integration:use`. Only attested packages skip Use.
 *
 * Local execute has no run cap, so the gateway's 5-minute overall fetch
 * deadline is the only bound on time. The response is buffered before it is
 * returned (no streaming to local workerd), and a body over
 * `capabilityProxyAuthenticatedFetchMaxBodyBytes` (4 MiB) fails.
 */

export type CapabilityProxyGatewayFetchRequest = {
	packageId?: string
	request: {
		url: string
		method?: string
		headers?: Record<string, string>
		body?: string
		bodyBase64?: string
	}
}

function parseCapabilityProxyGatewayFetchArgsInternal(
	args: ReadonlyArray<unknown>,
): {
	parsed: CapabilityProxyGatewayFetchRequest
	decodedBodyBytes: Uint8Array<ArrayBuffer> | undefined
} {
	const first = args[0]
	if (first == null || typeof first !== 'object' || Array.isArray(first)) {
		throw invalidRequest(
			'gatewayFetch requires a single object argument: { request, packageId? }.',
		)
	}
	const record = first as Record<string, unknown>
	const packageId =
		typeof record.packageId === 'string' && record.packageId.trim()
			? record.packageId.trim()
			: undefined
	const requestValue = record.request
	if (
		requestValue == null ||
		typeof requestValue !== 'object' ||
		Array.isArray(requestValue)
	) {
		throw invalidRequest(
			'gatewayFetch requires request: { url, method?, headers?, body?, bodyBase64? }.',
		)
	}
	const request = requestValue as Record<string, unknown>
	const url = typeof request.url === 'string' ? request.url.trim() : ''
	if (!url) {
		throw invalidRequest('gatewayFetch request.url must be a non-empty string.')
	}
	const method =
		typeof request.method === 'string' && request.method.trim()
			? request.method.trim()
			: 'GET'
	const headers =
		request.headers != null &&
		typeof request.headers === 'object' &&
		!Array.isArray(request.headers)
			? Object.fromEntries(
					Object.entries(request.headers as Record<string, unknown>).flatMap(
						([key, value]) =>
							typeof value === 'string' ? [[key, value] as const] : [],
					),
				)
			: undefined
	const hasBody = Object.hasOwn(request, 'body') && request.body !== undefined
	const hasBodyBase64 =
		Object.hasOwn(request, 'bodyBase64') && request.bodyBase64 !== undefined
	if (hasBody && hasBodyBase64) {
		throw invalidRequest(
			'gatewayFetch request may include body or bodyBase64, not both.',
		)
	}
	if (hasBody && typeof request.body !== 'string') {
		throw invalidRequest(
			'gatewayFetch request.body must be a string when provided.',
		)
	}
	if (hasBodyBase64 && typeof request.bodyBase64 !== 'string') {
		throw invalidRequest(
			'gatewayFetch request.bodyBase64 must be a string when provided.',
		)
	}
	let body: string | undefined
	let bodyBase64: string | undefined
	let decodedBodyBytes: Uint8Array<ArrayBuffer> | undefined
	let byteLength = 0
	if (hasBody) {
		body = request.body as string
		byteLength = new TextEncoder().encode(body).byteLength
	} else if (hasBodyBase64) {
		bodyBase64 = request.bodyBase64 as string
		try {
			decodedBodyBytes = base64ToBytes(bodyBase64)
			byteLength = decodedBodyBytes.byteLength
		} catch {
			throw invalidRequest(
				'gatewayFetch request.bodyBase64 is not valid base64.',
			)
		}
	}
	if (byteLength > capabilityProxyAuthenticatedFetchMaxBodyBytes) {
		throw invalidRequest(
			`gatewayFetch request body exceeds ${capabilityProxyAuthenticatedFetchMaxBodyBytes} bytes.`,
		)
	}
	return {
		parsed: {
			...(packageId ? { packageId } : {}),
			request: {
				url,
				method,
				...(headers ? { headers } : {}),
				...(body !== undefined ? { body } : {}),
				...(bodyBase64 !== undefined ? { bodyBase64 } : {}),
			},
		},
		decodedBodyBytes,
	}
}

export function parseCapabilityProxyGatewayFetchArgs(
	args: ReadonlyArray<unknown>,
): CapabilityProxyGatewayFetchRequest {
	return parseCapabilityProxyGatewayFetchArgsInternal(args).parsed
}

export async function runCapabilityProxyGatewayFetch(input: {
	ctx: ApiInvocationContext
	args: ReadonlyArray<unknown>
	callMap?: CredentialCallMap | null
	orgHost?: OrgHostClient
}): Promise<Response> {
	const { parsed: call, decodedBodyBytes } =
		parseCapabilityProxyGatewayFetchArgsInternal(input.args)
	const orgUserId = requireMcpRequest(input.ctx.callerContext).org.id
	const stampedPackageId = call.packageId
		? await authorizeLocalExecutePackageBinding({
				db: input.ctx.env.APP_DB,
				env: input.ctx.env,
				request: input.ctx.callerContext.request,
				orgUserId,
				packageBinding: call.packageId,
			})
		: null

	const existingStorage = input.ctx.callerContext.storageContext
	const storageContext = {
		sessionId: existingStorage?.sessionId ?? null,
		appId: existingStorage?.appId ?? null,
		packageId: null,
		storageId: existingStorage?.storageId ?? null,
	}
	const requestBody = decodedBodyBytes ?? call.request.body
	const headers = new Headers(call.request.headers)
	headers.delete(secretAuthorityHeaderName)
	const response = await executeGatewayFetch({
		orgHost: input.orgHost,
		env: input.ctx.env,
		props: {
			workflowStepRunId: capabilityProxyWorkflowStepRunId(input.ctx),
			baseUrl: input.ctx.callerContext.baseUrl,
			userId: orgUserId,
			email: entitlementEmailForOwner(input.ctx.callerContext, orgUserId),
			request: input.ctx.callerContext.request,
			storageContext,
			claimedPackageId: stampedPackageId,
			legacyCredentialPicks: credentialCallMapToJson(input.callMap ?? null),
			credentialClientBinding: input.ctx.callerContext.request
				? capabilityProxyCredentialClientBinding(
						input.ctx.callerContext.request,
					)
				: null,
		},
		request: new Request(call.request.url, {
			method: call.request.method,
			headers,
			body: requestBody,
		}),
		...(input.ctx.waitUntil ? { waitUntil: input.ctx.waitUntil } : {}),
	})
	return response
}
