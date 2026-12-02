import { expect, test } from 'vitest'
import { transientDatabaseUnavailableMessage } from '@kody-internal/shared/d1-retry.ts'
import {
	capabilityReportErrorText,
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
			['context', 'capability', 'remove', 'lan', 'e2e-lan', '--json'],
		),
	).toBe(true)
})

test('does not retry execute or a capability validation error', () => {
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
			new Error('A machine can define at most 100 named commands'),
			['context', 'capability', 'add', 'lan', 'lan.json', '--json'],
		),
	).toBe(false)
})

test('retries a capability JSON report only when every context error is a storage blip', () => {
	expect(
		shouldRetryExecutionContextCapabilityReport([
			{ id: 'ec_1', error: transientDatabaseUnavailableMessage },
		]),
	).toBe(true)
	expect(
		shouldRetryExecutionContextCapabilityReport([
			{ id: 'ec_1' },
			{ id: 'ec_2', error: transientDatabaseUnavailableMessage },
		]),
	).toBe(true)
	expect(
		shouldRetryExecutionContextCapabilityReport([
			{ id: 'ec_1', error: transientDatabaseUnavailableMessage },
			{ id: 'ec_2', error: 'A machine can define at most 100 named commands' },
		]),
	).toBe(false)
	expect(shouldRetryExecutionContextCapabilityReport([{ id: 'ec_1' }])).toBe(
		false,
	)
})

test('capability report error text names each rejected context', () => {
	expect(
		capabilityReportErrorText([
			{ id: 'ec_ok' },
			{ id: 'ec_1', error: transientDatabaseUnavailableMessage },
		]),
	).toBe(`ec_1: ${transientDatabaseUnavailableMessage}`)
})
