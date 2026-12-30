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

// Scan import declarations once, including literal imports and re-exports.
// Keep edges to removed modules. A test can still refer to the old path.
export function affectedFiles(
	changed: ReadonlyArray<string>,
	files: Iterable<[string, string]>,
) {
	const consumers = new Map<string, Set<string>>()
	for (const [file, source] of files) {
		for (const { fileName } of ts.preProcessFile(source, true, true)
			.importedFiles) {
			const path = localImport(file, fileName)
			if (!path) continue
			const key = moduleName(path)
			const importers = consumers.get(key) ?? new Set<string>()
			importers.add(file)
			consumers.set(key, importers)
		}
	}
	// Breadth-first order gives the shortest path from any changed input.
	const affected = new Map(changed.map((file) => [file, 0]))
	for (const [file, distance] of affected)
		for (const importer of consumers.get(moduleName(file)) ?? [])
			if (!affected.has(importer)) affected.set(importer, distance + 1)
	return affected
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
