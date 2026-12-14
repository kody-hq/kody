import { expect, test } from 'vitest'
import { transientDatabaseUnavailableMessage } from '@kody-internal/shared/d1-retry.ts'
import {
	shouldRetryExecutionContextCapabilityReport,
	shouldRetryExecutionContextCli,
} from './retry.ts'

test('retries context register after a bare fetch failed', () => {
	expect(
		shouldRetryExecutionContextCli(new Error('fetch failed'), [
			'context',
			'register',
			'--name',
			'e2e',
			'--json',
		]),
	).toBe(true)
})

test('retries capability add after Kody storage was briefly unavailable', () => {
	expect(transientDatabaseUnavailableMessage).toMatch(
		/Kody storage was briefly unavailable/,
	)
	expect(
		shouldRetryExecutionContextCli(
			new Error(transientDatabaseUnavailableMessage),
			['context', 'capability', 'add', 'lan', 'lan.json', '--json'],
		),
	).toBe(true)
	expect(
		shouldRetryExecutionContextCli(
			new Error(
				`MCP tool failed: Error (internal_error): ${transientDatabaseUnavailableMessage}`,
			),
			['context', 'capability', 'add', 'command', 'command.json', '--json'],
		),
	).toBe(true)
})

test('does not retry execute, capability remove, or a validation error', () => {
	expect(
		shouldRetryExecutionContextCli(new Error('fetch failed'), [
			'execute',
			'--file',
			'module.ts',
			'--json',
		]),
	).toBe(false)
	expect(
		shouldRetryExecutionContextCli(
			new Error(transientDatabaseUnavailableMessage),
			['context', 'capability', 'remove', 'lan', 'e2e-lan', '--json'],
		),
	).toBe(false)
	expect(
		shouldRetryExecutionContextCli(
			new Error('A machine can define at most 100 named commands'),
			['context', 'capability', 'add', 'lan', 'lan.json', '--json'],
		),
	).toBe(false)
})

const addLan = ['context', 'capability', 'add', 'lan', 'lan.json', '--json']
const removeLan = [
	'context',
	'capability',
	'remove',
	'lan',
	'e2e-lan',
	'--json',
]

test('retries a capability JSON report only when the hop is add and every context error is a storage blip', () => {
	expect(
		shouldRetryExecutionContextCapabilityReport(
			[{ id: 'ec_1', error: transientDatabaseUnavailableMessage }],
			addLan,
		),
	).toBe(true)
	expect(
		shouldRetryExecutionContextCapabilityReport(
			[
				{ id: 'ec_1' },
				{ id: 'ec_2', error: transientDatabaseUnavailableMessage },
			],
			addLan,
		),
	).toBe(true)
	expect(
		shouldRetryExecutionContextCapabilityReport(
			[{ id: 'ec_1', error: transientDatabaseUnavailableMessage }],
			removeLan,
		),
	).toBe(false)
	expect(
		shouldRetryExecutionContextCapabilityReport(
			[
				{ id: 'ec_1', error: transientDatabaseUnavailableMessage },
				{
					id: 'ec_2',
					error: 'A machine can define at most 100 named commands',
				},
			],
			addLan,
		),
	).toBe(false)
	expect(
		shouldRetryExecutionContextCapabilityReport([{ id: 'ec_1' }], addLan),
	).toBe(false)
})
