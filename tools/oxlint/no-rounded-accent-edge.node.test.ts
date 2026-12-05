import { spawnSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, expect, test } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
// The rule only runs on worker start, client, and universal sources.
const fixtureDir = path.join(
	repoRoot,
	'packages/worker/start/.tmp-oxlint-accent-edge-fixtures',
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

function count(output: string) {
	return output.split('kody-custom(no-rounded-accent-edge)').length - 1
}

test('no-rounded-accent-edge flags thick single-side borders on rounded elements', async () => {
	const output = await lint([
		'declare const cardCss: { borderRadius: string }',
		'declare const insetCardCss: { borderRadius: string }',
		"const color = 'red'",
		"export const a = { borderRadius: '8px', borderLeft: `4px solid ${color}` }",
		'export const b = { ...cardCss, borderTop: `3px solid ${color}` }',
		'export const c = { ...insetCardCss, borderLeft: color ? `4px solid ${color}` : undefined }',
		"export const d = { borderRadius: 8, borderInlineStart: '2px solid green', borderTopLeftRadius: 0 }",
		"const rounded = { borderRadius: '1rem' }",
		"export const e = { ...rounded, borderRight: '3px solid transparent' }",
		"export const f = { borderRadius: '6px', borderLeftWidth: 3, borderLeftColor: color }",
		"export const g = { '& .note': { borderRadius: '4px', borderBottom: '2px dashed blue' } }",
		"export const h = { borderRadius: '8px 8px 0 0', borderTop: '3px solid red' }",
		'export function i() {',
		"	const base = { borderRadius: '6px' }",
		"	return { ...base, borderLeft: '3px solid red' }",
		'}',
	])
	expect(count(output)).toBe(9)
	expect(output).toContain('getAccentEdgeCss')
})

test('no-rounded-accent-edge allows hairlines, square elements, and same-color bevels', async () => {
	const output = await lint([
		"const color = 'red'",
		"export const a = { borderRadius: '8px', borderLeft: `1px solid ${color}` }",
		"export const b = { borderLeft: `3px solid ${color}`, paddingLeft: '1rem' }",
		"export const c = { borderRadius: 0, borderBottom: '2px solid transparent' }",
		"export const d = { borderRadius: '6px', border: '1px solid gray', borderBottomWidth: 2 }",
		"export const e = { borderRadius: '6px', borderLeft: 'none' }",
		'declare function getAccentEdgeCss(edge: object): object',
		"export const f = { borderRadius: '6px', ...getAccentEdgeCss({ side: 'left', tone: 'danger' }) }",
		"export const g = { borderRadius: '0 8px 8px 0', borderLeft: '3px solid red' }",
		"export const h = { borderRadius: `${color} ${color} 0 0`, borderBottom: '3px solid red' }",
		'export function i() {',
		'	const base = { borderRadius: 0 }',
		"	return { ...base, borderLeft: '3px solid red' }",
		'}',
		'export function j() {',
		"	const base = { borderRadius: '6px' }",
		'	return base',
		'}',
	])
	expect(count(output)).toBe(0)
})
