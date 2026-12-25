// Fingerprints what a desktop release ships at a commit: the desktop shell, the
// bundled CLI, every workspace module they import (walked from source, so a new
// shared import counts without editing a list), and the lockfile packages
// desktop and the CLI install or bundle. Release CI skips a release when this
// matches the last published source. When only bundled workspace modules
// differ, it builds the CLI at both commits and skips when the bundles match,
// since a doc edit or code tree-shaken out of the bundles ships nothing.
// Anything it cannot resolve throws, and release CI then releases anyway.
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { builtinModules } = require('node:module')
const { posix: path } = require('node:path')

const desktopDir = 'packages/desktop'
const cliDir = 'packages/cli'
const shippedPackages = [desktopDir, cliDir]
const codeExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']
const resolveExtensions = [...codeExtensions, '.json']
const builtins = new Set(builtinModules)
// Desktop devDependencies whose bytes end up in the installers: the Electron
// runtime and the packager. Other devDependencies count only when shipped code
// imports them (the CLI bundles those).
const packagingDependencies = ['electron', 'electron-builder']

function isShipFile(file) {
	if (file === 'packages/shared/package.json') return true
	if (file.startsWith(`${desktopDir}/`)) {
		const rel = file.slice(desktopDir.length + 1)
		if (rel.endsWith('.md') || rel.startsWith('test/')) return false
		// Release pipeline tooling runs in CI and is never packaged.
		return !/^scripts\/release-[\w-]+\.cjs$/.test(rel)
	}
	if (file.startsWith(`${cliDir}/`)) {
		const rel = file.slice(cliDir.length + 1)
		// Skills are markdown the CLI package ships, so they count.
		if (rel.startsWith('skills/')) return true
		if (rel.endsWith('.md') || rel.startsWith('test/')) return false
		if (/\.test\.[cm]?[jt]sx?$/.test(rel)) return false
		return !rel.startsWith('scripts/bench')
	}
	return false
}

function isCliBuildInput(file) {
	return /^packages\/cli\/(?:src\/|scripts\/|tsconfig[^/]*\.json$)/.test(file)
}

function git(args, input) {
	const result = spawnSync('git', args, {
		input,
		maxBuffer: 1024 * 1024 * 1024,
	})
	if (result.status !== 0)
		throw new Error(
			`git ${args.join(' ')} failed: ${String(result.stderr).trim()}`,
		)
	return result.stdout
}

function readTree(sha) {
	if (!/^[0-9a-f]{7,40}$/i.test(sha) && sha !== 'HEAD')
		throw new Error(`Not a commit sha: ${sha}`)
	const tree = new Map()
	const out = git(['ls-tree', '-r', '-z', '--full-tree', `${sha}^{commit}`])
	for (const record of out.toString('utf8').split('\0')) {
		if (!record) continue
		const tab = record.indexOf('\t')
		const [mode, type, oid] = record.slice(0, tab).split(' ')
		if (type === 'blob') tree.set(record.slice(tab + 1), { mode, oid })
	}
	return tree
}

function readBlobs(oids) {
	const unique = [...new Set(oids)]
	const blobs = new Map()
	if (unique.length === 0) return blobs
	const out = git(['cat-file', '--batch'], `${unique.join('\n')}\n`)
	let offset = 0
	for (const oid of unique) {
		const newline = out.indexOf(10, offset)
		const header = out.toString('utf8', offset, newline).split(' ')
		if (header[1] !== 'blob') throw new Error(`Could not read blob ${oid}`)
		const size = Number(header[2])
		blobs.set(oid, out.subarray(newline + 1, newline + 1 + size))
		offset = newline + 1 + size + 1
	}
	return blobs
}

// Static and side-effect imports (statements start a line, which keeps
// example imports inside strings out), literal dynamic import(), and
// require(). Type-only imports are erased by the build.
const importPatterns = [
	/^[ \t]*(?:import|export)\s+(type\s+)?[^;'"`]*?\bfrom\s*(['"])([^'"\n]+)\2/gm,
	/^[ \t]*import\s*()(['"])([^'"\n]+)\2/gm,
	/\bimport\s*\(\s*()(['"`])([^'"`$\n]+)\2\s*[,)]/g,
	/\brequire(?:\.resolve)?\s*\(\s*()(['"`])([^'"`$\n]+)\2\s*\)/g,
]
const assetUrlPattern =
	/\bnew\s+URL\s*\(\s*(['"`])([^'"`$\n]+)\1\s*,\s*import\.meta\.url/g

// Drops comments that start a line (JSDoc, `//` lines), where docs quote
// example imports. Trailing comments stay: a misread there only over-includes.
function stripLeadingComments(source) {
	return source
		.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '')
		.replace(/^[ \t]*\/\/.*$/gm, '')
}

function importSpecifiers(text) {
	const source = stripLeadingComments(text)
	const specifiers = new Set()
	for (const pattern of importPatterns)
		for (const match of source.matchAll(pattern))
			if (!match[1]) specifiers.add(match[3])
	return [...specifiers]
}

const publishBuilderScript = `${cliDir}/scripts/build-publish-builder.mjs`

// The CLI build also bundles the worker's publish builder
// (build-publish-builder.mjs). Its entry points are path.join() calls and its
// `.kody-generated/*.mjs` imports go through an esbuild plugin map, neither of
// which is an import statement, so read them from that script.
function publishBuilderInputs(source) {
	const fail = (what) => {
		throw new Error(`Could not read ${what} from ${publishBuilderScript}`)
	}
	const dirMatch =
		/const\s+workerDir\s*=\s*fileURLToPath\(\s*new\s+URL\(\s*'([^']+)'\s*,\s*import\.meta\.url/.exec(
			source,
		)
	if (!dirMatch) fail('workerDir')
	const dir = path.normalize(
		path.join(path.dirname(publishBuilderScript), dirMatch[1]),
	)
	const entryPoints = /entryPoints\s*:\s*\{([\s\S]*?)\}\s*,/.exec(source)?.[1]
	if (entryPoints == null) fail('entryPoints')
	const entries = [
		...entryPoints.matchAll(
			/path\.join\(\s*workerDir\s*,\s*'([^']+)'\s*,?\s*\)/g,
		),
	].map((match) => path.normalize(path.join(dir, match[1])))
	if (entries.length === 0) fail('entry points')
	// Packages it reads files from by computed require.resolve() (the
	// TypeScript lib files it embeds).
	const packages = [
		...source.matchAll(/const\s+\w+Package\s*=\s*'([^']+)'/g),
	].map((match) => match[1])
	if (source.includes('require.resolve(') && packages.length === 0)
		fail('packages it resolves')
	const generatedBody = /const\s+workerGeneratedModules\s*=\s*\{([^}]*)\}/.exec(
		source,
	)?.[1]
	const neverLoadBody =
		/const\s+workerGeneratedModulesBuildsNeverLoad\s*=\s*new\s+Set\(\[([^\]]*)\]/.exec(
			source,
		)?.[1]
	if (generatedBody == null || neverLoadBody == null)
		fail('worker generated modules')
	const generated = new Map(
		[...generatedBody.matchAll(/'([^']+)'\s*:\s*'([^']+)'/g)].map((match) => [
			match[1],
			match[2],
		]),
	)
	const neverLoad = new Set(
		[...neverLoadBody.matchAll(/'([^']+)'/g)].map((match) => match[1]),
	)
	return { dir, entries, generated, neverLoad, packages }
}

function packageName(specifier) {
	const parts = specifier.split('/')
	return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

function nearestPackageDir(tree, file) {
	let dir = path.dirname(file)
	while (dir !== '.') {
		if (tree.has(`${dir}/package.json`)) return dir
		dir = path.dirname(dir)
	}
	return ''
}

function resolveFile(tree, target) {
	const candidates = [target]
	const ext = path.extname(target)
	if (['.js', '.mjs', '.cjs', '.jsx'].includes(ext)) {
		const stem = target.slice(0, -ext.length)
		candidates.push(
			...{
				'.js': ['.ts', '.tsx'],
				'.jsx': ['.tsx'],
				'.mjs': ['.mts'],
				'.cjs': ['.cts'],
			}[ext].map((swap) => stem + swap),
		)
	}
	candidates.push(
		...resolveExtensions.map((extension) => target + extension),
		...resolveExtensions.map((extension) => `${target}/index${extension}`),
	)
	return candidates.find((candidate) => tree.has(candidate))
}

// Reads the YAML pnpm writes to pnpm-lock.yaml: block maps indented by two
// spaces, plain or single-quoted keys and scalars, `? key` for very long keys,
// `- item` sequences, and one-line flow maps or sequences. Release CI
// fingerprints before node_modules exists, so this cannot use a YAML package.
// The dependency lockfile is the last document (an env document may come
// first).
function parsePnpmLock(text) {
	const documents = text
		.replaceAll('\r\n', '\n')
		.split(/^---[ \t]*$/m)
		.filter((document) => document.trim())
	const root = {}
	const stack = [{ indent: -1, value: root }]
	let pendingKey = null
	for (const raw of (documents.at(-1) ?? '').split('\n')) {
		const line = raw.trim()
		if (!line || line.startsWith('#')) continue
		const indent = raw.length - raw.trimStart().length
		while (stack.at(-1).indent >= indent) stack.pop()
		const top = stack.at(-1)
		if (line.startsWith('- ')) {
			if (!Array.isArray(top.value)) {
				top.value = []
				top.holder[top.key] = top.value
			}
			top.value.push(readLockScalar(line.slice(2)))
			continue
		}
		const parent = top.value
		let key
		let rest
		if (line.startsWith('? ')) {
			pendingKey = readLockScalar(line.slice(2))
			continue
		}
		if (pendingKey !== null && line.startsWith(':')) {
			key = pendingKey
			rest = line.slice(1).trim()
			pendingKey = null
		} else if (line.startsWith("'")) {
			let end = 1
			while (end < line.length) {
				if (line[end] === "'" && line[end + 1] === "'") end += 2
				else if (line[end] === "'") break
				else end++
			}
			key = line.slice(1, end).replaceAll("''", "'")
			rest = line.slice(end + 2).trim()
		} else {
			const colon = line.indexOf(': ')
			key = colon === -1 ? line.replace(/:$/, '') : line.slice(0, colon)
			rest = colon === -1 ? '' : line.slice(colon + 2).trim()
		}
		if (rest === '') {
			const child = {}
			parent[key] = child
			stack.push({ indent, value: child, holder: parent, key })
		} else parent[key] = readLockScalar(rest)
	}
	return root
}

function readLockScalar(text) {
	if (text.startsWith("'") && text.endsWith("'"))
		return text.slice(1, -1).replaceAll("''", "'")
	if (text.startsWith('{') && text.endsWith('}')) {
		const map = {}
		for (const pair of splitFlow(text.slice(1, -1))) {
			const colon = pair.indexOf(': ')
			if (colon !== -1)
				map[readLockScalar(pair.slice(0, colon))] = readLockScalar(
					pair.slice(colon + 2),
				)
		}
		return map
	}
	if (text.startsWith('[') && text.endsWith(']'))
		return splitFlow(text.slice(1, -1)).map(readLockScalar)
	if (text === 'true' || text === 'false') return text === 'true'
	return text
}

function splitFlow(text) {
	const parts = []
	let quoted = false
	let current = ''
	for (const char of text) {
		if (char === "'") quoted = !quoted
		if (char === ',' && !quoted) {
			parts.push(current.trim())
			current = ''
		} else current += char
	}
	if (current.trim()) parts.push(current.trim())
	return parts
}

const importerPrefix = 'importer:'

// The snapshot key for a dependency pnpm resolved to `version`. An aliased
// dependency (`npm:typescript@6.0.2`) records the real `name@version`.
function snapshotKey(name, version) {
	return /^(?:@[^/]+\/)?[^@/(]+@/.test(version) ? version : `${name}@${version}`
}

function importerDependency(lock, dir, name) {
	const importer = lock.importers?.[dir || '.']
	for (const field of [
		'dependencies',
		'devDependencies',
		'optionalDependencies',
	]) {
		const dependency = importer?.[field]?.[name]
		if (dependency) return dependency.version
	}
	return undefined
}

function linkTarget(dir, version) {
	const target = path.normalize(path.join(dir || '.', version.slice(5)))
	return `${importerPrefix}${target === '.' ? '' : target}`
}

// Node's lookup from a workspace directory: its own pnpm importer, then each
// parent directory's, up to the root. Workspace links resolve to
// `importer:<dir>`; registry packages to their snapshot key.
function lockResolve(lock, from, name) {
	let dir = from
	for (;;) {
		const version = importerDependency(lock, dir, name)
		if (version !== undefined)
			return version.startsWith('link:')
				? linkTarget(dir, version)
				: snapshotKey(name, version)
		if (!dir) return null
		dir = path.dirname(dir)
		if (dir === '.') dir = ''
	}
}

function exportTarget(value) {
	if (typeof value === 'string') return value
	if (Array.isArray(value)) return value.map(exportTarget).find(Boolean)
	if (value && typeof value === 'object')
		for (const condition of ['import', 'node', 'require', 'default'])
			if (condition in value) {
				const target = exportTarget(value[condition])
				if (target) return target
			}
	return null
}

function resolveWorkspaceExport(manifest, subpath) {
	const { exports } = manifest
	if (exports == null)
		return subpath === '.' ? manifest.main || 'index.js' : subpath
	const map =
		typeof exports === 'string' ||
		Array.isArray(exports) ||
		!Object.keys(exports).some((key) => key.startsWith('.'))
			? { '.': exports }
			: exports
	return resolvePatternMap(map, subpath)
}

function resolvePatternMap(map, subpath) {
	if (subpath in map) return exportTarget(map[subpath])
	for (const [key, value] of Object.entries(map)) {
		const star = key.indexOf('*')
		if (star === -1) continue
		const prefix = key.slice(0, star)
		const suffix = key.slice(star + 1)
		if (
			subpath.startsWith(prefix) &&
			subpath.endsWith(suffix) &&
			subpath.length >= prefix.length + suffix.length
		) {
			const target = exportTarget(value)
			const match = subpath.slice(prefix.length, subpath.length - suffix.length)
			return target?.replaceAll('*', match)
		}
	}
	return null
}

function lockfileEntries(lock, roots) {
	const entries = new Set()
	const seen = new Set()
	const queue = [...roots]
	while (queue.length) {
		const key = queue.shift()
		if (seen.has(key)) continue
		seen.add(key)
		if (key.startsWith(importerPrefix)) {
			const dir = key.slice(importerPrefix.length)
			if (!shippedPackages.includes(dir))
				throw new Error(
					`A shipped package links workspace ${dir}, which the hash does not walk`,
				)
			const importer = lock.importers?.[dir || '.']
			if (!importer) throw new Error(`pnpm-lock.yaml has no importer ${dir}`)
			const required = { ...importer.dependencies }
			if (dir === desktopDir)
				for (const name of packagingDependencies) {
					if (
						!importer.devDependencies?.[name] &&
						!importer.dependencies?.[name]
					)
						throw new Error(`${desktopDir} no longer depends on ${name}`)
					required[name] = true
				}
			for (const name of Object.keys(required)) {
				const resolved = lockResolve(lock, dir, name)
				if (!resolved)
					throw new Error(`Could not resolve ${name} from ${dir || 'root'}`)
				queue.push(resolved)
			}
			for (const name of Object.keys(importer.optionalDependencies ?? {})) {
				const resolved = lockResolve(lock, dir, name)
				if (resolved) queue.push(resolved)
			}
			continue
		}
		const snapshot = lock.snapshots?.[key]
		if (!snapshot) throw new Error(`pnpm-lock.yaml has no entry ${key}`)
		const id = key.replace(/\(.*$/, '')
		const at = id.indexOf('@', 1)
		const name = id.slice(0, at)
		const resolution = lock.packages?.[id]?.resolution ?? {}
		// Type packages never reach the packaged JavaScript.
		if (!name.startsWith('@types/'))
			entries.add(
				`pnpm\t${key}\t${id}\t${resolution.integrity || resolution.tarball || ''}`,
			)
		for (const field of ['dependencies', 'optionalDependencies'])
			for (const [dependency, version] of Object.entries(
				snapshot[field] ?? {},
			)) {
				if (String(version).startsWith('link:'))
					throw new Error(
						`${key} links ${dependency}, which the hash does not walk`,
					)
				queue.push(snapshotKey(dependency, String(version)))
			}
	}
	return entries
}

function shipManifest(sha) {
	const tree = readTree(sha)
	const lockBlob = tree.get('pnpm-lock.yaml')
	if (!lockBlob) throw new Error(`No pnpm-lock.yaml at ${sha}`)
	const lock = parsePnpmLock(
		readBlobs([lockBlob.oid]).get(lockBlob.oid).toString('utf8'),
	)
	for (const dir of shippedPackages)
		if (!lock.importers?.[dir])
			throw new Error(`pnpm-lock.yaml at ${sha} has no ${dir} importer`)

	const files = new Set([...tree.keys()].filter(isShipFile))
	const lockRoots = new Set(
		shippedPackages.map((dir) => `${importerPrefix}${dir}`),
	)
	let builder = null
	const manifests = new Map()
	const readManifest = (manifestPath) => {
		if (!manifests.has(manifestPath)) {
			const blob = tree.get(manifestPath)
			if (!blob) throw new Error(`No ${manifestPath} at ${sha}`)
			manifests.set(
				manifestPath,
				JSON.parse(readBlobs([blob.oid]).get(blob.oid)),
			)
		}
		return manifests.get(manifestPath)
	}
	const isDir = (dir) => {
		for (const file of tree.keys()) if (file.startsWith(`${dir}/`)) return true
		return false
	}

	// Returns a file to hash, or null when a lockfile root or nothing to hash.
	function resolveSpecifier(raw, fromDir, packageDir) {
		const specifier = raw.split('?')[0]
		if (!specifier || specifier.includes(':') || builtins.has(specifier))
			return null
		const generated = /(?:^|\/)\.kody-generated\/([^/]+)\.mjs$/.exec(specifier)
		if (generated) {
			if (!builder)
				throw new Error(`${raw} needs ${publishBuilderScript} to resolve`)
			if (builder.neverLoad.has(generated[1])) return null
			const target = builder.generated.get(generated[1])
			if (!target)
				throw new Error(`${publishBuilderScript} does not map ${raw}`)
			return resolveSpecifier(
				target,
				builder.dir,
				nearestPackageDir(tree, `${builder.dir}/x`),
			)
		}
		// Built worker modules the publish builder keeps external.
		if (/^\.\/generated\/.+\.mjs$/.test(specifier)) return null
		if (specifier.startsWith('/')) return null
		if (specifier.startsWith('.')) {
			const target = resolveFile(
				tree,
				path.normalize(path.join(fromDir, specifier)),
			)
			if (!target) throw new Error(`Could not resolve ${raw} from ${fromDir}`)
			return target
		}
		if (specifier.startsWith('#')) {
			const imports = readManifest(
				`${packageDir ? `${packageDir}/` : ''}package.json`,
			).imports
			const mapped = imports && resolvePatternMap(imports, specifier)
			if (!mapped)
				throw new Error(`Could not resolve ${raw} from ${packageDir}`)
			return resolveSpecifier(
				mapped.startsWith('.') ? mapped : `./${mapped}`,
				packageDir,
				packageDir,
			)
		}
		const name = packageName(specifier)
		if (builtins.has(name)) return null
		const key = lockResolve(lock, packageDir, name)
		if (!key)
			throw new Error(`Could not resolve ${raw} from ${packageDir || 'root'}`)
		if (!key.startsWith(importerPrefix)) {
			lockRoots.add(key)
			return null
		}
		const linked = key.slice(importerPrefix.length)
		if (shippedPackages.includes(linked)) return null
		const exported = resolveWorkspaceExport(
			readManifest(`${linked}/package.json`),
			`.${specifier.slice(name.length)}`,
		)
		const target =
			exported && resolveFile(tree, path.normalize(path.join(linked, exported)))
		if (!target) throw new Error(`Could not resolve ${raw} from ${packageDir}`)
		return target
	}

	const scanned = new Set()
	let pending = [...files]
	const add = (file) => {
		if (file && !files.has(file)) {
			files.add(file)
			pending.push(file)
		}
	}
	if (tree.has(publishBuilderScript)) {
		const { oid } = tree.get(publishBuilderScript)
		builder = publishBuilderInputs(readBlobs([oid]).get(oid).toString('utf8'))
		for (const entry of builder.entries) {
			if (!tree.has(entry))
				throw new Error(`${publishBuilderScript} entry ${entry} is missing`)
			add(entry)
		}
		for (const name of builder.packages) {
			const key = lockResolve(
				lock,
				nearestPackageDir(tree, builder.entries[0]),
				name,
			)
			if (!key)
				throw new Error(`Could not resolve ${name} for ${publishBuilderScript}`)
			lockRoots.add(key)
		}
	}
	while (pending.length) {
		const code = pending.filter(
			(file) =>
				!scanned.has(file) && codeExtensions.includes(path.extname(file)),
		)
		code.forEach((file) => scanned.add(file))
		const blobs = readBlobs(code.map((file) => tree.get(file).oid))
		pending = []
		for (const file of code) {
			const source = blobs.get(tree.get(file).oid).toString('utf8')
			const fromDir = path.dirname(file)
			const packageDir = nearestPackageDir(tree, file)
			for (const raw of importSpecifiers(source))
				add(resolveSpecifier(raw, fromDir, packageDir))
			for (const match of stripLeadingComments(source).matchAll(
				assetUrlPattern,
			)) {
				const target = path.normalize(path.join(fromDir, match[2]))
				// Bundled code resolves these against dist/ at run time; anything
				// inside a shipped package is hashed whole already.
				const shipped = shippedPackages.some(
					(dir) => target === dir || target.startsWith(`${dir}/`),
				)
				if (tree.has(target)) add(target)
				else if (!shipped && !(file === publishBuilderScript && isDir(target)))
					throw new Error(`Could not resolve ${match[2]} from ${file}`)
			}
		}
	}

	const lines = new Set(lockfileEntries(lock, lockRoots))
	// pnpm patches installed packages before anything is bundled; the lockfile
	// records each patch's content hash.
	const installed = new Set([...lines].map((line) => line.split('\t')[2]))
	for (const [id, patch] of Object.entries(lock.patchedDependencies ?? {}))
		if (installed.has(id))
			lines.add(
				`patch\t${id}\t${typeof patch === 'string' ? patch : patch.hash}`,
			)
	for (const file of files) {
		const { mode, oid } = tree.get(file)
		// Workspace modules outside desktop and the CLI ship only inside the
		// CLI bundles, so a change limited to them can be settled by building.
		const kind = isShipFile(file) && !isCliBuildInput(file) ? 'file' : 'bundled'
		lines.add(`${kind}\t${file}\t${mode}\t${oid}`)
	}
	const manifest = [...lines].sort()
	return {
		hash: createHash('sha256').update(manifest.join('\n')).digest('hex'),
		manifest,
		files: [...files].sort(),
	}
}

function compareShipInputs(base, head) {
	const before = shipManifest(base)
	const after = shipManifest(head)
	const old = new Set(before.manifest)
	const current = new Set(after.manifest)
	const removed = before.manifest.filter((line) => !current.has(line))
	const added = after.manifest.filter((line) => !old.has(line))
	return {
		changed: before.hash !== after.hash,
		bundledOnly:
			before.hash !== after.hash &&
			[...removed, ...added].every((line) => line.startsWith('bundled\t')),
		baseHash: before.hash,
		headHash: after.hash,
		removed,
		added,
	}
}

// Mirrors a node_modules tree into a worktree as symlinks. Workspace links
// point at the worktree's own packages, so the build bundles that commit's
// workspace sources rather than this checkout's.
function linkNodeModules(root, checkout, modules) {
	const {
		existsSync,
		lstatSync,
		mkdirSync,
		readdirSync,
		realpathSync,
		symlinkSync,
	} = require('node:fs')
	const { join, relative, sep } = require('node:path')
	const from = join(root, modules)
	const to = join(checkout, modules)
	if (!existsSync(from) || !existsSync(join(to, '..'))) return
	mkdirSync(to, { recursive: true })
	for (const name of readdirSync(from)) {
		const source = join(from, name)
		if (name.startsWith('@') && !lstatSync(source).isSymbolicLink()) {
			linkNodeModules(root, checkout, join(modules, name))
			continue
		}
		let real
		try {
			real = realpathSync(source)
		} catch {
			continue
		}
		const inRepo = relative(root, real)
		const workspace =
			!inRepo.startsWith('..') && !inRepo.split(sep).includes('node_modules')
		symlinkSync(workspace ? join(checkout, inRepo) : source, join(to, name))
	}
}

// Builds the CLI's dist/ at a commit in a throwaway worktree that shares this
// checkout's installed packages, and hashes every file except source maps.
// Both commits build with the same dependencies; the lockfile half of the
// manifest already covers dependency changes.
function builtCliFiles(sha, { root = process.cwd(), workDir } = {}) {
	const { mkdtempSync, readdirSync, readFileSync, rmSync } = require('node:fs')
	const { join, relative } = require('node:path')
	const { tmpdir } = require('node:os')
	const dir = mkdtempSync(join(workDir || tmpdir(), 'desktop-ship-'))
	const checkout = join(dir, 'src')
	git(['-C', root, 'worktree', 'add', '--detach', '--quiet', checkout, sha])
	try {
		linkNodeModules(root, checkout, 'node_modules')
		for (const name of readdirSync(join(root, 'packages')))
			linkNodeModules(root, checkout, join('packages', name, 'node_modules'))
		const cli = join(checkout, cliDir)
		const result = spawnSync(process.execPath, ['scripts/build.mjs'], {
			cwd: cli,
			encoding: 'utf8',
			maxBuffer: 64 * 1024 * 1024,
		})
		if (result.status !== 0)
			throw new Error(
				`CLI build at ${sha} failed: ${`${result.stderr}${result.stdout}`.trim().slice(-2000)}`,
			)
		const files = new Map()
		const walk = (current) => {
			for (const entry of readdirSync(current, { withFileTypes: true })) {
				const full = join(current, entry.name)
				if (entry.isDirectory()) walk(full)
				else if (!entry.name.endsWith('.map'))
					files.set(
						relative(join(cli, 'dist'), full).split('\\').join('/'),
						createHash('sha256').update(readFileSync(full)).digest('hex'),
					)
			}
		}
		walk(join(cli, 'dist'))
		if (files.size === 0) throw new Error(`CLI build at ${sha} wrote no files`)
		return files
	} finally {
		spawnSync('git', ['-C', root, 'worktree', 'remove', '--force', checkout])
		rmSync(dir, { recursive: true, force: true })
	}
}

function compareBuiltCli(base, head, options) {
	const before = builtCliFiles(base, options)
	const after = builtCliFiles(head, options)
	const differing = [...new Set([...before.keys(), ...after.keys()])]
		.filter((file) => before.get(file) !== after.get(file))
		.sort()
	return { changed: differing.length > 0, differing }
}

// Decides whether a release run ships. Every failure releases: skipping is
// only ever the result of a comparison that succeeded.
// With build: false, a change limited to bundled workspace modules returns
// reason 'bundled-only' so CI can install dependencies before planBuild().
function planShip(
	base,
	head,
	{ log = console.log, build = true, ...options } = {},
) {
	if (!base) {
		log('Releasing: the latest published release names no source commit.')
		return { release: true, reason: 'no-published-source' }
	}
	let inputs
	try {
		inputs = compareShipInputs(base, head)
	} catch (error) {
		log(`Releasing: could not fingerprint ship inputs (${error.message}).`)
		return { release: true, reason: 'inputs-unresolved' }
	}
	if (!inputs.changed) {
		log(
			`Skipping: ship inputs at ${head} match the published source ${base} (${inputs.headHash}).`,
		)
		return { release: false, reason: 'inputs-unchanged' }
	}
	const changes = [
		...inputs.removed.map((line) => `- ${line}`),
		...inputs.added.map((line) => `+ ${line}`),
	]
	log(`Ship inputs changed since ${base}:\n${changes.slice(0, 200).join('\n')}`)
	if (changes.length > 200) log(`... and ${changes.length - 200} more`)
	if (!inputs.bundledOnly) return { release: true, reason: 'inputs-changed' }
	if (!build) {
		log('Only bundled workspace modules changed; comparing CLI builds next.')
		return { release: true, reason: 'bundled-only' }
	}
	return planBuild(base, head, { log, ...options })
}

function planBuild(base, head, { log = console.log, ...options } = {}) {
	let built
	try {
		built = compareBuiltCli(base, head, options)
	} catch (error) {
		log(`Releasing: could not compare CLI builds (${error.message}).`)
		return { release: true, reason: 'build-unresolved' }
	}
	if (built.changed) {
		log(`Releasing: the CLI build differs in ${built.differing.join(', ')}.`)
		return { release: true, reason: 'build-changed' }
	}
	log(
		'Skipping: only bundled workspace modules changed and the CLI build is identical.',
	)
	return { release: false, reason: 'build-unchanged' }
}

if (require.main === module) {
	const [mode, base, head = 'HEAD'] = process.argv.slice(2)
	const plans = {
		// Release CI: fingerprint without node_modules, then build if needed.
		'--inputs': () => planShip(base, head, { build: false }),
		'--build': () => planBuild(base, head),
	}
	if (plans[mode]) {
		const plan = plans[mode]()
		require('node:fs').appendFileSync(
			process.env.GITHUB_OUTPUT,
			`release=${plan.release}\nreason=${plan.reason}\n`,
		)
	} else if (mode === '--compare' && base) {
		console.log(JSON.stringify(compareShipInputs(base, head), null, 2))
	} else {
		console.error(
			'Usage: release-inputs.cjs --inputs|--build|--compare <base-sha> [head-sha]',
		)
		process.exit(2)
	}
}

module.exports = {
	compareBuiltCli,
	compareShipInputs,
	importSpecifiers,
	isShipFile,
	lockResolve,
	parsePnpmLock,
	planBuild,
	planShip,
	resolveWorkspaceExport,
	shipManifest,
}
