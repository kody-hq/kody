import { spawnSync } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const ruleName = 'no-bare-not-found-error'
const diagnostic = `kody-custom(${ruleName})`

async function lint(lines: Array<string>) {
	// The rule is scoped to deployed Worker source, so the fixture lives there.
	const fixturePath = path.join(
		repoRoot,
		'packages/worker/src',
		`${ruleName}-fixture-${String(process.pid)}-${String(Date.now())}.ts`,
	)
	await writeFile(fixturePath, [...lines, ''].join('\n'))
	try {
		const result = spawnSync(
			path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint'),
			[fixturePath],
			{ cwd: repoRoot, encoding: 'utf8' },
		)
		return {
			output: `${result.stdout}\n${result.stderr}`,
			status: result.status,
		}
	} finally {
		await rm(fixturePath, { force: true })
	}
}

test('oxlint rejects a plain Error that says something was not found', async () => {
	const bare = await lint([
		'declare const id: string',
		'declare function getThingNotFoundMessage(id: string): string',
		"export const a = new Error('Thing not found.')",
		'export const b = new Error(`Thing "${id}" was not found for the current user.`)',
		'export const c = new Error(getThingNotFoundMessage(id))',
		"export const d = Error('Thing ' + id + ' was not found.')",
	])
	expect(bare.output.split(diagnostic).length - 1).toBe(4)
	expect(bare.status).not.toBe(0)

	const typed = await lint([
		"import { McpCallerError } from '#worker/errors/caller-error.ts'",
		'declare const id: string',
		'export const a = new McpCallerError(`Thing "${id}" was not found.`)',
		"export const b = new Error('Thing is unavailable.')",
	])
	expect(typed.output).not.toContain(diagnostic)
	expect(typed.status).toBe(0)
})
