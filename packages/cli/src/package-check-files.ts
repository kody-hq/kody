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
import { isAbsolute, join, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import ignore from 'ignore'

const execFileAsync = promisify(execFile)

const skippedDirectories = new Set(['node_modules', '.git'])

export type PackageCheckFiles = {
	files: Record<string, string>
	/** Files that are not UTF-8 text: relative path to byte size. */
	binaryFiles: Record<string, number>
	/** The same binary files: relative path to base64 contents. */
	binaryContents: Record<string, string>
}

async function listGitFiles(root: string): Promise<Array<string> | null> {
	try {
		const { stdout } = await execFileAsync(
			'git',
			['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
			{ cwd: root, maxBuffer: 64 * 1024 * 1024 },
		)
		return stdout.split('\0').filter((path) => path.length > 0)
	} catch {
		return null
	}
}

async function gitTopLevel(root: string): Promise<string | null> {
	try {
		const { stdout } = await execFileAsync(
			'git',
			['rev-parse', '--show-toplevel'],
			{ cwd: root },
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
	const matcher = ignore().add(content)
	return (relativePath) => {
		const path = relativePath.replace(/^\/+/, '')
		if (path === '' || neverKodyIgnored.has(path)) return false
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
 * Relative paths in the publish snapshot file set (git tracked + untracked
 * non-ignored, or a full walk when not in git), minus `.kodyignore` matches,
 * which publish never reads or keeps. Same path set
 * {@link collectPackageCheckFiles} reads; does not load file contents.
 */
export async function listPackageCheckPaths(
	root: string,
): Promise<Array<string>> {
	const paths = (await listGitFiles(root)) ?? (await walkFiles(root))
	const isKodyIgnored = createKodyIgnoreMatcher(await readKodyIgnore(root))
	return paths
		.filter(
			(path) =>
				!path.split('/').some((segment) => skippedDirectories.has(segment)) &&
				!isKodyIgnored?.(path),
		)
		.sort()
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
	},
): Promise<PackageCheckFiles> {
	const paths = await listPackageCheckPaths(root)
	const realRoot = await realpath((await gitTopLevel(root)) ?? root)
	const includeBinaryContents = options?.includeBinaryContents !== false
	const decoder = options?.preserveByteOrderMark
		? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
		: utf8
	const files: Record<string, string> = {}
	const binaryFiles: Record<string, number> = {}
	const binaryContents: Record<string, string> = {}
	for (const path of paths) {
		const fullPath = join(root, path)
		let entryStat: Awaited<ReturnType<typeof lstat>>
		try {
			entryStat = await lstat(fullPath)
		} catch (error) {
			// Tracked but deleted in the working tree: git would not push it.
			if (isMissingPathError(error)) continue
			throw error
		}
		if (entryStat.isSymbolicLink()) {
			const target = await readlink(fullPath)
			let resolved: string
			try {
				resolved = await realpath(fullPath)
			} catch {
				throw new Error(
					formatTrackedSymlinkError({ path, target, reason: 'missing' }),
				)
			}
			if (!isInsideRoot(realRoot, resolved)) {
				throw new Error(
					formatTrackedSymlinkError({ path, target, reason: 'outside' }),
				)
			}
			const targetStat = await stat(resolved)
			if (!targetStat.isFile()) continue
		} else if (!entryStat.isFile()) {
			continue
		}
		let bytes: Buffer
		try {
			bytes = await readFile(fullPath)
		} catch (error) {
			if (isMissingPathError(error)) continue
			throw error
		}
		if (path.toLowerCase().endsWith('.wasm')) {
			binaryFiles[path] = bytes.byteLength
			if (includeBinaryContents) {
				binaryContents[path] = bytes.toString('base64')
			}
			continue
		}
		try {
			files[path] = decoder.decode(bytes)
		} catch {
			binaryFiles[path] = bytes.byteLength
			if (includeBinaryContents) {
				binaryContents[path] = bytes.toString('base64')
			}
		}
	}
	return { files, binaryFiles, binaryContents }
}
