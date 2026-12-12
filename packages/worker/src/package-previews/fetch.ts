import { z } from 'zod'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	collectSafeRequestHeaders,
	collectSafeResponseHeaders,
	encodeAppFetchBody,
	readResponseBodyWithTruncation,
} from '#mcp/capabilities/packages/app-fetch.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import {
	ApiError,
	apiErrorCodes,
	invalidRequest,
	notFound,
} from '#worker/open-api/errors.ts'
import {
	getRuntimeWorkerService,
	hasLocalPackageAppRuntimeBridge,
} from '#worker/runtime-worker-service.ts'
import {
	loadPreviewMember,
	packagePreviewOrigin,
	serveAuthorizedPackagePreview,
} from './origin.ts'
import { getActivePackagePreview } from './repo.ts'

const bodyLimit = 102_400
export const previewFetchSchema = z
	.object({
		id: z.string().regex(/^[a-f0-9]{32}$/),
		path: z.string().max(4096),
		method: z
			.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
			.default('GET'),
		body: z.string().max(bodyLimit).optional(),
		headers: z.record(z.string(), z.string()).optional(),
	})
	.strict()

export async function fetchPackagePreviewOnRuntime(
	env: Env,
	input: {
		id: string
		request: Request
		caller: RequestContext
	},
) {
	const { id, request, caller } = input
	const row = await getActivePackagePreview({ db: env.APP_DB, id })
	const origin = packagePreviewOrigin(env, id)
	if (
		!row?.artifact_digest ||
		row.org_id !== caller.org.id ||
		!caller.actor ||
		!caller.membership ||
		!origin ||
		new URL(request.url).origin !== origin
	)
		throw notFound('Preview not found.')
	await authorizePackageWrite(
		{ env, request: caller },
		{ id: row.source_package_id, userId: row.org_id },
	)
	const visitor = await loadPreviewMember({
		env,
		orgId: row.org_id,
		stableUserId: caller.actor.userId,
		issuedAt: Date.now(),
	})
	if (!visitor) throw notFound('Preview not found.')
	return serveAuthorizedPackagePreview({ env, request, row, visitor })
}

export async function fetchPackagePreview(
	env: Env,
	caller: RequestContext | null,
	input: z.infer<typeof previewFetchSchema>,
) {
	if (!caller?.actor || !caller.membership) throw notFound('Preview not found.')
	const origin = packagePreviewOrigin(env, input.id)
	if (!origin) throw notFound('Preview origin is unavailable.')
	if (
		!input.path.startsWith('/') ||
		input.path.startsWith('//') ||
		/[\\#\s]/.test(input.path)
	)
		throw invalidRequest('Preview fetch requires a path on the preview origin.')
	const url = new URL(input.path, origin)
	if (url.origin !== origin)
		throw invalidRequest('Preview fetch must stay on the preview origin.')
	if (
		input.body !== undefined &&
		(['GET', 'HEAD'].includes(input.method) ||
			new TextEncoder().encode(input.body).length > bodyLimit)
	)
		throw invalidRequest(
			'Preview fetch body is not allowed for this method or exceeds the size limit.',
		)
	let request: Request
	try {
		request = new Request(url, {
			method: input.method,
			body: input.body,
			headers: collectSafeRequestHeaders(input.headers),
			redirect: 'manual',
		})
	} catch {
		throw invalidRequest('Invalid preview fetch request.')
	}
	const dispatch = { id: input.id, request, caller }
	const runtime = getRuntimeWorkerService(env)
	const response = await withDeadline(
		{
			label: 'package_preview.control_fetch',
			timeoutMs: outboundTimeoutMs.http,
		},
		async () => {
			if (hasLocalPackageAppRuntimeBridge())
				return fetchPackagePreviewOnRuntime(env, dispatch)
			if (runtime) {
				const result = await runtime.fetchPackagePreview(dispatch)
				if ('response' in result) return result.response
				const code =
					apiErrorCodes.find((code) => code === result.error.code) ??
					'internal_error'
				throw new ApiError({ ...result.error, code })
			}
			throw notFound('Preview runtime is unavailable.')
		},
	)
	const { bytes, truncated } = await withDeadline(
		{
			label: 'package_preview.fetch_response',
			timeoutMs: outboundTimeoutMs.http,
		},
		() => readResponseBodyWithTruncation(response, bodyLimit),
	)
	const { body, encoding } = encodeAppFetchBody(response, bytes)
	return {
		status: response.status,
		headers: collectSafeResponseHeaders(response),
		body,
		body_encoding: encoding,
		truncated,
		url: url.href,
	}
}
