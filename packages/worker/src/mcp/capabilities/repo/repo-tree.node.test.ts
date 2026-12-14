import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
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
	authorizeRepoSessionPackageRead: async () => undefined,
}))

const { repoTreeCapability } = await import('./repo-tree.ts')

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

test('repoTree maps missing-path ENOENT to McpCallerError and summarizes existing trees', async () => {
	const missing = vi.fn()
	mocks.repoSessionRpc.mockReturnValue({ tree: missing })
	const run = (path: string) =>
		repoTreeCapability.handler(
			{ session_id: 'session-1', path },
			createContext(),
		)
	const enoent = Object.assign(
		new Error('ENOENT: no such file or directory: /session/docs'),
		{ code: 'ENOENT' },
	)
	missing.mockRejectedValueOnce(enoent)
	await expect(run('docs')).rejects.toBeInstanceOf(McpCallerError)
	expect(missing).toHaveBeenCalledWith({
		sessionId: 'session-1',
		userId: ownerIdFromStored('user-alice'),
		path: 'docs',
		maxDepth: undefined,
	})
	missing.mockRejectedValueOnce(
		new Error('Repository tree RPC failed.', { cause: enoent }),
	)
	const nested = run('docs')
	await expect(nested).rejects.toBeInstanceOf(McpCallerError)
	await expect(nested).rejects.toThrow(
		'Path "docs" was not found in the repo session workspace.',
	)
	const unknown = new Error('Repo session "session-1" was not found.')
	missing.mockRejectedValueOnce(unknown)
	await expect(run('docs')).rejects.toBe(unknown)

	const tree = vi.fn().mockResolvedValue({
		path: '',
		name: 'session',
		type: 'directory',
		size: 0,
		children: [
			{
				path: 'README.md',
				name: 'README.md',
				type: 'file',
				size: 12,
			},
			{
				path: 'src',
				name: 'src',
				type: 'directory',
				size: 0,
				children: [
					{
						path: 'src/index.ts',
						name: 'index.ts',
						type: 'file',
						size: 40,
					},
				],
			},
		],
	})
	mocks.repoSessionRpc.mockReturnValue({ tree })

	await expect(
		repoTreeCapability.handler({ session_id: 'session-1' }, createContext()),
	).resolves.toEqual({
		path: '',
		files: 2,
		directories: 2,
		symlinks: 0,
		total_bytes: 52,
		max_depth: 2,
	})
})
