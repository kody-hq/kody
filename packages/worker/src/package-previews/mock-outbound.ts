import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { createDynamicWorkerCompatibilityOptions } from '#worker/dynamic-worker-compatibility.ts'
import {
	gatewayErrorResponse,
	withoutForgedGatewayErrorHeader,
} from '#mcp/sandbox-rpc-outcome.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import type { PackagePreviewRuntimeIdentity } from './runtime-identity.ts'

export type SealedPackagePreviewMocks = {
	mainModule: string
	modules: WorkerLoaderModules
}

export async function fetchPackagePreviewMock(input: {
	loader: Env['APP_LOADER']
	preview: PackagePreviewRuntimeIdentity
	mocks?: SealedPackagePreviewMocks
	request: Request
}) {
	const rejectUnmocked = () =>
		gatewayErrorResponse(new Error('No mock matched this preview request.'))
	if (!input.mocks) return rejectUnmocked()
	const { mainModule, modules } = input.mocks
	const request = new Request(input.request, { redirect: 'manual' })
	for (const name of Array.from(request.headers.keys())) {
		if (
			name.startsWith('x-kody-') ||
			name === 'authorization' ||
			name === 'proxy-authorization' ||
			name === 'cookie'
		) {
			request.headers.delete(name)
		}
	}
	const worker = input.loader.get(
		JSON.stringify([
			'preview-mocks',
			input.preview.id,
			input.preview.artifactDigest,
		]),
		() => ({
			...createDynamicWorkerCompatibilityOptions(),
			mainModule,
			modules,
			globalOutbound: null,
		}),
	)
	let response: Response
	try {
		response = await withDeadline(
			{
				label: 'package_preview.mock_fetch',
				timeoutMs: outboundTimeoutMs.http,
			},
			() => worker.getEntrypoint().fetch(request),
		)
	} catch (error) {
		return gatewayErrorResponse(error)
	}
	if ([301, 302, 303, 307, 308].includes(response.status)) {
		await response.body?.cancel()
		return rejectUnmocked()
	}
	return withoutForgedGatewayErrorHeader(response)
}
