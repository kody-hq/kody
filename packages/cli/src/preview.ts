import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, readFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { assertTokenSafeApiUrl } from './capability-proxy.js'
import { publishBuildUploadUrl, ticketFetch } from './local-publish-build.js'
import { openUrl } from './open-url.js'

type PreviewFlags = {
	from?: string
	name?: string
	ttl?: string
	open?: boolean
	json?: boolean
}
type Call = (
	operationId: string,
	params: Record<string, unknown>,
) => Promise<unknown>
type Preview = {
	preview_id: string
	url: string
	name: string
	expires_at: string
	deployment_digest: string | null
}
type Upload = {
	build_id: string
	upload_path: string
	upload_ticket: string
	chunk_bytes: number
	max_upload_bytes: number
}

function ttlSeconds(ttl?: string) {
	if (ttl === undefined) return {}
	const match = /^(\d+)([smhd])?$/.exec(ttl)
	const units = { s: 1, m: 60, h: 3600, d: 86400 } as const
	const seconds = match
		? Number(match[1]) * units[(match[2] ?? 's') as keyof typeof units]
		: NaN
	if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 30 * 86400)
		throw new Error(
			'Use a TTL between 1 second and 30 days, for example --ttl 7d.',
		)
	return { ttl_seconds: seconds }
}

const excluded = new Set([
	'node_modules',
	'package.json',
	'package-lock.json',
	'npm-shrinkwrap.json',
	'pnpm-lock.yaml',
	'pnpm-workspace.yaml',
	'yarn.lock',
	'bun.lock',
	'bun.lockb',
])
const privateFile = /(?:^|\.)(?:env|pem|key|pfx|p12|sql|sqlite|sqlite3)$/i
const assetPath = /^[^.%/\\\p{Cc}][^%/\\\p{Cc}]*$/u

function statIfPresent(path: string) {
	return lstat(path).catch((error: NodeJS.ErrnoException) => {
		if (error.code === 'ENOENT') return null
		throw error
	})
}

async function resolveStaticPreviewInput(cwd: string, path?: string) {
	const root = resolve(cwd, path ?? '.')
	const rootStat = await statIfPresent(root)
	if (rootStat?.isFile() && basename(root) === 'index.html') {
		return {
			kind: 'file' as const,
			file: { path: 'index.html', local: root, size: rootStat.size },
		}
	}
	if (!rootStat?.isDirectory())
		throw new Error(
			'Choose a built assets directory or an index.html file, not a symlink.',
		)
	const manifest = join(root, 'package.json')
	const manifestStat = await statIfPresent(manifest)
	if (manifestStat?.isSymbolicLink())
		throw new Error('Cannot read a symlink: package.json')
	if (manifestStat?.isFile()) {
		const pkg = JSON.parse(await readFile(manifest, 'utf8')) as {
			kody?: { app?: unknown }
		}
		if (pkg?.kody?.app)
			throw new Error(
				'Full-stack package app previews are not supported yet. To preview only its built static assets, pass the output directory without --from.',
			)
	}
	if (path !== undefined) return { kind: 'directory' as const, path: root }
	for (const candidate of [root, join(root, 'dist'), join(root, 'build')]) {
		const stat = await statIfPresent(candidate)
		if (!stat?.isDirectory()) continue
		const index = await statIfPresent(join(candidate, 'index.html'))
		if (index?.isFile()) return { kind: 'directory' as const, path: candidate }
	}
	throw new Error(
		'No index.html found in this directory, dist/, or build/. Specify the built assets directory explicitly.',
	)
}

async function listAssets(directory: string) {
	const files: Array<{ path: string; local: string; size: number }> = []
	const root = await lstat(directory)
	if (!root.isDirectory())
		throw new Error('Choose a built assets directory, not a file or symlink.')
	const walk = async (folder: string, prefix: string) => {
		const entries = await readdir(folder, { withFileTypes: true })
		for (const entry of entries) {
			if (
				entry.name.startsWith('.') ||
				excluded.has(entry.name) ||
				privateFile.test(entry.name)
			)
				continue
			const path = prefix + entry.name
			if (
				!assetPath.test(entry.name) ||
				entry.name.endsWith('.') ||
				path.length > 1024
			)
				throw new Error(`Invalid asset path: ${path}`)
			const local = join(folder, entry.name)
			if (entry.isSymbolicLink())
				throw new Error(`Cannot upload a symlink: ${path}`)
			if (entry.isDirectory()) await walk(local, path + '/')
			else if (entry.isFile()) {
				const stat = await lstat(local)
				if (!stat.isFile())
					throw new Error(`Asset changed while preparing the preview: ${path}`)
				files.push({ path, local, size: stat.size })
				if (files.length > 4096)
					throw new Error('A preview can contain at most 4096 assets.')
			} else throw new Error(`Not a regular asset file: ${path}`)
		}
	}
	await walk(directory, '')
	if (!files.length) throw new Error('No built assets found in this directory.')
	return files
}

async function uploadAssets(input: {
	apiUrl: string
	upload: Upload
	files: Awaited<ReturnType<typeof listAssets>>
	fetchFn: typeof fetch
}) {
	const { upload, files, fetchFn } = input
	assertTokenSafeApiUrl(input.apiUrl)
	if (
		upload.upload_path !== `/v1/publish-builds/${upload.build_id}` ||
		!/^pb_[0-9a-f]{24}$/.test(upload.build_id)
	)
		throw new Error('Kody returned an invalid preview upload path.')
	const chunkBytes = upload.chunk_bytes
	if (
		!Number.isSafeInteger(chunkBytes) ||
		chunkBytes < 1 ||
		chunkBytes > 4 * 1024 * 1024
	)
		throw new Error('Kody returned an invalid preview chunk size.')
	if (
		files.reduce((size, file) => size + file.size, 0) > upload.max_upload_bytes
	)
		throw new Error('The built assets exceed the preview upload size limit.')
	const ticket = {
		uploadUrl: publishBuildUploadUrl(input.apiUrl, upload.upload_path),
		ticket: upload.upload_ticket,
	}
	const uploaded = new Set<string>()
	const assets: Array<{ path: string; size: number; chunks: Array<string> }> =
		[]
	for (const file of files) {
		const handle = await open(
			file.local,
			constants.O_RDONLY |
				(constants.O_NOFOLLOW ?? 0) |
				(constants.O_NONBLOCK ?? 0),
		)
		try {
			const before = await handle.stat()
			if (!before.isFile() || before.size !== file.size)
				throw new Error(`Asset changed while uploading: ${file.path}`)
			const chunks: Array<string> = []
			for (let offset = 0; offset < file.size; offset += chunkBytes) {
				const chunk = new Uint8Array(Math.min(chunkBytes, file.size - offset))
				const result = await handle.read(chunk, 0, chunk.byteLength, offset)
				if (result.bytesRead !== chunk.byteLength)
					throw new Error(`Asset changed while uploading: ${file.path}`)
				const digest = createHash('sha256').update(chunk).digest('hex')
				chunks.push(digest)
				if (uploaded.has(digest)) continue
				await ticketFetch(fetchFn, ticket, `/blobs/${digest}`, {
					method: 'PUT',
					headers: { 'content-type': 'application/octet-stream' },
					body: chunk,
				})
				uploaded.add(digest)
			}
			const after = await handle.stat()
			if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
				throw new Error(`Asset changed while uploading: ${file.path}`)
			assets.push({ path: file.path, size: file.size, chunks })
		} finally {
			await handle.close()
		}
	}
	const sealed = await ticketFetch(fetchFn, ticket, '/seal', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			purpose: 'direct_assets',
			version: 1,
			files: assets,
		}),
	})
	if (sealed.body.status !== 'sealed')
		throw new Error(
			'Kody did not seal the preview; upload your built assets again.',
		)
}

const commands: ReadonlyMap<string, string> = new Map([
	['list', 'packagePreviewList'],
	['share', 'packagePreviewShare'],
	['promote', 'packagePreviewPromote'],
	['delete', 'packagePreviewDelete'],
])

export async function runPreview(input: {
	positionals: Array<string>
	flags: PreviewFlags
	cwd: string
	apiUrl: string
	call: Call
	write: (text: string) => void
	writeErr: (text: string) => void
	fetchFn?: typeof fetch
}) {
	const [first, id, ...extra] = input.positionals
	const { flags, call, write } = input
	const operation = first && commands.get(first)
	const ttl = ttlSeconds(flags.ttl)
	const from = flags.from ? { from: flags.from } : {}
	let result: unknown
	let url: string | undefined
	if (operation) {
		if (
			extra.length ||
			flags.name ||
			(first === 'list' ? id || flags.open : !id || flags.from) ||
			(flags.ttl !== undefined && first !== 'share') ||
			(flags.open && first === 'delete')
		)
			throw new Error(
				`Invalid options for kody preview ${first}. Run it with --help for usage.`,
			)
		result = await call(
			operation,
			first === 'list' ? from : { preview_id: id, ...ttl },
		)
		url = (result as { url?: string }).url
	} else {
		if (id || (flags.name && flags.from))
			throw new Error(
				'Usage: kody preview [dir] [--from <app> | --name <name>] [--ttl <duration>] [--open] [--json]',
			)
		const source = await resolveStaticPreviewInput(input.cwd, first)
		const files =
			source.kind === 'file' ? [source.file] : await listAssets(source.path)
		const projectPath =
			source.kind === 'file'
				? resolve(source.file.local, '..')
				: first === undefined
					? resolve(input.cwd)
					: source.path
		const name =
			flags.name ??
			(basename(projectPath)
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '') ||
				'site')
		const prepared = (await call('packagePreviewCreate', {
			...ttl,
			...(flags.from ? from : { name }),
		})) as { preview: Preview; upload?: Upload }
		if (!prepared.upload)
			throw new Error('Kody did not provide a preview upload ticket.')
		await uploadAssets({
			apiUrl: input.apiUrl,
			upload: prepared.upload,
			files,
			fetchFn: input.fetchFn ?? fetch,
		})
		const created = (await call('packagePreviewCreate', {
			preview_id: prepared.preview.preview_id,
			build_id: prepared.upload.build_id,
		})) as { preview: Preview }
		result = created
		url = created.preview.url
	}
	if (flags.json) write(`${JSON.stringify(result, null, 2)}\n`)
	else if (url) write(`${url}\n`)
	else if (first === 'list') {
		const previews = (result as { previews: Array<Preview> }).previews
		write(
			previews.length
				? previews
						.map(
							(preview) =>
								`${preview.preview_id}  ${preview.name}  ${preview.deployment_digest ? preview.url : 'upload pending'}  expires ${preview.expires_at}\n`,
						)
						.join('')
				: 'No active previews.\n',
		)
	} else if (first === 'delete') write('Preview deleted.\n')
	else write(`${JSON.stringify(result, null, 2)}\n`)
	if (flags.open && url && !(await openUrl(url)))
		input.writeErr(
			'Could not open your browser. Open the printed URL manually.\n',
		)
}
