import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { AuthorizationError } from '#worker/authorization/authorize.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { kodyIdDeprecationField } from '#worker/package-registry/kody-id-deprecation.ts'
import { packageKodyIdOptionalInput } from '#worker/package-registry/package-name.ts'
import { defineCapability } from './define-capability.ts'
import { defineDomain } from './define-domain.ts'
import { createFixtureGrantDb } from '#worker/test-support/resource-grant-fixture.ts'

function createCapabilityContext() {
	return {
		env: {} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: {
				userId: personIdFromStored('user-1'),
				email: 'user@example.com',
				displayName: 'User',
			},
		}),
	}
}

test('Zod capability validation failures identify the capability, fields, and repair path', async () => {
	const inputHandler = vi.fn(async () => ({ package_id: 'github' }))
	const inputCapability = defineCapability({
		name: 'packageGet',
		orgPermission: 'none',
		contextRuns: 'deny',
		domain: 'packages',
		description: 'Get a package.',
		inputSchema: z.object({ package_id: z.string() }),
		outputSchema: z.object({ package_id: z.string() }),
		handler: inputHandler,
	})

	const inputError = await inputCapability
		.handler({ kody_id: 'github' }, createCapabilityContext())
		.catch((error: unknown) => error)

	expect(inputError).toBeInstanceOf(McpCallerError)
	expect(inputError).toMatchObject({
		cause: expect.any(z.ZodError),
	})
	expect(inputHandler).not.toHaveBeenCalled()

	const outputHandler = vi.fn(async () => ({ package_id: 123 }) as never)
	const outputCapability = defineCapability({
		name: 'packageSave',
		orgPermission: 'none',
		contextRuns: 'deny',
		domain: 'packages',
		description: 'Save a package.',
		inputSchema: z.object({ package_id: z.string() }),
		outputSchema: z.object({ package_id: z.string() }),
		handler: outputHandler,
	})

	const outputError = await outputCapability
		.handler({ package_id: 'github' }, createCapabilityContext())
		.catch((error: unknown) => error)

	expect(outputHandler).toHaveBeenCalledOnce()
	expect(outputError).toBeInstanceOf(Error)
	expect(outputError).not.toBeInstanceOf(McpCallerError)
	expect(outputError).toMatchObject({
		cause: expect.any(z.ZodError),
	})
})

test('builtin identifiers reject snake_case while MCP tool names may use it', () => {
	expect(() =>
		defineCapability({
			name: 'package_get',
			orgPermission: 'none',
			contextRuns: 'deny',
			domain: 'packages',
			description: 'Get a package.',
			inputSchema: z.object({}),
			handler: async () => ({}),
		}),
	).toThrow(/camelCase/)

	expect(() =>
		defineCapability({
			name: 'package-get',
			orgPermission: 'none',
			contextRuns: 'deny',
			domain: 'packages',
			description: 'Get a package.',
			inputSchema: z.object({}),
			handler: async () => ({}),
		}),
	).toThrow(/JavaScript identifier/)

	defineCapability({
		name: 'create_issue',
		orgPermission: 'none',
		contextRuns: 'deny',
		domain: 'mcp:linear',
		description: 'Create an issue.',
		source: 'mcp-server',
		inputSchema: z.object({}),
		handler: async () => ({}),
	})
	expect(() =>
		defineDomain({
			name: 'mcp_servers',
			description: 'MCP servers.',
			capabilities: [],
		}),
	).toThrow(/camelCase/)
})

test('leftover kody_id input schemas mark deprecated in JSON Schema', () => {
	const capability = defineCapability({
		name: 'packageLookupDemo',
		orgPermission: 'none',
		contextRuns: 'deny',
		domain: 'packages',
		description: 'Lookup demo.',
		inputSchema: z.object({
			kody_id: packageKodyIdOptionalInput(),
			package_id: z.string().optional(),
		}),
		outputSchema: z.object({
			package_id: z.string(),
			name: z.string(),
		}),
		handler: async () => ({ package_id: 'pkg-1', name: '@owner/demo' }),
	})
	const properties = capability.inputSchema.properties as Record<
		string,
		Record<string, unknown>
	>
	expect(properties['kody_id']?.['deprecated']).toBe(true)
	expect(String(properties['kody_id']?.['description'] ?? '')).toMatch(
		/Deprecated leftover/,
	)
})

test('successful leftover kody_id calls attach a deprecation hint after output parse', async () => {
	const capability = defineCapability({
		name: 'packageLookupHint',
		orgPermission: 'none',
		contextRuns: 'deny',
		domain: 'packages',
		description: 'Lookup with hint.',
		inputSchema: z.object({
			kody_id: packageKodyIdOptionalInput(),
			package_id: z.string().optional(),
		}),
		outputSchema: z.object({
			package_id: z.string(),
			name: z.string(),
		}),
		handler: async () => ({ package_id: 'pkg-1', name: '@owner/demo' }),
	})

	const withHint = await capability.handler(
		{ kody_id: 'demo' },
		createCapabilityContext(),
	)
	expect(withHint).toMatchObject({
		package_id: 'pkg-1',
		name: '@owner/demo',
		[kodyIdDeprecationField]: expect.stringContaining('name: "@owner/demo"'),
	})
	expect(
		(withHint as Record<string, unknown>)[kodyIdDeprecationField],
	).toContain('package_id: "pkg-1"')

	const withoutHint = await capability.handler(
		{ package_id: 'pkg-1' },
		createCapabilityContext(),
	)
	expect(withoutHint).toEqual({ package_id: 'pkg-1', name: '@owner/demo' })
})

test('the dispatch gate checks the declared org permission before the handler runs', async () => {
	const handler = vi.fn(async () => ({}))
	const gated = defineCapability({
		name: 'gatedCapability',
		orgPermission: 'package:read',
		contextRuns: 'deny',
		domain: 'packages',
		description: 'Needs package:read.',
		inputSchema: z.object({}),
		handler,
	})
	const anonymous = {
		env: {} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://heykody.dev',
			user: null,
		}),
	}

	await expect(gated.handler({}, anonymous)).rejects.toBeInstanceOf(
		AuthorizationError,
	)
	expect(handler).not.toHaveBeenCalled()
	await expect(
		gated.handler(
			{},
			{
				...createCapabilityContext(),
				env: {
					APP_DB: createFixtureGrantDb({
						orgId: 'user-1',
						personId: 'user-1',
						resourceType: 'package',
						resourceId: 'pkg-1',
						permissions: ['package:read'],
					}),
				} as Env,
			},
		),
	).resolves.toEqual({})
	expect(handler).toHaveBeenCalledTimes(1)
})

function defineUnknownFieldCapability(options: {
	readOnly: boolean
	domain: 'packages' | 'admin'
}) {
	const handler = vi.fn(async (args: { package_id: string }) => ({
		package_id: args.package_id,
	}))
	const capability = defineCapability({
		name: 'packageThing',
		orgPermission: 'none',
		contextRuns: 'deny',
		domain: options.domain,
		readOnly: options.readOnly,
		description: 'Do a package thing.',
		inputSchema: z.object({
			package_id: z.string(),
			limit: z.number().optional(),
		}),
		outputSchema: z.object({ package_id: z.string() }),
		handler,
	})
	return { capability, handler }
}

test('a read-only capability rejects an unknown input field and names the closest one', async () => {
	const { capability, handler } = defineUnknownFieldCapability({
		readOnly: true,
		domain: 'packages',
	})

	const error = await capability
		.handler(
			{ package_id: 'github', Limit: 5 } as never,
			createCapabilityContext(),
		)
		.catch((caught: unknown) => caught)

	expect(error).toBeInstanceOf(McpCallerError)
	expect((error as Error).message).toBe(
		[
			'Invalid input for capability "packageThing".',
			'Limit is not a parameter; did you mean limit? Valid fields: package_id, limit.',
			'Repair: Call search({ entity: "capability:packageThing" }) for the exact input shape.',
		].join('\n'),
	)
	expect(handler).not.toHaveBeenCalled()
})

test('an admin capability that writes rejects an unknown input field', async () => {
	const { capability, handler } = defineUnknownFieldCapability({
		readOnly: false,
		domain: 'admin',
	})

	await expect(
		capability.handler(
			{ package_id: 'github', packageId: 'github' } as never,
			createCapabilityContext(),
		),
	).rejects.toThrow('packageId is not a parameter; did you mean package_id?')
	expect(handler).not.toHaveBeenCalled()
})

test('a writing capability logs dropped field names until the rejection date, then rejects', async () => {
	const { capability, handler } = defineUnknownFieldCapability({
		readOnly: false,
		domain: 'packages',
	})
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(new Date('2026-12-13T23:59:00-07:00'))
		await expect(
			capability.handler(
				{ package_id: 'github', extra: 'secret-value' } as never,
				createCapabilityContext(),
			),
		).resolves.toEqual({ package_id: 'github' })
		expect(handler).toHaveBeenCalledWith(
			{ package_id: 'github' },
			expect.anything(),
		)
		const logged = info.mock.calls
			.filter(([label]) => label === 'mcp-event')
			.map(([, line]) => String(line))
		expect(logged).toHaveLength(1)
		expect(JSON.parse(logged[0] ?? '')).toMatchObject({
			capabilityName: 'packageThing',
			outcome: 'success',
			ignoredInputFields: ['extra'],
		})
		expect(logged[0]).not.toContain('secret-value')

		vi.setSystemTime(new Date('2026-12-14T00:00:00-07:00'))
		await expect(
			capability.handler(
				{ package_id: 'github', extra: 'secret-value' } as never,
				createCapabilityContext(),
			),
		).rejects.toThrow('extra is not a parameter.')
		expect(handler).toHaveBeenCalledTimes(1)
	} finally {
		vi.useRealTimers()
		info.mockRestore()
	}
})
