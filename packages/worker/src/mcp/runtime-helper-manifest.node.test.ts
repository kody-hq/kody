import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { kodyCallDispatcherName } from '#worker/kody-evaluate-bindings.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'
import { createCredentialClientRuntimeSource } from './execute-modules/credential-client-source.ts'
import { createRuntimeHelperPreludes } from './runtime-helper-manifest.ts'

test('packageSecrets prelude reads the run package id from evaluate invocation', () => {
	const first = createRuntimeHelperPreludes({
		env: {} as Env,
		callerContext: { user: { userId: ownerIdFromStored('user-1') } } as never,
		capabilityMap: {},
		packageSecretTools: {
			get: async () => '',
			has: async () => false,
			runPackageId: 'pkg-a',
		},
	}).join('\n')
	const second = createRuntimeHelperPreludes({
		env: {} as Env,
		callerContext: { user: { userId: ownerIdFromStored('user-1') } } as never,
		capabilityMap: {},
		packageSecretTools: {
			get: async () => '',
			has: async () => false,
			runPackageId: 'pkg-b',
		},
	}).join('\n')
	expect(first).toBe(second)
	expect(first).toContain('__kodyTrustedPackageId')
	expect(first).toContain('__kodyPackageSecrets(__kodyTrustedPackageId)')
	expect(first).not.toContain('__invocation.packageContext')
})

test('packageSecrets.get warns once after a successful read without changing the result', async () => {
	consoleWarn.mockImplementation(() => {})
	const preludes = createRuntimeHelperPreludes({
		env: {} as Env,
		callerContext: { user: { userId: ownerIdFromStored('user-1') } } as never,
		capabilityMap: {},
		packageSecretTools: {
			get: async () => '',
			has: async () => false,
			runPackageId: 'pkg-a',
		},
	})
	const dispatch = vi.fn(async (method: string, args: { alias: string }) => {
		if (args.alias === 'missing') throw new Error('missing fixture')
		return method === 'packageSecretGet'
			? { value: 'opaque-fixture' }
			: { has: true }
	})
	const secrets = new Function(
		kodyCallDispatcherName,
		'__kodyTrustedPackageId',
		`${preludes.join('\n')}; return packageSecrets;`,
	)(dispatch, 'pkg-a') as {
		get(alias: string): Promise<string>
		has(alias: string): Promise<boolean>
	}
	await expect(secrets.has('example')).resolves.toBe(true)
	await expect(secrets.get('missing')).rejects.toThrow('missing fixture')
	expect(consoleWarn).not.toHaveBeenCalled()
	await expect(secrets.get(' example ')).resolves.toBe('opaque-fixture')
	await expect(secrets.get('example')).resolves.toBe('opaque-fixture')
	expect(dispatch).toHaveBeenLastCalledWith('packageSecretGet', {
		alias: 'example',
	})
	expect(consoleWarn).toHaveBeenCalledExactlyOnceWith(
		'packageSecrets.get() is deprecated. Declare a need in kody.credentials and use credential(key) from kody:runtime instead.',
	)
})

test('computed package import helper prelude forwards callDefault to the host bridge', async () => {
	const callDefault = vi.fn(async (input: unknown) => input)
	const preludes = createRuntimeHelperPreludes({
		env: {} as Env,
		callerContext: { user: { userId: ownerIdFromStored('user-1') } } as never,
		capabilityMap: {},
		computedPackageImportTools: { callDefault },
	})
	const prelude = preludes.find((entry) =>
		entry.includes('__kodyComputedPackageImport'),
	)
	expect(prelude).toBeDefined()
	const createHelper = new Function(
		'__kodyComputedPackageImportRuntimeBridge',
		`${prelude}; return __kodyComputedPackageImport;`,
	) as (bridge: { callDefault(input: unknown): Promise<unknown> }) => {
		callDefault(input: {
			specifier: string
			params?: Record<string, unknown>
		}): Promise<unknown>
	}
	const helper = createHelper({ callDefault })
	await expect(
		helper.callDefault({
			specifier: 'kody:@kentcdodds/example/probe',
			params: { marker: 'ok' },
		}),
	).resolves.toEqual({
		specifier: 'kody:@kentcdodds/example/probe',
		params: { marker: 'ok' },
	})
	expect(callDefault).toHaveBeenCalledTimes(1)
})

test('an imported package reuses its opened credential clients for the run', async () => {
	const preludes = createRuntimeHelperPreludes({
		env: {} as Env,
		callerContext: { user: { userId: ownerIdFromStored('user-1') } } as never,
		capabilityMap: {},
		credentialClientTools: {
			binding: 'run-1',
			resolvePackageId: async () => null,
		},
	})
	const prelude = preludes.find((entry) =>
		entry.includes('__kodyCredentialRuntimeFor'),
	)
	expect(prelude).toBeDefined()
	const opens: Array<unknown> = []
	const dispatch = async (name: string, args: unknown) => {
		opens.push([name, args])
		return {
			ok: true,
			value: {
				handle: 'kch1.handle.sig',
				name: 'cred',
				scope: 'org',
				kind: 'key',
				hosts: ['api.example.com'],
			},
		}
	}
	const runtimeFor = new Function(
		'__kodyCallDispatcher',
		`${createCredentialClientRuntimeSource()}\n${prelude}; return __kodyCredentialRuntimeFor;`,
	)(dispatch) as (
		packageId: string,
		call?: (name: string, args: unknown) => unknown,
	) => { credential: (key: string) => Promise<unknown> }
	const bound = (name: string, args: unknown) => dispatch(name, args)
	// The package facade asks for the runtime on every credential() call.
	await runtimeFor('pkg-a', bound).credential('github')
	await runtimeFor('pkg-a', bound).credential('github')
	await runtimeFor('pkg-b', bound).credential('github')
	expect(opens).toEqual([
		['credentialClientOpen', { key: 'github' }],
		['credentialClientOpen', { key: 'github' }],
	])
})
