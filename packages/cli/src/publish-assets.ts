import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, createReadStream, openAsBlob } from 'node:fs'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
	normalizePackageAppAssetsPath,
	readPackageAppAssetsDirectoryValue,
} from '@kody-internal/shared/package-app-assets-declaration.ts'
import {
	collectPackageCheckFiles,
	type PackageCheckFiles,
} from './package-check-files.js'
import { publishBuildUploadUrl, ticketFetch } from './local-publish-build.js'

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
		encoded_bytes: Buffer.byteLength(
			JSON.stringify({
				files: tree.files,
				binary_contents: tree.binaryContents,
			}),
		),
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
export function migrationCommands(directory: string) {
	return [
		`printf '%s\\n' ${quote('/' + directory + '/')} >> .gitignore`,
		`git rm -r --cached -- ${quote(directory)}`,
		'git add .gitignore',
		"git commit -m 'Keep generated assets outside Git'",
		'git push',
		'kody package publish',
	].join('\n')
}

type Asset = { path: string; bytes: number; sha256: string }
export async function discoverAssets(cwd: string) {
	const pkg = join(cwd, 'package.json')
	if (!existsSync(pkg)) return null
	const json = JSON.parse(await readFile(pkg, 'utf8'))
	const declaration = json.kody?.app?.assets
	const raw = readPackageAppAssetsDirectoryValue(declaration)
	if (!raw) return null
	const directory = normalizePackageAppAssetsPath(raw)
	if (
		!directory ||
		directory
			.split('/')
			.some((segment) => segment === 'node_modules' || segment === '.git') ||
		/[\r\n]/.test(directory)
	)
		throw new Error('Use a dedicated package asset directory.')
	const root = join(cwd, directory)
	if (!existsSync(root)) return null
	if ((await realpath(root)) !== resolve(await realpath(cwd), directory))
		throw new Error('Asset directories cannot use symlinks.')
	const git = (...args: Array<string>) =>
		exec('git', args, { cwd, maxBuffer: 16 * mib })
	if (!(await git('rev-parse', '--is-inside-work-tree').catch(() => null)))
		return null
	const tracked = (await git('ls-tree', '-r', '-z', 'HEAD', '--', directory))
		.stdout
	const ignored = await git('check-ignore', '--', directory + '/').then(
		() => true,
		(error: NodeJS.ErrnoException) => {
			if (Number(error.code) === 1) return false
			throw error
		},
	)
	if (!ignored && !tracked) return null
	const files: Array<Asset> = []
	let total = 0
	async function walk(folder: string) {
		for (const entry of await readdir(join(root, folder), {
			withFileTypes: true,
		})) {
			const path = folder + entry.name
			if (entry.name.startsWith('.') && entry.name !== '.well-known') continue
			if (entry.isDirectory()) {
				await walk(path + '/')
				continue
			}
			if (!entry.isFile())
				throw new Error('Use regular files in the asset directory: ' + path)
			const full = join(root, path)
			const bytes = (await lstat(full)).size
			total += bytes
			const hash = createHash('sha256')
			if (!tracked && entry.name.includes('\\'))
				throw new Error('Invalid asset path: ' + path)
			if (!tracked) {
				if (bytes > 95 * mib)
					throw new Error(
						path +
							' is ' +
							bytes +
							' bytes. Compress or split it below 95 MiB.',
					)
				if (total > 512 * mib || files.length >= 2000)
					throw new Error('Reduce assets to 512 MiB and 2,000 files.')
				for await (const chunk of createReadStream(full)) hash.update(chunk)
			}
			files.push({ path, bytes, sha256: hash.digest('hex') })
		}
	}
	await walk('')
	if (tracked) {
		if (total > 5 * mib || files.some((f) => f.bytes > mib) || ignored)
			throw new Error(
				'Tracked source includes ' +
					total +
					' asset bytes. Local builds cannot avoid cloning them.\n' +
					JSON.stringify(sourceSizes(await collectPackageCheckFiles(cwd))) +
					'\n' +
					migrationCommands(directory),
			)
		return null
	}
	if (!files.length)
		throw new Error('Generate files in ' + directory + ' before publishing.')
	const immutable: Array<string> = (declaration.immutable ?? []).map(
		normalizePackageAppAssetsPath,
	)
	const commit = (await git('rev-parse', 'HEAD')).stdout.trim()
	if (
		(await git('show', 'HEAD:./package.json')).stdout !==
		(await readFile(pkg, 'utf8'))
	)
		throw new Error('Commit package.json before publishing generated assets.')
	return {
		root,
		total,
		commit,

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
	const call = (path: string, init: RequestInit) =>
		ticketFetch(fetchFn, ticket, '/assets/' + path, init)
	const prepared = await call('prepare', {
		method: 'POST',
		body: JSON.stringify(assets.manifest),
		headers: { 'content-type': 'application/json' },
	})
	const missing = new Set(prepared.body.missing as Array<string>)
	let uploaded = 0
	for (const file of assets.manifest.files) {
		if (!missing.delete(file.sha256)) continue
		for (let attempt = 0; ; attempt++) {
			try {
				await call(file.sha256, {
					method: 'PUT',
					body: await openAsBlob(join(assets.root, file.path)),
				})
				break
			} catch (error) {
				if (attempt >= 2) throw error
				process.stderr.write('Retrying asset upload: ' + file.path + '\n')
			}
		}
		uploaded++
	}
	const sealed = await call('seal', { method: 'POST' })
	return { uploaded, digest: sealed.body.digest }
}
