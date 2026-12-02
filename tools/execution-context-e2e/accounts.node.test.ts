import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import {
	executionContextE2eEmail,
	executionContextE2eName,
	executionContextE2ePackageName,
	executionContextE2eStalePackageAgeMs,
	executionContextE2eRunners,
	isStaleExecutionContextE2ePackage,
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

const startedAt = Date.UTC(2026, 11, 1)
const started = Math.floor(startedAt / 1000).toString(36)
const username = 'ec-e2e-windows-latest'
const run = { runner: 'windows-latest', runId: '123' }

function packageFor(input: {
	runId: string
	runAttempt: string
	startedAt: number
}) {
	return executionContextE2ePackageName({
		username,
		name: executionContextE2eName({ runner: run.runner, ...input }),
	})
}

test('e2e names and packages differ per run attempt', () => {
	expect(executionContextE2eName({ ...run, runAttempt: '1', startedAt })).toBe(
		`e2e-windows-latest-123-1-${started}`,
	)
	expect(packageFor({ runId: '123', runAttempt: '1', startedAt })).toBe(
		`@ec-e2e-windows-latest/e2e-windows-latest-123-1-${started}-wf`,
	)
	expect(packageFor({ runId: '123', runAttempt: '2', startedAt })).toBe(
		`@ec-e2e-windows-latest/e2e-windows-latest-123-2-${started}-wf`,
	)
})

test('cleanup deletes this run and old runs, never a concurrent run', () => {
	const now = startedAt + 60_000
	const stale = (packageName: string) =>
		isStaleExecutionContextE2ePackage({ packageName, username, ...run, now })
	expect(stale(packageFor({ runId: '123', runAttempt: '1', startedAt }))).toBe(
		true,
	)
	expect(stale(packageFor({ runId: '1234', runAttempt: '1', startedAt }))).toBe(
		false,
	)
	expect(
		stale(
			packageFor({
				runId: '99',
				runAttempt: '1',
				startedAt: now - executionContextE2eStalePackageAgeMs - 1000,
			}),
		),
	).toBe(true)
	expect(stale('@ec-e2e-windows-latest/e2e-windows-11-arm-123-1-abc-wf')).toBe(
		false,
	)
	expect(stale('@ec-e2e-windows-latest/my-package')).toBe(false)
})
