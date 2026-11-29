/**
 * Key-value contract for `packageStorage()`. Hosted (the StorageRunner Durable
 * Object) and local (`kody dev`, the same StorageRunner on the local workers)
 * both run these steps in order against a fresh bucket, so prefix listing,
 * clear, overwrite and delete behave the same in both places.
 */
import * as Effect from 'effect/Effect'
import * as Duration from 'effect/Duration'
import { outbound } from './effect/outbound.ts'

export type StorageKvContractEntry = { key: string; value: unknown }

export type StorageKvContractDriver = {
	get: (key: string) => Promise<unknown>
	set: (key: string, value: unknown) => Promise<void>
	/** Whether a value was removed. */
	delete: (key: string) => Promise<boolean>
	list: (input?: { prefix?: string }) => Promise<Array<StorageKvContractEntry>>
	clear: () => Promise<void>
}

export type StorageKvContractStep =
	| { op: 'set'; key: string; value: unknown }
	| { op: 'get'; key: string; expect: unknown }
	| { op: 'delete'; key: string; expect: boolean }
	| { op: 'list'; prefix?: string; expect: Array<StorageKvContractEntry> }
	| { op: 'clear' }

export const storageKvContractSteps: Array<StorageKvContractStep> = [
	{ op: 'list', expect: [] },
	{ op: 'get', key: 'missing', expect: null },
	{ op: 'set', key: 'notes/2', value: [1, 2, 3] },
	{ op: 'set', key: 'notes/1', value: { text: 'first', done: false } },
	{ op: 'set', key: 'alpha', value: 'one' },
	{ op: 'set', key: 'notesx', value: 7 },
	{ op: 'get', key: 'notes/1', expect: { text: 'first', done: false } },
	{
		op: 'list',
		prefix: 'notes/',
		expect: [
			{ key: 'notes/1', value: { text: 'first', done: false } },
			{ key: 'notes/2', value: [1, 2, 3] },
		],
	},
	{
		op: 'list',
		expect: [
			{ key: 'alpha', value: 'one' },
			{ key: 'notes/1', value: { text: 'first', done: false } },
			{ key: 'notes/2', value: [1, 2, 3] },
			{ key: 'notesx', value: 7 },
		],
	},
	{ op: 'list', prefix: 'zzz', expect: [] },
	{ op: 'set', key: 'alpha', value: 'uno' },
	{ op: 'get', key: 'alpha', expect: 'uno' },
	{ op: 'delete', key: 'alpha', expect: true },
	{ op: 'delete', key: 'alpha', expect: false },
	{ op: 'get', key: 'alpha', expect: null },
	{ op: 'clear' },
	{ op: 'list', expect: [] },
	{ op: 'get', key: 'notes/1', expect: null },
	{ op: 'set', key: 'after-clear', value: true },
	{ op: 'list', expect: [{ key: 'after-clear', value: true }] },
]

/** Runs every step and returns what each one produced next to what it expects. */
export const runStorageKvContract = Effect.fn(
	'storage-kv-contract.runStorageKvContract',
)(function* (driver: StorageKvContractDriver) {
	const results: Array<{ step: string; actual: unknown; expected: unknown }> =
		[]
	for (const [index, step] of storageKvContractSteps.entries()) {
		const label = `${index}: ${step.op}${'key' in step ? ` ${step.key}` : ''}${'prefix' in step && step.prefix !== undefined ? ` prefix=${step.prefix}` : ''}`
		switch (step.op) {
			case 'set':
				yield* outbound(
					'storage-kv-contract.set',
					() => driver.set(step.key, step.value),
					{ timeout: Duration.infinity },
				)
				break
			case 'clear':
				yield* outbound(
					'storage-kv-contract.clear',
					() => driver.clear(),
					{ timeout: Duration.infinity },
				)
				break
			case 'get':
				results.push({
					step: label,
					actual: yield* outbound(
						'storage-kv-contract.get',
						() => driver.get(step.key),
						{ timeout: Duration.infinity },
					),
					expected: step.expect,
				})
				break
			case 'delete':
				results.push({
					step: label,
					actual: yield* outbound(
						'storage-kv-contract.delete',
						() => driver.delete(step.key),
						{ timeout: Duration.infinity },
					),
					expected: step.expect,
				})
				break
			case 'list':
				results.push({
					step: label,
					actual: yield* outbound(
						'storage-kv-contract.list',
						() =>
							driver.list(
							step.prefix === undefined ? undefined : { prefix: step.prefix },
						),
						{ timeout: Duration.infinity },
					),
					expected: step.expect,
				})
				break
		}
	}
	return results
})
