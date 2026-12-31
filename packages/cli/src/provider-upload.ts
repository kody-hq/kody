import { localBuildOutput } from './local-build-output.js'
import { checkBuildRequest } from '@kody-internal/shared/build-contract.ts'
import { assertTokenSafeApiUrl } from './capability-proxy.js'
import { publishBuilderVersion } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import {
	publishBuildUploadUrl,
	runLocalPublishBuild,
} from './local-publish-build.js'

// The upload job runs in a clean checkout, separate from dependency scripts.
// Never accept an upload destination from the job payload.
export async function uploadProviderBuild(input: {
	job: Record<string, unknown>
	dir: string
	apiUrl: string
	fetchFn?: typeof fetch
}) {
	assertTokenSafeApiUrl(input.apiUrl)
	const {
		commit,
		buildId,
		ticket,
		packageId,
		assetDirectory,
		builderVersion,
		expiresAt,
	} = input.job
	if (
		typeof commit !== 'string' ||
		!/^[a-f0-9]{40}$/.test(commit) ||
		typeof buildId !== 'string' ||
		!/^pb_[a-f0-9]{24}$/.test(buildId) ||
		typeof ticket !== 'string' ||
		!ticket.startsWith('kpb_') ||
		typeof packageId !== 'string' ||
		!packageId ||
		(assetDirectory !== null &&
			(typeof assetDirectory !== 'string' || !assetDirectory)) ||
		(assetDirectory === null && !input.job.buildRequest) ||
		builderVersion !== publishBuilderVersion ||
		typeof expiresAt !== 'string' ||
		!(Date.parse(expiresAt) > Date.now())
	)
		throw new Error('Expected a current Kody build request on stdin.')
	if (input.job.buildRequest !== undefined)
		checkBuildRequest(input.job.buildRequest, {
			packageId,
			commit,
			assetDirectory,
		})
	const uploadUrl = publishBuildUploadUrl(
		input.apiUrl,
		'/v1/publish-builds/' + buildId,
	)
	const output =
		input.job.streamOutput === true
			? localBuildOutput(input.fetchFn ?? fetch, { ticket, uploadUrl })
			: undefined
	try {
		return await runLocalPublishBuild({
			...(output
				? {
						log: output.line,
						onOutput: output.line,
						flushOutput: () => output.finish(),
					}
				: {}),
			dir: input.dir,
			apiUrl: input.apiUrl,
			...(assetDirectory ? { prebuiltDirectory: assetDirectory } : {}),
			...(input.job.buildRequest
				? { buildRequest: input.job.buildRequest }
				: {}),
			...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
			ticket: {
				...(typeof input.job.builderDigest === 'string'
					? { builderDigest: input.job.builderDigest }
					: {}),
				commit,
				buildId,
				packageId,
				userId: '',
				ticket,
				uploadUrl,
			},
		})
	} catch (error) {
		await output?.finish(true)
		throw error
	}
}
