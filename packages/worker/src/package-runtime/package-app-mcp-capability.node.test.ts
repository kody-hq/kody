import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { PackageAppRuntimeBridge } from './package-app.ts'
import type * as PackageAppAuthority from './package-app-authority.ts'
import { PackageAppCapabilityNotDeclaredError } from './package-app-authority-rejections.ts'
import type * as PackageAppAuthorityRejections from './package-app-authority-rejections.ts'
import { frontCapabilityChecks } from '#mcp/capabilities/front-authorizers.ts'

const mcpTool = vi.hoisted(() => ({ calls: [] as Array<unknown> }))

const callerContext = createMcpCallerContext({
	baseUrl: 'https://example.com',
	source: { kind: 'package-app' },
	user: {
		userId: personIdFromStored('user-a'),
		email: 'user-a@example.com',
		displayName: 'User A',
	},
})

vi.mock('#mcp/capabilities/mcp-server/sources.ts', () => ({
	loadEnabledMcpServerRefs: vi.fn(async () => [
		{ serverId: 'server-1', name: 'home' },
	]),
	loadMcpServerSnapshots: vi.fn(async () => [
		{
			state: 'ready',
			tools: [
				{ name: 'court_get_status', annotations: { readOnlyHint: true } },
			],
		},
	]),
}))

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

function bridgeDeclaring(
	declaredCapabilities: Array<string>,
	env = {} as Env,
	prodPreview = false,
) {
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
				...(prodPreview && { preview: { target: 'prod' } }),
			},
			waitUntil() {},
		} as never,
		env,
	)
	const internals = bridge as unknown as {
		createRunsAsCallerContext: () => unknown
		requireProdPreviewVisit: () => Promise<void>
	}
	vi.spyOn(internals, 'createRunsAsCallerContext').mockReturnValue(
		callerContext,
	)
	if (prodPreview)
		vi.spyOn(internals, 'requireProdPreviewVisit').mockResolvedValue()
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
		callerContext,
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

test.each([
	{ name: 'not-a-capability', reason: 'not available', prodPreview: false },
	{ name: 'constructor', reason: 'not available', prodPreview: false },
	{
		name: 'mcp:home:missing_tool',
		reason: 'not available',
		prodPreview: false,
	},
	{ name: 'adminUserGet', reason: 'not available', prodPreview: false },
	{ name: 'inviteLinkCreate', reason: 'person', prodPreview: false },
	{ name: 'fileBatchWrite', reason: 'not available', prodPreview: false },
	{
		name: 'storageExport',
		reason: 'unavailable in previews',
		prodPreview: true,
	},
])(
	'the slim front denies $name before capability RPC',
	async ({ name, reason, prodPreview }) => {
		vi.stubGlobal('__KODY_APP_FRONT__', true)
		const invokePackageAppCapability = vi.fn()
		const bridge = bridgeDeclaring(
			[name],
			{
				RUNTIME_WORKER: { invokePackageAppCapability },
				FILES_COLLABORATION_ENABLED: 'false',
			} as unknown as Env,
			prodPreview,
		)
		await expect(bridge.callCapability({ name })).rejects.toThrow(reason)
		expect(invokePackageAppCapability).not.toHaveBeenCalled()
	},
)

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

test('a moved capability with a missing front authorizer never reaches the runtime', async () => {
	vi.stubGlobal('__KODY_APP_FRONT__', true)
	const lookup = vi
		.spyOn(frontCapabilityChecks, 'get')
		.mockReturnValueOnce(undefined)
	const invokePackageAppCapability = vi.fn()
	const bridge = bridgeDeclaring(['orgMemberList'], {
		RUNTIME_WORKER: { invokePackageAppCapability },
	} as unknown as Env)
	try {
		await expect(
			bridge.callCapability({ name: 'orgMemberList' }),
		).rejects.toThrow('has no front authorizer')
		expect(invokePackageAppCapability).not.toHaveBeenCalled()
	} finally {
		lookup.mockRestore()
	}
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
