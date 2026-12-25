import { expect, test } from 'vitest'
import { findDependencyPatchErrors } from './check-dependency-patches.ts'

const pnpmPatch = 'diff --git a/dist/index.js b/dist/index.js\n'
const patchPackagePatch =
	'diff --git a/node_modules/lib/dist/index.js b/node_modules/lib/dist/index.js\n'

test('passes when every patch is listed with package-relative paths', () => {
	expect(
		findDependencyPatchErrors({
			patchFiles: ['lib+1.0.0.patch'],
			patchedDependencies: { 'lib@1.0.0': 'patches/lib+1.0.0.patch' },
			readPatch: () => pnpmPatch,
		}),
	).toEqual([])
})

test('flags a patch file pnpm would skip because it is not listed', () => {
	expect(
		findDependencyPatchErrors({
			patchFiles: ['lib+1.0.0.patch'],
			patchedDependencies: {},
			readPatch: () => pnpmPatch,
		}),
	).toEqual([expect.stringContaining('patches/lib+1.0.0.patch is not listed')])
})

test('flags patch-package paths that pnpm cannot apply', () => {
	expect(
		findDependencyPatchErrors({
			patchFiles: ['lib+1.0.0.patch'],
			patchedDependencies: { 'lib@1.0.0': 'patches/lib+1.0.0.patch' },
			readPatch: () => patchPackagePatch,
		}),
	).toEqual([expect.stringContaining('uses patch-package paths')])
})
