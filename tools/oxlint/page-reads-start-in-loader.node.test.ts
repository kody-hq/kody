import { spawnSync } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const ruleName = 'page-reads-start-in-loader'
const diagnostic = `kody-custom(${ruleName})`

test('Start route page reads must start in the loader', async () => {
	const fixturePath = path.join(
		repoRoot,
		'packages/worker/start/routes',
		`${ruleName}-${String(process.pid)}-${String(Date.now())}.tsx`,
	)
	await writeFile(
		fixturePath,
		[
			"import { isServer, useQuery } from '@tanstack/react-query'",
			'if (isServer) void 0',
			"useQuery({ queryKey: ['first-paint'], queryFn: async () => 'data' })",
			'',
		].join('\n'),
	)
	try {
		const result = spawnSync(
			path.join(repoRoot, 'node_modules', 'oxlint', 'bin', 'oxlint'),
			[fixturePath],
			{ cwd: repoRoot, encoding: 'utf8' },
		)
		const output = `${result.stdout}\n${result.stderr}`
		expect(output.split(diagnostic).length - 1).toBe(2)
		expect(output).toContain('loadPageQuery')
		expect(output).toContain('PageSection')
		expect(result.status).not.toBe(0)
	} finally {
		await rm(fixturePath, { force: true })
	}
})
