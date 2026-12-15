import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { PackageAppRuntimeBridge } from './package-app.ts'
import type * as PackageAppAuthority from './package-app-authority.ts'
import { PackageAppCapabilityNotDeclaredError } from './package-app-authority-rejections.ts'
import type * as PackageAppAuthorityRejections from './package-app-authority-rejections.ts'

const mcpTool = vi.hoisted(() => ({ calls: [] as Array<unknown> }))

vi.mock('./package-app-authority.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PackageAppAuthority>()),
	loadPackageAppRunsAs: async () => ({
		status: 'ready',
		request: { credential: { profileId: null } },
	}),
}))

vi.mock('./package-app-authority-rejections.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PackageAppAuthorityRejections>()),
	schedulePackageAppAuthorityRejection: () => {},
}))

vi.mock('#mcp/capabilities/registry.ts', () => ({
	getCapabilityRegistryForContext: async () => ({
		capabilityMap: {
			'mcp:home:court_get_status': {
				handler: async (args: unknown) => {
					mcpTool.calls.push(args)
					return { status: 'open' }
				},
			},
		},
	}),
}))

function bridgeDeclaring(declaredCapabilities: Array<string>, env = {} as Env) {
	mcpTool.calls.length = 0
	const bridge = new PackageAppRuntimeBridge(
		{
			props: {
				baseUrl: 'https://example.com',
				userId: ownerIdFromStored('user-a'),
				orgSlug: 'user-a',
				visitor: null,
				packageId: 'app-package-id',
				kodyId: 'app',
				sourceId: 'source-1',
				publishedCommit: 'commit-1',
				packageStorageGrantIds: ['app-package-id'],
				credentialClientBinding: 'run:test',
				packageSecretRefKey: '',
				packageBindingToken: 'binding-token-for-test',
				gatewayProps: null,
				declaredCapabilities,
				visitorNeeds: {},
				appPackage: { name: '@example/app', version: '1.0.0' },
			},
			waitUntil() {},
		} as never,
		env,
	)
	const internals = bridge as unknown as {
		createRunsAsCallerContext: () => unknown
	}
	vi.spyOn(internals, 'createRunsAsCallerContext').mockReturnValue({})
	return bridge
}

afterEach(() => vi.unstubAllGlobals())

test('the slim front forwards only the authorized binding id and grant set', async () => {
	vi.stubGlobal('__KODY_APP_FRONT__', true)
	const invokePackageAppCapability = vi.fn(async () => ({
		ok: true,
		value: { found: true, value: { status: 'open' } },
	}))
	const bridge = bridgeDeclaring(['mcp:home:court_get_status'], {
		RUNTIME_WORKER: { invokePackageAppCapability },
	} as unknown as Env)
	const request = {
		token: 'binding-token-for-test',
		packageId: 'app-package-id',
		op: 'capability' as const,
		name: 'mcp:home:court_get_status',
		args: { court: 1, __kodySecretAuthorityPackageId: 'other-package' },
	}
	await expect(bridge.packageBoundCall(request)).resolves.toEqual({
		status: 'open',
	})
	expect(invokePackageAppCapability).toHaveBeenCalledWith({
		name: 'mcp:home:court_get_status',
		args: { court: 1 },
		callerContext: {},
		boundPackageId: 'app-package-id',
		packageStorageGrantIds: ['app-package-id'],
		prodPreview: false,
	})
	await expect(
		bridge.packageBoundCall({ ...request, packageId: 'other-package' }),
	).rejects.toThrow()
	await expect(
		bridge.callCapability({ name: 'mcp:home:court_set_lights' }),
	).rejects.toBeInstanceOf(PackageAppCapabilityNotDeclaredError)
	expect(invokePackageAppCapability).toHaveBeenCalledTimes(1)
	expect(mcpTool.calls).toEqual([])
})

test('the slim front fails closed when the private runtime binding is missing', async () => {
	vi.stubGlobal('__KODY_APP_FRONT__', true)
	const bridge = bridgeDeclaring(['mcp:home:court_get_status'])
	await expect(
		bridge.callCapability({ name: 'mcp:home:court_get_status' }),
	).rejects.toThrow('Missing private RUNTIME_WORKER service binding')
	expect(mcpTool.calls).toEqual([])
})

test('a declared MCP tool runs through kody.mcp[server][tool]', async () => {
	const bridge = bridgeDeclaring(['mcp:home:court_get_status'])
	await expect(
		bridge.callCapability({
			name: 'mcp:home:court_get_status',
			args: { court: 1 },
		}),
	).resolves.toEqual({ status: 'open' })
	expect(mcpTool.calls).toEqual([{ court: 1 }])
})

test('an undeclared MCP tool is refused with the exact entry to add', async () => {
	const bridge = bridgeDeclaring(['mcp:home:court_get_status'])
	const error = await bridge
		.callCapability({ name: 'mcp:home:court_set_lights', args: {} })
		.then(
			() => null,
			(caught: unknown) => caught,
		)
	expect(error).toBeInstanceOf(PackageAppCapabilityNotDeclaredError)
	expect((error as Error).message).toContain(
		'Fix: add "mcp:home:court_set_lights" to kody.app.capabilities in the package.json of "@example/app"',
	)
	expect(mcpTool.calls).toEqual([])
})

test('another server with the same tool name is not covered', async () => {
	const bridge = bridgeDeclaring(['mcp:home:court_get_status'])
	await expect(
		bridge.callCapability({ name: 'mcp:office:court_get_status', args: {} }),
	).rejects.toBeInstanceOf(PackageAppCapabilityNotDeclaredError)
})
