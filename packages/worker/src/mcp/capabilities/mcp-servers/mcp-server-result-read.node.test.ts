import type * as PackageAccessModule from '#worker/mcp-client/package-access.ts'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	runWithCurrentSecretAuthority,
	runWithSecretAuthorityScope,
} from '#mcp/secrets/secret-authority.ts'
import { McpServerPackageAccessDeniedError } from '#worker/mcp-client/package-access.ts'
import { personalOrgAccessD1 } from '#worker/test-support/org-binding-query.ts'

const mocks = vi.hoisted(() => ({
	readResult: vi.fn(),
	assertCanUseMcpServer: vi.fn(),
	setting: { id: 'server-mail', name: 'mail', enabled: true },
}))

vi.mock('#worker/mcp-client/hub-client.ts', () => ({
	callMcpServerTool: vi.fn(),
	readMcpServerToolResult: (input: unknown) => mocks.readResult(input),
}))

vi.mock('#worker/mcp-client/package-access.ts', async () => {
	const actual = await vi.importActual<typeof PackageAccessModule>(
		'#worker/mcp-client/package-access.ts',
	)
	return {
		...actual,
		assertCanUseMcpServer: (...args: Array<unknown>) =>
			mocks.assertCanUseMcpServer(...args),
	}
})

vi.mock('./shared.ts', () => ({
	resolveMcpServerSetting: async () => mocks.setting,
}))

const { mcpServerResultReadCapability } =
	await import('./mcp-server-result-read.ts')

const handle = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff'
const slice = {
	text: '{"a"',
	offset: 0,
	nextOffset: 4,
	totalChars: 8,
	bytes: 8,
	expiresAt: 1,
}

function ctx() {
	return {
		env: {
			APP_DB: personalOrgAccessD1(),
			SENTRY_ENVIRONMENT: 'test',
		} as unknown as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored('user-alice'),
				email: 'alice@example.com',
				displayName: 'Alice',
			},
			storageContext: {
				sessionId: null,
				appId: null,
				packageId: null,
				storageId: null,
			},
		}),
	}
}

test('reads through the credential door scoped to the server and calling package', async () => {
	mocks.assertCanUseMcpServer.mockResolvedValue(undefined)
	mocks.readResult.mockResolvedValue(slice)
	await expect(
		mcpServerResultReadCapability.handler(
			{ server: 'mail', handle, offset: 0, length: 4 },
			ctx(),
		),
	).resolves.toEqual(slice)
	expect(mocks.readResult).toHaveBeenLastCalledWith(
		expect.objectContaining({
			serverId: 'server-mail',
			packageId: null,
			handle,
			offset: 0,
			length: 4,
		}),
	)

	await runWithSecretAuthorityScope(new Set(['pkg-mail']), async () => {
		await runWithCurrentSecretAuthority('pkg-mail', async () => {
			await mcpServerResultReadCapability.handler(
				{ server: 'mail', handle, offset: 4, length: 4 },
				ctx(),
			)
		})
	})
	expect(mocks.readResult).toHaveBeenLastCalledWith(
		expect.objectContaining({ packageId: 'pkg-mail' }),
	)
})

test('package restrictions and disabled servers deny before any stored data is read', async () => {
	mocks.readResult.mockClear()
	mocks.assertCanUseMcpServer.mockRejectedValueOnce(
		new McpServerPackageAccessDeniedError('limited to specific packages'),
	)
	await expect(
		mcpServerResultReadCapability.handler(
			{ server: 'mail', handle, offset: 0, length: 4 },
			ctx(),
		),
	).rejects.toBeInstanceOf(McpServerPackageAccessDeniedError)

	mocks.setting.enabled = false
	await expect(
		mcpServerResultReadCapability.handler(
			{ server: 'mail', handle, offset: 0, length: 4 },
			ctx(),
		),
	).rejects.toThrow(/disabled/)
	mocks.setting.enabled = true
	expect(mocks.readResult).not.toHaveBeenCalled()
})

test('a missing or expired handle is a caller error', async () => {
	mocks.assertCanUseMcpServer.mockResolvedValue(undefined)
	mocks.readResult.mockRejectedValueOnce(
		new Error(
			'MCP result handle is unavailable, expired, or belongs to another server/package.',
		),
	)
	await expect(
		mcpServerResultReadCapability.handler(
			{ server: 'mail', handle, offset: 0, length: 4 },
			ctx(),
		),
	).rejects.toBeInstanceOf(McpCallerError)
})
