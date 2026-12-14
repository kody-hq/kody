import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import {
	buildRepoSearchEmptyPatternCallerMessage,
	buildRepoSearchInvalidRegexCallerMessage,
} from '#worker/repo/repo-session-caller-error.ts'

const mocks = vi.hoisted(() => ({
	repoSessionRpc: vi.fn(),
}))

vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: (...args: Array<unknown>) => mocks.repoSessionRpc(...args),
}))

vi.mock('./authorize-repo-session-package.ts', () => ({
	authorizeRepoSessionPackageRead: async () => undefined,
}))

const { repoSearchCapability } = await import('./repo-search.ts')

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

test('repoSearch trims a pattern and rejects blanks and placeholder sessions before RPC', async () => {
	const search = vi.fn().mockResolvedValue({
		files: [],
		totalFiles: 0,
		totalMatches: 0,
		outputMode: 'content',
		truncated: false,
	})
	mocks.repoSessionRpc.mockReturnValue({ search })
	const run = (pattern: string, session_id = 'session-1') =>
		repoSearchCapability.handler({ session_id, pattern }, createContext())
	for (const session of ['none', 'None', 'null', 'undefined', 'n/a']) {
		await expect(run('hello', session)).rejects.toBeInstanceOf(McpCallerError)
	}
	await expect(run('  ')).rejects.toThrow(/pattern/)
	expect(mocks.repoSessionRpc).not.toHaveBeenCalled()
	await run('  hello  ', 'de72ddd6-e277-4f69-a5db-3d6ece06ca6b')
	expect(search).toHaveBeenCalledWith(
		expect.objectContaining({ pattern: 'hello' }),
	)
})

test('repoSearch recognizes nested regex and legacy blank-pattern failures and rethrows platform errors', async () => {
	const search = vi.fn()
	mocks.repoSessionRpc.mockReturnValue({ search })
	const run = () =>
		repoSearchCapability.handler(
			{ session_id: 'session-1', pattern: '(?i)foo', mode: 'regex' },
			createContext(),
		)
	const message = buildRepoSearchInvalidRegexCallerMessage(
		'Invalid regular expression: /(?i)foo/: Invalid group',
	)
	search.mockRejectedValueOnce(
		new Error('Repo session search failed', { cause: new Error(message) }),
	)
	const nested = run()
	await expect(nested).rejects.toBeInstanceOf(McpCallerError)
	await expect(nested).rejects.toThrow(message)
	search.mockRejectedValueOnce(
		new Error(buildRepoSearchEmptyPatternCallerMessage()),
	)
	await expect(run()).rejects.toBeInstanceOf(McpCallerError)
	search.mockRejectedValueOnce(
		new Error('repoSearch requires a non-empty pattern.'),
	)
	await expect(run()).rejects.toBeInstanceOf(McpCallerError)
	const boom = new Error('Durable Object storage unavailable')
	search.mockRejectedValueOnce(boom)
	await expect(run()).rejects.toBe(boom)
})
