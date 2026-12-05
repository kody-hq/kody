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

test('candidate importer declares its saved-package dependency', () => {
	const manifest = candidatePackageFiles('probe-importer', '').find(
		({ path }) => path === 'package.json',
	)!
	expect(JSON.parse(manifest.content)).toMatchObject({
		kody: { dependencies: { '@deploy-probe/probe-dependency': '*' } },
	})
})
