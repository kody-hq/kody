import { spawnSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const ruleName = 'no-hand-copied-layout-token'
const diagnostic = `kody-custom(${ruleName})`
const fixtureDir = path.join(
	repoRoot,
	'packages/worker/start',
	`.${ruleName}-${String(process.pid)}`,
)

async function lint(lines: Array<string>) {
	await mkdir(fixtureDir, { recursive: true })
	const fixturePath = path.join(fixtureDir, 'page.tsx')
	await writeFile(fixturePath, [...lines, ''].join('\n'))
	try {
		const result = spawnSync(
			path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint'),
			[fixturePath],
			{ cwd: repoRoot, encoding: 'utf8' },
		)
		return `${result.stdout}\n${result.stderr}`
	} finally {
		await rm(fixtureDir, { recursive: true, force: true })
	}
}

test('page containers reject copied layout widths and gutters', async () => {
	const output = await lint([
		"export const pageCss = { maxWidth: '72rem', padding: `0 ${'clamp(1.25rem, 4vw, 2.5rem)'}` }",
		'export const articleCss = { maxWidth: `43rem` }',
	])
	expect(output.split(diagnostic).length - 1).toBe(3)
	expect(output).toContain('layoutMaxWidths.extended')
	expect(output).toContain('pageGutter')
	expect(output).toContain('articleMeasure')
})

test('and accept imported tokens and unrelated sizes', async () => {
	const output = await lint([
		"import { layoutMaxWidths, pageGutter } from '#universal/styles/style-primitives.ts'",
		'export const pageCss = { maxWidth: layoutMaxWidths.extended, padding: pageGutter }',
		"export const cardCss = { maxWidth: '20rem' }",
	])
	expect(output).not.toContain(diagnostic)
})
