import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import {
	normalizePackageAppAssetsPath,
	readPackageAppAssetsDirectoryValue,
	uploadedPackageAppAssetMaxBytes,
	uploadedPackageAppAssetMaxFileBytes,
	uploadedPackageAppAssetMaxFiles,
	type UploadedPackageAppAssetFile,
} from '@kody-internal/shared/package-app-assets-declaration.ts'
import { cliApiHeaders } from './client-telemetry.js'
import { git, gitText, publishBuildUploadUrl } from './local-publish-build.js'

const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(2) + ' MiB'

export async function planPackagePublishAssets(cwd: string) {
	const top = await gitText(cwd, ['rev-parse', '--show-toplevel']).catch(
		() => null,
	)
	if (!top) return null
	const repo = await realpath(top)
	let manifestPath = path
		.relative(repo, await realpath(cwd))
		.split(path.sep)
		.join('/')
	let contents: string | null = null
	for (;;) {
		const candidate = path.posix.join(manifestPath, 'package.json')
		contents = await gitText(repo, ['show', `HEAD:${candidate}`]).catch(
			() => null,
		)
		if (contents) {
			manifestPath = candidate
			break
		}
		if (!manifestPath || manifestPath === '.') return null
		manifestPath = path.posix.dirname(manifestPath)
	}
	const manifest = JSON.parse(contents) as {
		kody?: { app?: { assets?: unknown } }
	}
	const value = readPackageAppAssetsDirectoryValue(manifest?.kody?.app?.assets)
	const directory = value ? normalizePackageAppAssetsPath(value) : null
	if (!directory) return null
	const parent = path.posix.dirname(manifestPath)
	const relative = path.posix.join(parent, directory)
	const ignored = await git(repo, ['check-ignore', '--', relative + '/']).then(
		() => true,
		() => false,
	)
	if (!ignored) return null
	const list = async (...flags: Array<string>) =>
		(
			await git(repo, [
				'--literal-pathspecs',
				'ls-files',
				'-z',
				...flags,
				'--',
				relative,
			])
		)
			.toString('utf8')
			.split('\0')
			.filter(Boolean)
	if ((await list('--cached')).length) return null
	const root = path.join(repo, relative)
	const rootStat = await lstat(root).catch((error: NodeJS.ErrnoException) => {
		if (error.code === 'ENOENT') return null
		throw error
	})
	if (!rootStat) return null
	if (!rootStat.isDirectory() || (await realpath(root)) !== root)
		throw new Error(
			`Asset directory "${relative}" must be a regular, non-symlink directory.`,
		)
	const paths = (
		await list('--others', '--ignored', '--exclude-standard')
	).sort()
	if (!paths.length) return null
	const local = []
	for (const file of paths) {
		const absolute = path.join(repo, file)
		const stat = await lstat(absolute)
		if (!stat.isFile() || (await realpath(absolute)) !== absolute)
			throw new Error(`Asset "${file}" must be a regular, non-symlink file.`)
		local.push({
			path: file.slice(relative.length + 1),
			size: stat.size,
			absolute,
		})
	}
	const bytes = local.reduce((sum, file) => sum + file.size, 0)
	const largest = [...local]
		.sort((a, b) => b.size - a.size)
		.slice(0, 5)
		.map(({ path, size }) => ({ path, size }))
	const overFile = largest[0]?.size > uploadedPackageAppAssetMaxFileBytes
	const limit = overFile
		? '95 MiB per-file limit'
		: bytes > uploadedPackageAppAssetMaxBytes
			? '512 MiB release limit'
			: local.length > uploadedPackageAppAssetMaxFiles
				? '2,000-file release limit'
				: null
	if (limit)
		throw new Error(
			`App assets exceed the ${limit}: ${mib(bytes)}, ${local.length} files. Largest: ${largest.map((file) => `${file.path} (${mib(file.size)})`).join(', ')}. ${overFile || bytes > uploadedPackageAppAssetMaxBytes ? 'Compress the largest asset before publishing.' : 'Remove unused generated files before publishing.'}`,
		)
	const files: Array<UploadedPackageAppAssetFile> = []
	const pathsByHash = new Map<string, string>()
	for (const file of local) {
		const hash = createHash('sha256')
		for await (const chunk of createReadStream(file.absolute))
			hash.update(chunk)
		const sha256 = hash.digest('hex')
		files.push({ path: file.path, size: file.size, sha256 })
		pathsByHash.set(sha256, file.absolute)
	}
	return {
		manifestPath,
		directory: relative,
		bytes,
		largest,
		files,
		pathsByHash,
	}
}

export async function transferPackagePublishAssets(input: {
	plan: NonNullable<Awaited<ReturnType<typeof planPackagePublishAssets>>>
	apiUrl: string
	upload: {
		build_id: string
		upload_path: string
		upload_ticket: string
		manifest_path: string
	}
	dryRun?: boolean
	fetchFn?: typeof fetch
}) {
	const { plan, upload } = input
	if (plan.manifestPath !== upload.manifest_path)
		throw new Error(
			`Asset planning used "${plan.manifestPath}" but Kody publishes "${upload.manifest_path}". Run the command from the package directory.`,
		)
	const url =
		publishBuildUploadUrl(input.apiUrl, upload.upload_path) + '/assets'
	const send = async (suffix: string, init: RequestInit) => {
		const result = await (input.fetchFn ?? fetch)(url + suffix, {
			...init,
			redirect: 'error',
			headers: {
				...cliApiHeaders(),
				...init.headers,
				authorization: `Bearer ${upload.upload_ticket}`,
			},
		})
		const body = (await result.json()) as {
			missing?: Array<string>
			error?: { message?: string }
		}
		if (!result.ok)
			throw new Error(
				body.error?.message ??
					`Asset upload failed (HTTP ${result.status}). Retry publish.`,
			)
		return body
	}
	const document = {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(plan.files),
	}
	const { missing } = await send('/missing', document)
	if (!Array.isArray(missing))
		throw new Error('Kody did not return the missing asset hashes.')
	const byHash = new Map(plan.files.map((file) => [file.sha256, file]))
	const files = missing.map((hash) => {
		const file = byHash.get(hash)
		if (!file)
			throw new Error('Kody requested an asset outside the upload manifest.')
		return file
	})
	if (!input.dryRun) {
		for (const file of files) {
			const put: RequestInit = {
				method: 'PUT',
				headers: { 'content-length': String(file.size) },
				body: file.size
					? (Readable.toWeb(
							createReadStream(plan.pathsByHash.get(file.sha256)!),
						) as ReadableStream<Uint8Array>)
					: new Uint8Array(),
				duplex: 'half',
			}
			await send('/' + file.sha256, put)
		}
		await send('/seal', document)
	}
	return {
		buildId: upload.build_id,
		directory: plan.directory,
		fileCount: plan.files.length,
		bytes: plan.bytes,
		largest: plan.largest,
		wouldUpload: files.map(({ path, size }) => ({ path, size })),
		uploadBytes: files.reduce((sum, file) => sum + file.size, 0),
	}
}
