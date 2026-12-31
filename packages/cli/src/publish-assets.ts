import {
	maxGeneratedAssetBytes,
	maxGeneratedAssetFileBytes,
	maxGeneratedAssets,
	isGeneratedAssetPath,
	assetBuildScript,
} from '@kody-internal/shared/publish-assets.ts'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, constants } from 'node:fs'
import { lstat, open, readFile, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
	isExternalAssetDirectory,
	normalizePackageAppAssetsPath,
	readPackageAppAssetsDirectoryValue,
} from '@kody-internal/shared/package-app-assets-declaration.ts'
import {
	packageAppClientModuleNamePattern,
	packageAppVersionAssetName,
} from '@kody-internal/shared/package-app-client-module-name.ts'
import {
	packageCheckBody,
	type PackageCheckFiles,
} from './package-check-files.js'
import { publishBuildUploadUrl, ticketFetch } from './local-publish-build.js'
import {
	uploadedMessage,
	type BuilderLine,
} from './execution-context/build-output.js'
import { packageGitEnv } from './package-git-env.js'

const exec = promisify(execFile)
const mib = 1024 * 1024
export function sourceSizes(tree: PackageCheckFiles) {
	const files = Object.entries({
		...Object.fromEntries(
			Object.entries(tree.files).map(([path, text]) => [
				path,
				Buffer.byteLength(text),
			]),
		),
		...tree.binaryFiles,
	}).sort((a, b) => Number(b[1]) - Number(a[1]))
	return {
		raw_bytes: files.reduce((sum, [, bytes]) => sum + Number(bytes), 0),
		files: files.length,
		encoded_bytes: Buffer.byteLength(JSON.stringify(packageCheckBody(tree))),
		largest: files.slice(0, 5),
	}
}

function quote(path: string) {
	return "'" + path.replaceAll("'", "'\\''") + "'"
}
export function checkSizeAdvice(tree: PackageCheckFiles) {
	const raw = tree.files['package.json']
	if (!raw) return ''
	let pkg
	try {
		pkg = JSON.parse(raw)
	} catch {
		return ' Check the package.json syntax.'
	}
	const assets = readPackageAppAssetsDirectoryValue(pkg?.kody?.app?.assets)
	const dir = assets && normalizePackageAppAssetsPath(assets)
	return dir &&
		Object.keys({ ...tree.files, ...tree.binaryFiles }).some((path) =>
			path.startsWith(dir + '/'),
		)
		? '\n' + migrationCommands(dir)
		: ''
}
function migrationCommands(directory: string) {
	return [
		`printf '%s\\n' ${quote('/' + directory + '/')} >> .gitignore`,
		`git rm -r --cached -- ${quote(directory)}`,
		'git add .gitignore package.json',
		"git commit -m 'Keep generated assets outside Git'",
		'git push',
		'kody package publish',
	].join('\n')
}

type Asset = { path: string; bytes: number; sha256: string }
type AssetDiscoveryMode = 'publish' | 'dry-run' | 'check'
async function checkedPath(path: string, directory: boolean) {
	const stat = await lstat(path)
	if (
		(directory ? !stat.isDirectory() : !stat.isFile()) ||
		(await realpath(path)) !== path
	)
		throw new Error('Asset paths cannot use symlinks: ' + path)
	return stat
}
async function openAsset(path: string, bytes: number) {
	const stat = await checkedPath(path, false)
	const handle = await open(
		path,
		constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
	)
	try {
		const current = await handle.stat()
		if (
			current.nlink !== 1 ||
			current.dev !== stat.dev ||
			current.ino !== stat.ino ||
			current.size !== bytes ||
			!current.isFile()
		)
			throw new Error('Asset changed during publish: ' + path)
		return handle
	} catch (error) {
		await handle.close()
		throw error
	}
}

/** Use the working tree, including a new or edited manifest, for dev check. */
export async function discoverCheckAssets(
	cwd: string,
	snapshotPaths: ReadonlySet<string>,
) {
	return (await discoverAssetDirectory(cwd, 'check', snapshotPaths))?.manifest
}

async function assetDirectoryOnDisk(cwd: string, directory: string) {
	if (!isExternalAssetDirectory(directory))
		throw new Error('Use a dedicated package asset directory.')
	const root = join(await realpath(cwd), directory)
	if (!existsSync(root)) return null
	if ((await realpath(root)) !== root)
		throw new Error('Asset directories cannot use symlinks.')
	return root
}

/** The dev server serves from disk even when .kodyignore omits the entire
 * directory. Validate the files without hashing or consulting the Git index. */
export async function validateDevAssets(cwd: string, directory: string) {
	const root = await assetDirectoryOnDisk(cwd, directory)
	if (!root || !(await scanAssets(root, { mode: 'serve' })).files.length)
		throw new Error(
			`No publishable files under "${directory}". Build the declared app assets before starting kody dev.`,
		)
}

/** Sizes only. The fixed-length placeholder hashes must never be uploaded. */
export function discoverAssetSizes(cwd: string) {
	return discoverAssetDirectory(cwd, 'dry-run')
}

export async function discoverAssets(cwd: string) {
	const assets = await discoverAssetDirectory(cwd, 'publish')
	if (!assets) return null
	const git = (...args: Array<string>) =>
		exec('git', args, { cwd, env: packageGitEnv() })
	const commit = (await git('rev-parse', 'HEAD')).stdout.trim()
	if (
		(
			await git(
				'status',
				'--porcelain',
				'--untracked-files=all',
				'--',
				'package.json',
			)
		).stdout.trim()
	)
		throw new Error('Commit package.json before publishing generated assets.')
	return { ...assets, commit }
}

async function discoverAssetDirectory(
	cwd: string,
	mode: AssetDiscoveryMode,
	snapshotPaths?: ReadonlySet<string>,
) {
	const pkg = join(cwd, 'package.json')
	if (!existsSync(pkg)) return null
	const json = JSON.parse(await readFile(pkg, 'utf8'))
	// A provider builds this output from the requested commit. Never attach
	// a second, potentially stale local directory to the same publish.
	if (mode === 'publish' && Object.hasOwn(json.scripts ?? {}, assetBuildScript))
		return null
	const declaration = json.kody?.app?.assets
	const raw = readPackageAppAssetsDirectoryValue(declaration)
	if (!raw) return null
	const directory = normalizePackageAppAssetsPath(raw)
	if (!directory) throw new Error('Use a dedicated package asset directory.')
	const inSource =
		snapshotPaths &&
		[...snapshotPaths].some((path) => path.startsWith(directory + '/'))
	const missing = () => {
		if (mode === 'check')
			throw new Error(
				`No publishable files under "${directory}". Generate the declared app assets, or include the source files in the publish snapshot.`,
			)
		return null
	}
	const root = await assetDirectoryOnDisk(cwd, directory)
	if (!root) return missing()
	const git = (...args: Array<string>) =>
		exec('git', args, { cwd, env: packageGitEnv(), maxBuffer: 16 * mib })
	const inGit = await git('rev-parse', '--is-inside-work-tree').then(
		({ stdout }) => stdout.trim() === 'true',
		() => false,
	)
	if (!inGit) {
		// A plain folder has no Git-ignored output. The source walk handles it.
		if (mode === 'dry-run' || inSource) return null
		if (mode === 'check') return missing()
		throw new Error('Publish generated assets from a Git checkout.')
	}
	const list =
		mode === 'publish'
			? ['ls-tree', '-r', '-z', 'HEAD']
			: ['ls-files', '--cached', '-z']
	const tracked =
		(await git('--literal-pathspecs', ...list, '--', directory)).stdout.length >
		0
	if (tracked || inSource) {
		// An ignore rule can match children (e.g. out/*.js) without matching
		// the directory. A tracked placeholder must not hide missing output.
		const { stdout } = await git(
			'--literal-pathspecs',
			'ls-files',
			'--others',
			'--ignored',
			'--exclude-standard',
			'-z',
			'--',
			directory,
		)
		if (
			stdout
				.split('\0')
				.some((path) => isGeneratedAssetPath(path.slice(directory.length + 1)))
		)
			throw new Error(
				tracked
					? 'The asset directory has Git-ignored output and also contains tracked files. Keep the directory in source or move all generated files outside Git.\n' +
							migrationCommands(directory)
					: 'The asset directory mixes source files and Git-ignored output. Keep all assets in source or ignore the entire output directory.',
			)
		if (mode !== 'dry-run') return inSource ? null : missing()
	} else {
		const ignored = await git(
			'check-ignore',
			'--no-index',
			'--',
			directory + '/',
		).then(
			() => true,
			(error: NodeJS.ErrnoException) => {
				if (Number(error.code) === 1) return false
				throw error
			},
		)
		if (!ignored) return missing()
	}
	const { files, total } = await scanAssets(root, { mode })
	if (!files.length) return missing()
	const immutable: Array<string> = (declaration.immutable ?? []).map(
		normalizePackageAppAssetsPath,
	)
	if (immutable.some((path) => !path))
		throw new Error('Invalid immutable app asset prefix.')
	return {
		root,
		tracked,
		total,
		manifest: { directory, immutable, files },
	}
}

export async function uploadAssets(
	assets: NonNullable<Awaited<ReturnType<typeof discoverAssets>>>,
	apiUrl: string,
	created: { upload_ticket: string; upload_path: string },
	fetchFn = fetch,
) {
	const ticket = {
		ticket: created.upload_ticket,
		uploadUrl: publishBuildUploadUrl(apiUrl, created.upload_path),
	}
	return uploadAssetDirectory(assets, ticket, fetchFn)
}
type AssetDirectory = Pick<
	NonNullable<Awaited<ReturnType<typeof discoverAssets>>>,
	'manifest' | 'root'
>
async function uploadAssetDirectory(
	assets: AssetDirectory,
	ticket: { ticket: string; uploadUrl: string },
	fetchFn: typeof fetch,
	signal?: AbortSignal,
	onOutput?: BuilderLine,
) {
	const { manifest } = assets
	const call = (path: string, init: RequestInit) =>
		ticketFetch(fetchFn, ticket, '/assets/' + path, {
			...init,
			...(signal ? { signal } : {}),
		})
	const prepared = await call('prepare', {
		method: 'POST',
		body: JSON.stringify(manifest),
		headers: { 'content-type': 'application/json' },
	})
	const missing = new Set(prepared.body.missing as Array<string>)
	const total = missing.size
	const initial = { unit: 'asset' as const, done: 0, total }
	onOutput?.(
		total
			? 'Uploading ' + total + (total === 1 ? ' asset.' : ' assets.')
			: uploadedMessage(initial),
		initial,
	)
	let lastUpdate = Date.now()
	let uploaded = 0
	for (const file of manifest.files) {
		if (!missing.delete(file.sha256)) continue
		for (let attempt = 0; ; attempt++) {
			try {
				const handle = await openAsset(join(assets.root, file.path), file.bytes)
				try {
					const init: RequestInit & { duplex: 'half' } = {
						method: 'PUT',
						duplex: 'half',
						headers: { 'content-length': String(file.bytes) },
						body: file.bytes
							? (handle.readableWebStream() as ReadableStream<Uint8Array>)
							: null,
					}
					await call(file.sha256, init)
				} finally {
					await handle.close()
				}

				break
			} catch (error) {
				signal?.throwIfAborted()
				if (attempt >= 2) {
					onOutput?.('[error] Asset upload failed for ' + file.path)
					throw error
				}
				onOutput?.('[warn] Retrying asset upload for ' + file.path)
				process.stderr.write('Retrying asset upload: ' + file.path + '\n')
			}
		}
		uploaded++
		if (onOutput && (uploaded === total || Date.now() - lastUpdate >= 500)) {
			lastUpdate = Date.now()
			const progress = { ...initial, done: uploaded }
			onOutput(uploadedMessage(progress), progress)
		}
	}
	const sealed = await call('seal', { method: 'POST' })
	return { uploaded, digest: sealed.body.digest }
}

async function scanAssets(
	root: string,
	{
		mode = 'publish',
		strict,
		signal,
	}: {
		mode?: AssetDiscoveryMode | 'serve'
		strict?: boolean
		signal?: AbortSignal
	},
) {
	const files: Array<Asset> = []
	let total = 0
	async function walk(folder: string) {
		await checkedPath(resolve(root, folder), true)
		for (const entry of await readdir(join(root, folder), {
			withFileTypes: true,
		})) {
			signal?.throwIfAborted()
			const path = folder + entry.name
			if (strict && !isGeneratedAssetPath(path))
				throw new Error(
					'Generated files must be public files inside kody.app.assets.',
				)
			if (entry.name.startsWith('.') && entry.name !== '.well-known') continue
			if (entry.isDirectory()) {
				await walk(path + '/')
				continue
			}
			if (!entry.isFile())
				throw new Error(
					'Use regular build files in the asset directory: ' + path,
				)
			const full = join(root, path)
			const stat = await checkedPath(full, false)
			if ((strict || mode === 'serve') && stat.nlink !== 1)
				throw new Error('Use regular build files without links.')
			const bytes = stat.size
			total += bytes
			if (mode !== 'dry-run') {
				if (
					!isGeneratedAssetPath(path) ||
					path.length > 512 ||
					path === packageAppVersionAssetName ||
					packageAppClientModuleNamePattern.test(path)
				)
					throw new Error('Reserved or unsafe asset path: ' + path)
				if (bytes > maxGeneratedAssetFileBytes)
					throw new Error(
						path +
							' is ' +
							bytes +
							' bytes. Compress or split it below 95 MiB.',
					)
				if (
					total > maxGeneratedAssetBytes ||
					files.length >= maxGeneratedAssets
				)
					throw new Error('Reduce assets to 512 MiB and 2,000 files.')
			}
			let sha256 = '0'.repeat(64)
			if (mode === 'publish' || mode === 'check') {
				const hash = createHash('sha256')
				const handle = await openAsset(full, bytes)
				try {
					for await (const chunk of handle.createReadStream({
						autoClose: false,
						...(signal ? { signal } : {}),
					}))
						hash.update(chunk)
				} finally {
					await handle.close()
				}
				sha256 = hash.digest('hex')
			}
			files.push({ path, bytes, sha256 })
		}
	}
	await walk('')
	return { files, total }
}

export async function uploadGeneratedAssets(
	cwd: string,
	directory: string,
	manifestText: string,
	ticket: { ticket: string; uploadUrl: string },
	fetchFn: typeof fetch,
	signal?: AbortSignal,
	onOutput?: BuilderLine,
) {
	onOutput?.('Checking generated assets.')
	const root = join(await realpath(cwd), directory)
	const { files } = await scanAssets(root, {
		strict: true,
		...(signal ? { signal } : {}),
	})
	if (!files.length) throw new Error('Expected generated assets.')
	const immutable = (
		JSON.parse(manifestText).kody.app.assets.immutable ?? []
	).map(normalizePackageAppAssetsPath)
	return uploadAssetDirectory(
		{ root, manifest: { directory, immutable, files } },
		ticket,
		fetchFn,
		signal,
		onOutput,
	)
}
