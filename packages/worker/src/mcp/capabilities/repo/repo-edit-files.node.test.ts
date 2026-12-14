import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'

const mocks = vi.hoisted(() => ({
	repoSessionRpc: vi.fn(),
}))

vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: (...args: Array<unknown>) => mocks.repoSessionRpc(...args),
}))

vi.mock('./authorize-repo-session-package.ts', () => ({
	authorizeRepoSessionPackageWrite: async () => undefined,
}))

const { repoEditFilesCapability } = await import('./repo-edit-files.ts')

function createContext() {
	return {
		env: {} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			user: {
				userId: personIdFromStored('user-alice'),
				email: 'alice@example.com',
				displayName: 'Alice',
			},
		}),
	}
}

const deleteMiss =
	'repo session delete edit target "src/index.js" was not found.'
const directoryMiss =
	'repo session write edit target "src" is a directory. Pass a file path (for example src/index.ts), not a folder.'

test('repoEditFiles maps structural delete and move failures to McpCallerError', async () => {
	const applyEdits = vi.fn()
	mocks.repoSessionRpc.mockReturnValue({ applyEdits })
	const run = (
		edits: Parameters<typeof repoEditFilesCapability.handler>[0]['edits'],
	) =>
		repoEditFilesCapability.handler(
			{ session_id: 'session-1', edits },
			createContext(),
		)

	applyEdits.mockRejectedValueOnce(new Error(deleteMiss))
	const deletion = run([{ kind: 'delete', path: 'src/index.js' }])
	await expect(deletion).rejects.toBeInstanceOf(McpCallerError)
	await expect(deletion).rejects.toThrow(deleteMiss)

	const nestedMessage =
		'repo session move edit source "index.ts" was not found.'
	applyEdits.mockRejectedValueOnce(
		new Error('Repo session applyEdits failed', {
			cause: new Error(nestedMessage),
		}),
	)
	const move = run([{ kind: 'move', path: 'index.ts', to: 'src/index.ts' }])
	await expect(move).rejects.toBeInstanceOf(McpCallerError)
	await expect(move).rejects.toThrow(nestedMessage)

	applyEdits.mockRejectedValueOnce(new Error(directoryMiss))
	const write = run([{ kind: 'write', path: 'src', content: 'export {}' }])
	await expect(write).rejects.toBeInstanceOf(McpCallerError)
	await expect(write).rejects.toThrow(directoryMiss)

	const boom = new Error('Durable Object storage unavailable')
	applyEdits.mockRejectedValueOnce(boom)
	await expect(run([{ kind: 'delete', path: 'src/index.js' }])).rejects.toBe(
		boom,
	)
})
