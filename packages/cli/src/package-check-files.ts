/**
 * Collect a local package tree for `packageCheck` (the server publish checks
 * `kody dev check` runs). Uses the files git tracks or would add (not
 * ignored) when the package is in a git checkout, otherwise walks the package
 * root. Binary files are sent with their bytes (base64) so the server checks
 * the same snapshot a git-push publish clones, plus their byte sizes for
 * servers that predate binary contents.
 */

import { execFile } from 'node:child_process'
import {
	lstat,
	readdir,
	readFile,
	readlink,
	realpath,
	stat,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import ignore from 'ignore'
import { packageGitEnv } from './package-git-env.js'

const execFileAsync = promisify(execFile)

const skippedDirectories = new Set(['node_modules', '.git'])

export type PackageCheckFiles = {
	files: Record<string, string>
	/** Files that are not UTF-8 text: relative path to byte size. */
	binaryFiles: Record<string, number>
	/** The same binary files: relative path to base64 contents. */
	binaryContents: Record<string, string>
	/** Generated app output is checked by manifest and uploaded only at publish. */
	externalAssets?: {
		directory: string
		immutable: Array<string>
		files: Array<{ path: string; bytes: number; sha256: string }>
	}
}

export function packageCheckBody(tree: PackageCheckFiles) {
	return {
		files: tree.files,
		binary_contents: tree.binaryContents,
		...(tree.externalAssets && { external_assets: tree.externalAssets }),
	}
}

async function listGitFiles(
	root: string,
	{ trackedOnly = false } = {},
): Promise<Array<string> | null> {
	try {
		const { stdout } = await execFileAsync(
			'git',
			[
				'ls-files',
				'-z',
				'--cached',
				...(trackedOnly ? [] : ['--others', '--exclude-standard']),
			],
			{ cwd: root, env: packageGitEnv(), maxBuffer: 64 * 1024 * 1024 },
		)
		return stdout.split('\0').filter((path) => path.length > 0)
	} catch (error) {
		// Falling back to a filesystem walk inside a checkout could upload
		// ignored output and local secrets if Git cannot read a large index.
		if ((await gitTopLevel(root)) !== null || (await hasGitMetadata(root)))
			throw new Error(
				'Git could not list the package files. Check `git ls-files --cached --others --exclude-standard` before retrying.',
				{ cause: error },
			)
		return null
	}
}

// A moved worktree can have a broken .git file. In that case even rev-parse
// fails, and a nested package would otherwise include its ignored files.
async function hasGitMetadata(root: string) {
	let dir = await realpath(root)
	for (;;) {
		try {
			await lstat(join(dir, '.git'))
			return true
		} catch (error) {
			if (!isMissingPathError(error)) throw error
		}
		const parent = dirname(dir)
		if (parent === dir) return false
		dir = parent
	}
}

async function gitTopLevel(root: string): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync(
			'git',
			['rev-parse', '--show-toplevel'],
			{ cwd: root, env: packageGitEnv() },
		)
		return stdout.trim() || null
	} catch {
		return null
	}
}

function isMissingPathError(error: unknown) {
	const code = (error as NodeJS.ErrnoException | null)?.code
	return code === 'ENOENT' || code === 'ENOTDIR'
}

async function walkFiles(root: string, dir = root): Promise<Array<string>> {
	const entries = await readdir(dir, { withFileTypes: true })
	const files: Array<string> = []
	for (const entry of entries) {
		if (entry.isDirectory()) {
			if (skippedDirectories.has(entry.name)) continue
			files.push(...(await walkFiles(root, join(dir, entry.name))))
		} else if (entry.isFile()) {
			files.push(relative(root, join(dir, entry.name)).split(sep).join('/'))
		}
	}
	return files
}

const kodyIgnoreFileName = '.kodyignore'

const neverKodyIgnored = new Set(['package.json', kodyIgnoreFileName])

/**
 * Same semantics as the server's `createKodyIgnoreMatcher`
 * (packages/worker/src/repo/kodyignore.ts): gitignore syntax via `ignore`,
 * `package.json` and `.kodyignore` always kept, null when there is nothing
 * to ignore.
 */
export function createKodyIgnoreMatcher(
	content: string | null | undefined,
): ((relativePath: string) => boolean) | null {
	if (content == null || content.trim() === '') return null
	let matcher = ignore().add(content)
	let cachedPaths = 0
	return (relativePath) => {
		const path = relativePath.replace(/^\/+/, '')
		if (path === '' || neverKodyIgnored.has(path)) return false
		// Match the Worker's bounded cache when walking large input trees.
		if (cachedPaths === 1000) {
			matcher = ignore().add(matcher)
			cachedPaths = 0
		}
		cachedPaths++
		try {
			return matcher.ignores(path)
		} catch {
			return false
		}
	}
}

async function readKodyIgnore(root: string) {
	try {
		return await readFile(join(root, kodyIgnoreFileName), 'utf8')
	} catch {
		return null
	}
}

/**
 * Use the same file and link checks as {@link collectPackageCheckFiles}
 * without loading the file contents. Apply .kodyignore to Git's tracked
 * and non-ignored untracked paths, or to a directory walk outside Git.
 */
export async function listPackageCheckPaths(
	root: string,
): Promise<Array<string>> {
	const paths: Array<string> = []
	for await (const { path } of packageCheckEntries(root)) paths.push(path)
	return paths
}

async function* packageCheckEntries(
	root: string,
	{ includeTrackedNodeModules = false } = {},
) {
	const listed = await listGitFiles(root)
	const paths = listed ?? (await walkFiles(root))
	const isKodyIgnored = createKodyIgnoreMatcher(await readKodyIgnore(root))
	let tracked: Set<string> | undefined
	let gitRoot: string | undefined
	let eligible: Set<string> | undefined
	const checkedDirectories = new Set<string>(['.'])
	for (const path of paths.sort()) {
		const segments = path.split('/')
		if (segments.includes('.git') || isKodyIgnored?.(path)) continue
		if (segments.includes('node_modules')) {
			if (!listed || !includeTrackedNodeModules) continue
			tracked ??= new Set(await listGitFiles(root, { trackedOnly: true }))
			if (!tracked.has(path)) continue
		}
		const fullPath = join(root, path)
		let entryStat: Awaited<ReturnType<typeof lstat>>
		try {
			entryStat = await lstat(fullPath)
		} catch (error) {
			// Tracked but deleted in the working tree: git would not push it.
			if (isMissingPathError(error)) continue
			throw error
		}
		// A directory replaced by a link can leave tracked children in the
		// index. lstat on the file alone follows every parent link, including
		// a Git-ignored one. A Git tree cannot have children under a symlink.
		let directory = dirname(path)
		while (!checkedDirectories.has(directory)) {
			if ((await lstat(join(root, directory))).isSymbolicLink())
				throw new Error(
					`The tracked file "${path}" is under a directory symlink. Restore the directory or remove the file from the index.`,
				)
			checkedDirectories.add(directory)
			directory = dirname(directory)
		}
		if (entryStat.isSymbolicLink()) {
			gitRoot ??= await realpath((await gitTopLevel(root)) ?? root)
			const target = await readlink(fullPath)
			let resolved: string
			try {
				resolved = await realpath(fullPath)
			} catch {
				throw new Error(
					formatTrackedSymlinkError({ path, target, reason: 'missing' }),
				)
			}
			if (isAbsolute(target) || !isInsideRoot(gitRoot, resolved)) {
				throw new Error(
					formatTrackedSymlinkError({ path, target, reason: 'outside' }),
				)
			}
			// A retained link may read a tracked .kodyignore target. A local
			// Git-ignored secret (or a directory) can never be its published file.
			eligible ??= new Set(
				(await realpath(root)) === gitRoot
					? listed
					: await listGitFiles(gitRoot),
			)
			const file = relative(gitRoot, resolved).split(sep).join('/')
			if (!eligible.has(file) || !(await stat(resolved)).isFile())
				throw new Error(
					formatTrackedSymlinkError({ path, target, reason: 'missing' }),
				)
		} else if (!entryStat.isFile()) {
			continue
		}
		yield { path, fullPath }
	}
}

/**
 * Bundle inputs (absolute) that are outside the package or not in the publish
 * snapshot path set. Returned paths are package-root-relative with `/`.
 */
export function unpublishedBundleInputPaths(input: {
	absoluteInputs: ReadonlyArray<string>
	packageRoot: string
	snapshotPaths: ReadonlySet<string>
}): Array<string> {
	const missing: Array<string> = []
	for (const absolute of input.absoluteInputs) {
		const rel = relative(input.packageRoot, absolute)
		if (!rel || rel.startsWith(`..${sep}`) || rel === '..' || isAbsolute(rel)) {
			missing.push(rel.split(sep).join('/') || absolute)
			continue
		}
		const posix = rel.split(sep).join('/')
		if (!input.snapshotPaths.has(posix)) {
			missing.push(posix)
		}
	}
	return missing
}

/**
 * Message when a local bundle imports a file that will not be in the published
 * snapshot (gitignored, untracked-and-ignored, or `.kodyignore`d).
 */
export function formatUnpublishedBundleInputMessage(
	relativePath: string,
	options?: { hasPrebuild?: boolean },
): string {
	if (
		relativePath === '..' ||
		relativePath.startsWith('../') ||
		isAbsolute(relativePath)
	) {
		return `${relativePath} is imported from outside the package folder, and a package only bundles files inside its own folder (the one with its package.json). Move or copy it into the package and import it from there.`
	}
	const base = `${relativePath} is imported but will not be in the published snapshot (gitignored, untracked, or matched by .kodyignore). Commit it and keep it out of .kodyignore, or generate it somewhere publish can see.`
	if (options?.hasPrebuild === true) {
		return `${base} Note: kody.dev.prebuild runs only in \`kody dev\`; publish builds the git snapshot, so commit generated output.`
	}
	return base
}

const utf8 = new TextDecoder('utf-8', { fatal: true })

function isInsideRoot(realRoot: string, target: string): boolean {
	return target === realRoot || target.startsWith(`${realRoot}${sep}`)
}

function formatTrackedSymlinkError(input: {
	path: string
	target: string
	reason: 'missing' | 'outside'
}): string {
	const location =
		input.reason === 'missing' ? 'missing from the package' : 'outside the repo'
	return `Tracked symlink \`${input.path}\` points to \`${input.target}\`, which is ${location} (publish clones only files git tracks). Commit the files it points to in its place, remove the symlink from git, or list it in \`.kodyignore\` next to package.json.`
}

export async function collectPackageCheckFiles(
	root: string,
	options?: {
		/** Base64-encode binary files (default true). Pass false when only text files and binary paths are needed. */
		includeBinaryContents?: boolean
		preserveByteOrderMark?: boolean
		includeTrackedNodeModules?: boolean
	},
): Promise<PackageCheckFiles> {
	const includeBinaryContents = options?.includeBinaryContents !== false
	const decoder = options?.preserveByteOrderMark
		? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
		: utf8
	// Git paths such as __proto__ must become own data properties.
	const files = new Map<string, string>()
	const binaryFiles = new Map<string, number>()
	const binaryContents = new Map<string, string>()
	for await (const { path, fullPath } of packageCheckEntries(root, options)) {
		let bytes: Buffer
		try {
			bytes = await readFile(fullPath)
		} catch (error) {
			if (isMissingPathError(error)) continue
			throw error
		}
		if (path.toLowerCase().endsWith('.wasm')) {
			binaryFiles.set(path, bytes.byteLength)
			if (includeBinaryContents) {
				binaryContents.set(path, bytes.toString('base64'))
			}
			continue
		}
		try {
			files.set(path, decoder.decode(bytes))
		} catch {
			binaryFiles.set(path, bytes.byteLength)
			if (includeBinaryContents) {
				binaryContents.set(path, bytes.toString('base64'))
			}
		}
	}
	return {
		files: Object.fromEntries(files),
		binaryFiles: Object.fromEntries(binaryFiles),
		binaryContents: Object.fromEntries(binaryContents),
	}
}
