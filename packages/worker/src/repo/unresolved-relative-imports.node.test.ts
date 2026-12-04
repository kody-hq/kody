import { expect, test } from 'vitest'

import { formatUnresolvedRelativeImportsMessage } from './unresolved-relative-imports.ts'

test('an import that leaves the package folder explains publish only includes the package', () => {
	const message = formatUnresolvedRelativeImportsMessage([
		{ importer: 'hello.ts', specifier: '../shared/greet.ts' },
	])
	expect(message).toContain('"../shared/greet.ts" in "hello.ts"')
	expect(message).toContain('publishes only the files inside its own folder')
})

test('a missing file inside the package keeps the plain message', () => {
	const message = formatUnresolvedRelativeImportsMessage([
		{ importer: 'src/app.ts', specifier: '../lib/missing.ts' },
	])
	expect(message).toContain('"../lib/missing.ts" in "src/app.ts"')
	expect(message).not.toContain(
		'publishes only the files inside its own folder',
	)
})
