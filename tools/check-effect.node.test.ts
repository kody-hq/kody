import { spawnSync } from 'node:child_process'
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

test('scoped safety scans tools and accepts Effect/void APIs without missing skipped work', () => {
	const root = mkdtempSync(join(tmpdir(), 'kody-effect-check-'))
	try {
		mkdirSync(join(root, 'tools'))
		symlinkSync(
			join(import.meta.dirname, '../node_modules'),
			join(root, 'node_modules'),
			'junction',
		)
		copyFileSync(
			join(import.meta.dirname, 'check-effect.ts'),
			join(root, 'tools/check-effect.ts'),
		)
		writeFileSync(
			join(root, 'tools/effect-scope.json'),
			JSON.stringify({ include: [], exclude: [] }),
		)
		writeFileSync(
			join(root, 'tsconfig-tools-typecheck.json'),
			JSON.stringify({
				compilerOptions: {
					module: 'NodeNext',
					strict: true,
					target: 'ES2023',
				},
			}),
		)
		writeFileSync(
			join(root, 'tools/fixture.mts'),
			`import * as Effect from 'effect/Effect'
declare const withEffectOrVoid: (value: Effect.Effect<void> | void) => void
declare const withVoidCallback: (callback: () => void) => void
withEffectOrVoid(Effect.void)
const registered = Effect.callback<void>(() => Effect.void)
withVoidCallback(() => Effect.void)
void Promise.all([Effect.void])
`,
		)
		writeFileSync(
			join(root, 'tools/excluded.mts'),
			`import * as Effect from 'effect/Effect'
Effect.void
`,
		)
		const result = spawnSync(
			process.execPath,
			[
				'tools/check-effect.ts',
				'--patterns-only',
				'--scope',
				'tools/fixture.mts',
			],
			{ cwd: root, encoding: 'utf8' },
		)

		expect(result.status).toBe(1)
		expect(result.stdout).toContain('Effect safety violations: 2')
		expect(result.stderr).toContain(
			'Effect returned from Promise/void callback',
		)
		expect(result.stderr).toContain('Effect passed to Promise combinator')
		expect(result.stderr).not.toContain('excluded.mts')
	} finally {
		rmSync(root, { force: true, recursive: true })
	}
})
