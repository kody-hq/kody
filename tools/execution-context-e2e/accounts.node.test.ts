import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
	executionContextE2eEmail,
	executionContextE2eName,
	executionContextE2ePackageName,
	executionContextE2eRunPackagePrefix,
	executionContextE2eRunners,
} from './accounts.ts'

test('each e2e matrix runner has its own seed account', () => {
	const workflow = readFileSync(
		join(
			import.meta.dirname,
			'../../.github/workflows/execution-context-e2e.yml',
		),
		'utf8',
	)
	const matrix = /runner: \[([^\]]+)\]/.exec(workflow)?.[1]
	expect(matrix?.split(',').map((runner) => runner.trim())).toEqual([
		...executionContextE2eRunners,
	])
	const emails = executionContextE2eRunners.map(executionContextE2eEmail)
	expect(new Set(emails).size).toBe(emails.length)
	expect(executionContextE2eEmail('windows-11-arm')).toBe(
		'ec-e2e-windows-11-arm@example.com',
	)
	expect(() => executionContextE2eEmail('self-hosted')).toThrow(
		/No execution context e2e account/,
	)
})

test('e2e names differ per run attempt', () => {
	const first = executionContextE2eName({
		runner: 'windows-latest',
		runId: '123',
		runAttempt: '1',
	})
	const rerun = executionContextE2eName({
		runner: 'windows-latest',
		runId: '123',
		runAttempt: '2',
	})
	expect(first).toBe('e2e-windows-latest-123-1')
	expect(rerun).toBe('e2e-windows-latest-123-2')
})

test('package names differ per attempt and share one prefix per run', () => {
	const run = { runner: 'windows-latest', runId: '123' }
	const packages = ['1', '2'].map((runAttempt) =>
		executionContextE2ePackageName({
			username: 'ec-e2e-windows-latest',
			name: executionContextE2eName({ ...run, runAttempt }),
		}),
	)
	expect(packages).toEqual([
		'@ec-e2e-windows-latest/e2e-windows-latest-123-1-wf',
		'@ec-e2e-windows-latest/e2e-windows-latest-123-2-wf',
	])
	const prefix = executionContextE2eRunPackagePrefix({
		username: 'ec-e2e-windows-latest',
		...run,
	})
	expect(prefix).toBe('@ec-e2e-windows-latest/e2e-windows-latest-123-')
	expect(packages.every((name) => name.startsWith(prefix))).toBe(true)
	expect('@ec-e2e-windows-latest/e2e-windows-latest-1234-1-wf').not.toMatch(
		new RegExp(`^${prefix}`),
	)
})
