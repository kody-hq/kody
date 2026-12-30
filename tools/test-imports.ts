import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'
import ts from 'typescript'

// The same local aliases used by the Vitest projects. Ignore external packages.
const aliases: Record<string, string> = {
	'#worker': 'packages/worker/src',
	'#app': 'packages/worker/src/app',
	'#mcp': 'packages/worker/src/mcp',
	'#client': 'packages/worker/client',
	'#start': 'packages/worker/start',
	'#universal': 'packages/worker/universal',
	'@kody-internal/shared': 'packages/shared/src',
}
const extension = /\.[cm]?[jt]sx?$/

function moduleName(path: string) {
	return path
		.split('?')[0]!
		.replace(extension, '')
		.replace(/\/index$/, '')
}

function localImport(file: string, name: string) {
	if (name.startsWith('.')) return posix.join(posix.dirname(file), name)
	if (name.startsWith('/')) return name.slice(1)
	if (!name.startsWith('#') && !name.startsWith('@kody-internal/')) return
	const alias = name.split('/', name.startsWith('#') ? 1 : 2).join('/')
	const root = aliases[alias]
	if (root) return root + name.slice(alias.length)
}

type Replacement = { find: string | RegExp; replacement: string }

// Use each active Vitest project's resolved aliases. Only files under the
// checkout can be part of a push. Pools often share the same aliases.
export function localReplacements(
	root: string,
	aliases: ReadonlyArray<Replacement>,
) {
	const prefix = root.replaceAll('\\', '/') + '/'
	const local = new Map<string, Replacement>()
	for (const { find, replacement } of aliases) {
		const path = replacement.replaceAll('\\', '/')
		if (path.startsWith(prefix))
			local.set(JSON.stringify([String(find), path]), {
				find,
				replacement: path.slice(prefix.length),
			})
	}
	return [...local.values()]
}

// Scan import declarations once, including literal imports and re-exports.
// Keep edges to removed modules. A test can still refer to the old path.
export function importGraph(
	files: Iterable<[string, string]>,
	replacements: ReadonlyArray<Replacement> = [],
) {
	const consumers = new Map<string, Set<string>>()
	function record(path: string, file: string) {
		const key = moduleName(path)
		const importers = consumers.get(key) ?? new Set<string>()
		importers.add(file)
		consumers.set(key, importers)
	}
	for (const [file, source] of files) {
		for (const { fileName } of ts.preProcessFile(source, true, true)
			.importedFiles) {
			const path = localImport(file, fileName)
			if (path) record(path, file)
			// A Node stub can replace a module that Workers still import.
			// Keep both edges, including stubs for external package names.
			for (const { find, replacement } of replacements) {
				if (typeof find === 'string') {
					if (fileName === find || fileName.startsWith(find + '/'))
						record(replacement + fileName.slice(find.length), file)
				} else {
					const match = find.exec(fileName)
					if (match)
						record(fileName.slice(match.index).replace(find, replacement), file)
				}
			}
		}
	}
	return (changed: ReadonlyArray<string>) => {
		// Breadth-first order gives the shortest path from any changed input.
		const affected = new Map(changed.map((file) => [file, 0]))
		for (const [file, distance] of affected)
			for (const importer of consumers.get(moduleName(file)) ?? [])
				if (!affected.has(importer)) affected.set(importer, distance + 1)
		return affected
	}
}

export function affectedFiles(
	changed: ReadonlyArray<string>,
	files: Iterable<[string, string]>,
	replacements: ReadonlyArray<Replacement> = [],
) {
	return importGraph(files, replacements)(changed)
}

export function* trackedSources(): Generator<[string, string]> {
	const files = execFileSync('git', ['ls-files', '-z'], {
		encoding: 'utf8',
		maxBuffer: 16 * 1024 * 1024,
	})
	for (const path of files.split('\0')) {
		if (
			!extension.test(path) ||
			!lstatSync(path, { throwIfNoEntry: false })?.isFile()
		)
			continue
		yield [path, readFileSync(path, 'utf8')]
	}
}
