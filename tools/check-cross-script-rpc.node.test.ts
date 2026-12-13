import path from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'
import { readRpcContract, readRpcMethods } from './check-cross-script-rpc.ts'

const entry = path.resolve('rpc-entry.ts')

function createProgram(source: string) {
	const options = { noLib: true, types: [], strict: true }
	const host = ts.createCompilerHost(options)
	host.getSourceFile = (name, version) =>
		name === entry
			? ts.createSourceFile(name, source, version, true)
			: undefined
	return ts.createProgram([entry], options, host)
}

test('finds the public signatures of wrapped and aliased exports', () => {
	const program = createProgram(`
		class Base<T> {
			read(value: T) { return value }
		}
		class Implementation extends Base<string> {
			lookup(id: string): boolean
			lookup(id: number): boolean
			lookup(id: string | number) { return !!id }
			write = (data: string, sync = false) => sync
			private helper() {}
			protected internal() {}
			#hidden() {}
			static setup() {}
			alarm() {}
		}
		declare function wrap<T>(target: T): T
		const wrapped = wrap(Implementation)
		export { wrapped as Ledger }
		export type { Implementation as TypeOnly }
	`)
	expect(readRpcMethods(program, entry, 'Ledger', 'durable-object')).toEqual({
		lookup: ['(id: string): boolean', '(id: number): boolean'],
		read: ['(value: string): string'],
		write: ['(data: string, sync?: boolean): boolean'],
	})
	expect(() =>
		readRpcMethods(program, entry, 'TypeOnly', 'durable-object'),
	).toThrow('must export an RPC class named TypeOnly')
	expect(() =>
		readRpcMethods(program, entry, 'Missing', 'durable-object'),
	).toThrow('must export an RPC class named Missing')
})

test('changing a nested RPC payload type changes the manifest even when the method text stays the same', () => {
	const manifest = (id: string) =>
		readRpcContract(
			createProgram(`
				type Parameters<T> = T extends (...args: infer Args) => unknown ? Args : never
				type Item = { id: ${id} }
				type Input = { item: Item }
				type Contract = { store(input: Input): void }
				export class Ledger {
					store(input: Parameters<Contract['store']>[0]) {}
				}
			`),
			path.dirname(entry),
			[
				{
					entry: 'rpc-entry.ts',
					exportName: 'Ledger',
					kind: 'service',
					caller: 'origin',
					script: 'platform',
					binding: 'LEDGER',
					environment: 'production',
				},
			],
		)
	const before = manifest('number')
	const after = manifest('string')
	expect(before.contracts).toEqual(after.contracts)
	expect(before.types['rpc-entry.ts:Item']?.[0]).toContain('id: number')
	expect(before.types).not.toEqual(after.types)
})

test('changing an inferred schema behind a typeof query changes the RPC manifest', () => {
	const manifest = (key: string) =>
		readRpcContract(
			createProgram(`
				declare function schema<T>(shape: T): { output: T }
				type Infer<S> = S extends { output: infer T } ? T : never
				const replySchema = schema({ ${key}: '' })
				type Reply = Infer<typeof replySchema> | { refused: true }
				export class Ledger {
					write(): Reply { throw new Error() }
				}
			`),
			path.dirname(entry),
			[
				{
					entry: 'rpc-entry.ts',
					exportName: 'Ledger',
					kind: 'service',
					caller: 'origin',
					script: 'platform',
					binding: 'LEDGER',
					environment: 'production',
				},
			],
		)
	const before = manifest('commit')
	const after = manifest('revision')
	expect(before.contracts).toEqual(after.contracts)
	expect(before.types['typeof rpc-entry.ts:replySchema']?.[0]).toContain(
		'commit: string',
	)
	expect(after.types['typeof rpc-entry.ts:replySchema']?.[0]).toContain(
		'revision: string',
	)
})
