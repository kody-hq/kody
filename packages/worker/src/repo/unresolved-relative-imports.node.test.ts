import { expect, test } from 'vitest'
import { formatUnresolvedRelativeImportsMessage } from '#worker/repo/unresolved-relative-imports.ts'

test('formatUnresolvedRelativeImportsMessage says to move imports that leave the package folder', () => {
	expect(
		formatUnresolvedRelativeImportsMessage([
			{ importer: 'src/index.ts', specifier: '../../shared/greet.ts' },
			{ importer: 'src/index.ts', specifier: '../lib/colors.ts' },
		]),
	).toBe(
		'Package bundle target(s) import relative module(s) outside the package folder: "../../shared/greet.ts" in "src/index.ts". A package only bundles files inside its own folder (the one with its package.json), so move or copy the file(s) into the package, import them from there, then publish again. Package bundle target(s) import relative module(s) missing from the publish snapshot: "../lib/colors.ts" in "src/index.ts". Add the file(s), fix the import path(s), or check .kodyignore, then publish again.',
	)
})
