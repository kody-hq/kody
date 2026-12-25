/**
 * Every `patches/*.patch` must be applied by pnpm.
 *
 * pnpm applies only the patches listed under `patchedDependencies` in
 * `pnpm-workspace.yaml`, and it applies them with paths relative to the
 * package (`a/dist/index.js`). A patch added the patch-package way, or merged
 * from a branch that predates pnpm, sits in `patches/` and is skipped without a
 * warning. This check fails on both: an unlisted patch file, and a patch whose
 * paths still start with `node_modules/`.
 *
 * Usage: node tools/check-dependency-patches.ts
 */

import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { isExecutedDirectly } from './node-runtime.ts'

export function findDependencyPatchErrors(input: {
	patchFiles: ReadonlyArray<string>
	patchedDependencies: Record<string, string> | undefined
	readPatch: (file: string) => string
}) {
	const errors: Array<string> = []
	const listed = new Set(
		Object.values(input.patchedDependencies ?? {}).map((file) =>
			path.posix.normalize(file),
		),
	)
	for (const file of input.patchFiles) {
		const relative = path.posix.join('patches', file)
		if (!listed.has(relative)) {
			errors.push(
				`${relative} is not listed under patchedDependencies in pnpm-workspace.yaml, so pnpm never applies it.`,
			)
		}
		if (
			/^(?:diff --git |--- |\+\+\+ )[ab]\/node_modules\//m.test(
				input.readPatch(relative),
			)
		) {
			errors.push(
				`${relative} uses patch-package paths (a/node_modules/...). pnpm needs paths relative to the package, such as a/dist/index.js.`,
			)
		}
	}
	return errors
}

function main() {
	const repoRoot = path.resolve(import.meta.dirname, '..')
	const workspace = parseYaml(
		readFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'utf8'),
	) as { patchedDependencies?: Record<string, string> }
	const patchFiles = readdirSync(path.join(repoRoot, 'patches'))
		.filter((file) => file.endsWith('.patch'))
		.sort()
	const errors = findDependencyPatchErrors({
		patchFiles,
		patchedDependencies: workspace.patchedDependencies,
		readPatch: (file) => readFileSync(path.join(repoRoot, file), 'utf8'),
	})
	if (errors.length) {
		for (const error of errors) console.error(error)
		process.exitCode = 1
		return
	}
	console.log(
		`dependency-patches: all ${patchFiles.length} patches are listed in pnpm-workspace.yaml.`,
	)
}

if (isExecutedDirectly(import.meta.url)) main()
