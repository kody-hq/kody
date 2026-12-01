import { spawnSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
// The rules only run on worker start/client sources, so fixtures live there.
const fixtureDir = path.join(
	repoRoot,
	'packages/worker/start/.tmp-oxlint-fixtures',
)

afterAll(async () => {
	await rm(fixtureDir, { recursive: true, force: true })
})

async function lint(lines: Array<string>) {
	await mkdir(fixtureDir, { recursive: true })
	const fixturePath = path.join(
		fixtureDir,
		`fixture-${String(process.pid)}-${String(Date.now())}-${String(Math.random()).slice(2)}.tsx`,
	)
	await writeFile(fixturePath, [...lines, ''].join('\n'))
	try {
		const result = spawnSync(
			path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint'),
			[fixturePath],
			{ cwd: repoRoot, encoding: 'utf8' },
		)
		return `${result.stdout}\n${result.stderr}`
	} finally {
		await rm(fixturePath, { force: true })
	}
}

function count(output: string, rule: string) {
	return output.split(`kody-custom(${rule})`).length - 1
}

test('prefer-spacing-tokens flags raw rem and px spacing', async () => {
	const output = await lint([
		"export const a = { gap: '0.6rem' }",
		"export const b = { marginTop: '12px', paddingInline: 8 }",
		'export const c = { padding: `${"x"} 1.5rem` }',
		"export const d = { 'row-gap': '1em', marginLeft: -6 }",
	])
	expect(count(output, 'prefer-spacing-tokens')).toBe(6)
	expect(output).toContain('Use spacing tokens')
	expect(output).toContain('Stack/Inline gap')
})

test('prefer-spacing-tokens allows tokens, zero, hairlines, and other properties', async () => {
	const output = await lint([
		"const spacing = { sm: 'var(--spacing-sm)', md: 'var(--spacing-md)' }",
		'export const a = { gap: spacing.sm, padding: `${spacing.sm} ${spacing.md}` }',
		"export const b = { margin: 0, marginTop: '0', paddingTop: '1px', marginLeft: -2 }",
		"export const c = { margin: '0 auto', width: '12rem', fontSize: '1.25rem' }",
		"export const d = { padding: 'calc(100% - var(--spacing-md))' }",
		'declare function shift(options: { padding: number }): void',
		'shift({ padding: 8 })',
	])
	expect(count(output, 'prefer-spacing-tokens')).toBe(0)
})

test('prefer-shared-button flags raw buttons and honors a reasoned disable', async () => {
	const output = await lint([
		'export const A = () => <button type="button">Save</button>',
		'export const B = () => (',
		'\t// oxlint-disable-next-line kody-custom/prefer-shared-button -- row hit target',
		'\t<button type="button">Row</button>',
		')',
		'export const C = () => <Button type="button">Save</Button>',
		'function Button(props: { type: string; children: string }) {',
		'\treturn <span>{props.children}</span>',
		'}',
	])
	expect(count(output, 'prefer-shared-button')).toBe(1)
	expect(output).toContain('Render <Button>')
})
