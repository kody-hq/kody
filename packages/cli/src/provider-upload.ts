import { checkBuildRequest } from '@kody-internal/shared/build-contract.ts'
import { assertTokenSafeApiUrl } from './capability-proxy.js'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { publishBuilderVersion } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import {
	assertGeneratedAssetPath,
	maxGeneratedAssetBytes,
	maxRepoSourceFileBytes,
	maxGeneratedAssets,
} from '@kody-internal/shared/publish-assets.ts'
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
	return runLocalPublishBuild({
		dir: input.dir,
		apiUrl: input.apiUrl,
		...(assetDirectory ? { prebuiltDirectory: assetDirectory } : {}),
		...(input.job.buildRequest ? { buildRequest: input.job.buildRequest } : {}),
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
			uploadUrl: publishBuildUploadUrl(
				input.apiUrl,
				'/v1/publish-builds/' + buildId,
			),
		},
	})
}

export async function collectPrebuiltFiles(dir: string, directory: string) {
	const root = await realpath(dir)
	const output = join(root, directory)
	if (
		(await realpath(output)) !== output ||
		!(await lstat(output)).isDirectory()
	)
		throw new Error('Expected a regular build directory.')
	const files: Array<{ path: string; bytes: Buffer }> = []
	let total = 0
	async function visit(folder: string) {
		for (const name of await readdir(join(root, folder))) {
			const path = folder + '/' + name
			assertGeneratedAssetPath(directory, path)
			const file = join(root, path)
			const stat = await lstat(file)
			if (stat.isDirectory()) {
				await visit(path)
				continue
			}
			if (!stat.isFile() || stat.nlink !== 1)
				throw new Error('Only regular build files are supported.')
			if (stat.size > maxRepoSourceFileBytes)
				throw new Error('A generated file exceeds 10 MiB.')
			total += stat.size
			if (total > maxGeneratedAssetBytes || files.length >= maxGeneratedAssets)
				throw new Error('Static output exceeds 16 MiB or 1,024 files.')
			files.push({ path, bytes: await readFile(file) })
		}
	}
	await visit(directory)
	if (!files.length) throw new Error('The build directory is empty.')
	return files
}
