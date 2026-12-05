import { expect, test } from 'vitest'
import { validateRequiredPackageDocs } from '../../packages/worker/src/repo/required-package-docs.ts'
import { candidatePackageFiles } from './candidate-package-fixture.ts'

test('candidate fixtures satisfy the saved-package publishing docs check', () => {
	const files = candidatePackageFiles('test', 'export default () => true')
	expect(
		validateRequiredPackageDocs(
			Object.fromEntries(files.map(({ path, content }) => [path, content])),
		),
	).toMatchObject({ ok: true })
})
