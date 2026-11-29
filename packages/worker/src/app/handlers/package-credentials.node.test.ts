import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'

const mocks = vi.hoisted(() => ({
	user: { mcpUser: { userId: 'person-1' } } as unknown,
	scope: { baseUrl: 'https://kody.test' } as unknown,
	resolved: [] as Array<Record<string, unknown>>,
	write: vi.fn(() =>
		Effect.tryPromise({
			try: async () => {},
			catch: (error) => error as never,
		}),
	),
	loadScope: vi.fn<(...args: Array<any>) => any>(() =>
		Effect.succeed(undefined),
	),
}))

vi.mock('#app/authenticated-user.ts', () => ({
	readAuthenticatedAppUser: () =>
		Effect.tryPromise({
			try: async () => mocks.user,
			catch: (error) => error as never,
		}),
}))

vi.mock('#app/package-credentials-access.ts', () => ({
	loadPackageMappingScopeForViewer: mocks.loadScope,
}))

vi.mock('#worker/credentials/package-credential-mappings.ts', () => ({
	buildPackageCredentialsView: () =>
		Effect.tryPromise({
			try: async () => ({ ok: true, view: 'fresh' }),
			catch: (error) => error as never,
		}),
	loadPackageMappingScope: () =>
		Effect.tryPromise({
			try: async () => mocks.scope,
			catch: (error) => error as never,
		}),
}))

vi.mock(
	'#worker/credentials/package-credential-mapping-changes.ts',
	async (importOriginal) => ({
		...(await importOriginal<object>()),
		resolveMappingChanges: () =>
			Effect.tryPromise({
				try: async () => mocks.resolved,
				catch: (error) => error as never,
			}),
		writeMappingChanges: mocks.write,
	}),
)

const { mutatePackageCredentialMappings } =
	await import('./package-credentials.ts')
const { MappingWriteRefused } =
	await import('#worker/credentials/package-credential-mapping-changes.ts')

const post = (body: unknown) =>
	runEdge(
		mutatePackageCredentialMappings({ scope: mocks.scope as never, body }),
	)
const change = {
	target: { type: 'default', layer: 'mine' },
	needKey: 'mail',
	credentials: [{ name: 'resend-prod' }],
}

test('writes apply every change or none and return the fresh view', async () => {
	mocks.loadScope.mockReturnValue(Effect.succeed(mocks.scope))
	const bad = await post({ changes: [{ ...change, needKey: '' }] })
	expect(bad.status).toBe(400)
	expect(bad.data).toMatchObject({ ok: false })
	expect((await post({ changes: [] })).status).toBe(400)

	mocks.resolved = [
		{ ...change, error: null },
		{
			...change,
			needKey: 'nope',
			error: { code: 'need_unknown', message: 'No need "nope".' },
		},
	]
	const refused = await post({
		changes: [change, { ...change, needKey: 'nope' }],
	})
	expect(refused.status).toBe(400)
	expect(refused.data).toEqual({
		ok: false,
		errors: [
			{
				needKey: 'nope',
				target: change.target,
				code: 'need_unknown',
				message: 'No need "nope".',
			},
		],
	})
	expect(mocks.write).not.toHaveBeenCalled()

	mocks.resolved = [{ ...change, error: null }]
	const saved = await post({ changes: [change] })
	expect(saved.status).toBe(200)
	expect(saved.data).toEqual({ ok: true, view: 'fresh' })
	expect(mocks.write).toHaveBeenCalledTimes(1)

	mocks.write.mockReturnValueOnce(
		Effect.fail(
			new McpCallerError(
				'Webhook "incoming" is already on for another person.',
			),
		) as never,
	)
	expect((await post({ changes: [change] })).status).toBe(409)

	const resolvedChange = { ...change, error: null } as never
	mocks.write.mockReturnValueOnce(
		Effect.fail(
			new MappingWriteRefused(
				resolvedChange,
				'webhook_other_enabler',
				'Webhook "incoming" is already on for another person.',
			),
		) as never,
	)
	expect((await post({ changes: [change] })).status).toBe(409)

	mocks.write.mockReturnValueOnce(
		Effect.fail(
			new MappingWriteRefused(
				resolvedChange,
				'trigger_unknown',
				'No cron "daily".',
			),
		) as never,
	)
	const gone = await post({ changes: [change] })
	expect(gone.status).toBe(400)
	expect(gone.data).toEqual({
		ok: false,
		errors: [
			{
				needKey: 'mail',
				target: change.target,
				code: 'trigger_unknown',
				message: 'No cron "daily".',
			},
		],
	})
})
