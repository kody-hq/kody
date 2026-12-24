import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { loadTautologicalAbsenceCorpus } from './tautological-absence.js'

test('parallel typechecks and cache restores cannot add generated copies to the lint corpus', () => {
	using root = mkdtempDisposableSync(join(tmpdir(), 'lint-source-'))
	for (const dir of [
		'packages/worker/src',
		'packages/worker/.generated/start-types',
		'.nx/cache/123',
	]) {
		mkdirSync(join(root.path, dir), { recursive: true })
		writeFileSync(
			join(root.path, dir, 'shared.d.ts'),
			'export type Value = string',
		)
	}
	expect([...loadTautologicalAbsenceCorpus(root.path).keys()]).toEqual([
		'packages/worker/src/shared.d.ts',
	])
})
