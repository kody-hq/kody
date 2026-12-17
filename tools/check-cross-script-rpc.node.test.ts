import path from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'
import {
	findCrossScriptBindings,
	readRpcContract,
	readRpcMethods,
} from './check-cross-script-rpc.ts'

const entry = path.resolve('rpc-entry.ts')

function createProgram(source: string, modules: Record<string, string> = {}) {
	const options = {
		noLib: true,
		types: [],
		strict: true,
		module: ts.ModuleKind.ESNext,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
	}
	const files = new Map([
		[entry, source],
		...Object.entries(modules).map(
			([name, contents]) =>
				[path.join(path.dirname(entry), name), contents] as const,
		),
	])
	const host = ts.createCompilerHost(options)
	host.fileExists = (name) => files.has(path.normalize(name))
	host.getSourceFile = (name, version) => {
		const contents = files.get(path.normalize(name))
		return contents !== undefined
			? ts.createSourceFile(name, contents, version, true)
			: undefined
	}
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
	})
	expect(() =>
		readRpcMethods(program, entry, 'TypeOnly', 'durable-object'),
	).toThrow('must export an RPC class named TypeOnly')
	expect(() =>
		readRpcMethods(program, entry, 'Missing', 'durable-object'),
	).toThrow('must export an RPC class named Missing')
})

test.each(['export *', 'export type *'])(
	'chained %s resolves only runtime RPC exports',
	(statement) => {
		const program = createProgram(`export * from './barrel.ts'`, {
			'barrel.ts': `${statement} from './impl.ts'`,
			'impl.ts': 'export class Ledger { read() {} }',
		})
		const read = () => readRpcMethods(program, entry, 'Ledger', 'service')
		if (statement === 'export *') {
			expect(read()).toEqual({ read: ['(): void'] })
		} else {
			expect(read).toThrow('must export an RPC class named Ledger')
		}
	},
)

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

test('records the resolved target of each RPC type reference', () => {
	const manifest = (source: string) =>
		readRpcContract(
			createProgram(
				`
					import type { Row } from './${source}.ts'
					import type { Row as FirstRow } from './first.ts'
					import type { Row as SecondRow } from './second.ts'
					type Reply = { row: Row }
					export class Ledger {
						read(): Reply { throw new Error() }
						write(row: Row) {}
						keepFirst(row: FirstRow) {}
						keepSecond(row: SecondRow) {}
					}
				`,
				{
					'first.ts': 'export type Row = { id: number }',
					'second.ts': 'export type Row = { id: string }',
				},
			),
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
	const before = manifest('first')
	const after = manifest('second')
	expect(before.types['first.ts:Row']).toEqual(after.types['first.ts:Row'])
	expect(before.types['second.ts:Row']).toEqual(after.types['second.ts:Row'])
	expect(before.types['rpc-entry.ts:Reply']?.[0]).toContain('first.ts:Row')
	expect(after.types['rpc-entry.ts:Reply']?.[0]).toContain('second.ts:Row')
	expect(before.contracts['rpc-entry.ts:Ledger']?.write?.[0]).toContain(
		'first.ts:Row',
	)
	expect(after.contracts['rpc-entry.ts:Ledger']?.write?.[0]).toContain(
		'second.ts:Row',
	)
})

test.each(['[key: string]', 'first'])(
	'changing the payload of an inferred object with %s changes the RPC manifest',
	(property) => {
		const manifest = (id: string) =>
			readRpcContract(
				createProgram(`
					type Row = { id: ${id} }
					declare const table: { ${property}: Row }
					export class Ledger {
						read() { return table }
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
		const before = manifest('string')
		const after = manifest('number')
		expect(before.contracts).toEqual(after.contracts)
		expect(before.types['rpc-entry.ts:Row']?.[0]).toContain('id: string')
		expect(after.types['rpc-entry.ts:Row']?.[0]).toContain('id: number')
	},
)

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

test('tracks aliases and literals behind mapped schema properties', () => {
	const manifest = (wildcard: string) =>
		readRpcContract(
			createProgram(`
				declare function schema<T>(shape: T): { [K in keyof T]: T[K] }
				const wildcard = '${wildcard}' as const
				type Dependencies = { [name: string]: typeof wildcard }
				declare const dependencies: Dependencies
				const replySchema = schema({ dependencies })
				type Reply = typeof replySchema
				export class Ledger {
					read(): Reply { return replySchema }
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
	const before = manifest('*')
	const after = manifest('latest')
	expect(before.contracts).toEqual(after.contracts)
	expect(before.types['rpc-entry.ts:Dependencies']).toBeDefined()
	expect(before.types['typeof rpc-entry.ts:wildcard']).toEqual(['"*"'])
	expect(after.types['typeof rpc-entry.ts:wildcard']).toEqual(['"latest"'])
})

test('changing a constructor input behind a typeof query changes the RPC manifest', () => {
	const manifest = (optional: string) =>
		readRpcContract(
			createProgram(`
				type ConstructorParameters<T> = T extends new (...args: infer Args) => any ? Args : never
				class AuthorizationError {
					constructor(input: { mintScopes${optional}: string }) {}
				}
				type Reply = { ok: true } | {
					ok: false
					error: ConstructorParameters<typeof AuthorizationError>[0]
				}
				export class Ledger {
					write(): Reply { return { ok: true } }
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
	const before = manifest('?')
	const after = manifest('')
	const key = 'typeof rpc-entry.ts:AuthorizationError'
	expect(before.contracts).toEqual(after.contracts)
	expect(before.types[key]?.join('\n')).toContain('mintScopes?: string')
	expect(after.types[key]?.join('\n')).toContain('mintScopes: string')
})

test('qualified typeof queries keep both instantiations of a shared member from different modules', () => {
	const manifest = (mailboxStatus: string) =>
		readRpcContract(
			createProgram(
				`
					import type { MailboxStatus } from './mailbox.ts'
					import type { RunStatus } from './run.ts'
					export class Ledger {
						writeMailbox(status: MailboxStatus) {}
						writeRun(status: RunStatus) {}
					}
				`,
				{
					'shared.ts':
						'export declare function state<T>(value: T): { values: T }',
					'mailbox.ts': `
						import { state as createState } from './shared.ts'
						const state = createState('${mailboxStatus}' as const)
						export type MailboxStatus = typeof state.values
					`,
					'run.ts': `
						import { state as createState } from './shared.ts'
						const state = createState('running' as const)
						export type RunStatus = typeof state.values
					`,
				},
			),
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
	const before = manifest('stored')
	const after = manifest('persisted')
	expect(before.types['typeof mailbox.ts:state.values']).toEqual(['"stored"'])
	expect(after.types['typeof mailbox.ts:state.values']).toEqual(['"persisted"'])
	expect(before.types['typeof run.ts:state.values']).toEqual(['"running"'])
	expect(after.types['typeof run.ts:state.values']).toEqual(['"running"'])
})

test('discovers JOBS and HOST cross-script bindings across jobs-worker and env-suffixed script names', () => {
	const bindings = findCrossScriptBindings()
	const jobsBindings = bindings.filter((binding) => binding.binding === 'JOBS')
	expect(jobsBindings).toEqual(
		expect.arrayContaining([
			{
				caller: 'kody',
				environment: 'production',
				binding: 'JOBS',
				script: 'kody-jobs',
				exportName: 'JobsService',
				kind: 'service',
				entry: 'packages/jobs-worker/src/index.ts',
			},
			{
				caller: 'kody',
				environment: 'preview',
				binding: 'JOBS',
				script: 'kody-jobs',
				exportName: 'JobsService',
				kind: 'service',
				entry: 'packages/jobs-worker/src/index.ts',
			},
			{
				caller: 'kody',
				environment: 'test',
				binding: 'JOBS',
				script: 'kody-jobs-test',
				exportName: 'JobsService',
				kind: 'service',
				entry: 'packages/jobs-worker/src/index.ts',
			},
			{
				caller: 'kody-platform',
				environment: 'production',
				binding: 'JOBS',
				script: 'kody-jobs',
				exportName: 'JobsService',
				kind: 'service',
				entry: 'packages/jobs-worker/src/index.ts',
			},
			{
				caller: 'kody-runtime',
				environment: 'production',
				binding: 'JOBS',
				script: 'kody-jobs',
				exportName: 'JobsService',
				kind: 'service',
				entry: 'packages/jobs-worker/src/index.ts',
			},
		]),
	)

	const hostBindings = bindings.filter(
		(binding) => binding.caller === 'kody-jobs' && binding.binding === 'HOST',
	)
	expect(hostBindings).toEqual([
		{
			caller: 'kody-jobs',
			environment: 'production',
			binding: 'HOST',
			script: 'kody-production',
			exportName: 'JobsHost',
			kind: 'service',
			entry: 'packages/worker/src/production-worker.ts',
		},
		{
			caller: 'kody-jobs',
			environment: 'preview',
			binding: 'HOST',
			script: 'kody',
			exportName: 'JobsHost',
			kind: 'service',
			entry: 'packages/worker/src/production-worker.ts',
		},
		{
			caller: 'kody-jobs',
			environment: 'test',
			binding: 'HOST',
			script: 'kody-test',
			exportName: 'JobsHost',
			kind: 'service',
			entry: 'packages/worker/src/index.ts',
		},
	])
})
