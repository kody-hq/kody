import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'
import { buildRepoApplyPatchParseCallerMessage } from '#worker/repo/repo-session-caller-error.ts'

const mocks = vi.hoisted(() => ({
	repoSessionRpc: vi.fn(),
}))

vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: (...args: Array<unknown>) => mocks.repoSessionRpc(...args),
}))

vi.mock('./authorize-repo-session-package.ts', () => ({
	authorizeRepoSessionPackageWrite: async () => undefined,
}))

const { repoApplyPatchCapability } = await import('./repo-apply-patch.ts')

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

const malformedHunk = buildRepoApplyPatchParseCallerMessage(
	'Hunk at line 4 contained invalid line @@ -8,8 +8,8 @@',
)
const uncleanApply = 'git apply patch did not apply cleanly to src/index.ts.'
const emptyPatch = 'git apply patch did not contain any file changes.'

test('repoApplyPatch maps malformed, unclean, and empty patch failures to McpCallerError', async () => {
	const applyPatch = vi.fn()
	mocks.repoSessionRpc.mockReturnValue({ applyPatch })
	const run = () =>
		repoApplyPatchCapability.handler(
			{ session_id: 'session-1', patch: 'not a unified diff' },
			createContext(),
		)
	async function expectCallerError(
		message: string,
		cause = new Error(message),
	) {
		applyPatch.mockRejectedValueOnce(cause)
		const failure = run()
		await expect(failure).rejects.toBeInstanceOf(McpCallerError)
		await expect(failure).rejects.toThrow(message)
	}
	await expectCallerError(malformedHunk)
	await expectCallerError(
		uncleanApply,
		new Error('Repo session applyPatch failed', {
			cause: new Error(uncleanApply),
		}),
	)
	await expectCallerError(emptyPatch)
	await expectCallerError(
		'Hunk at line 4 contained invalid line @@ -8,8 +8,8 @@',
	)
	await expectCallerError(
		'repo session apply patch target "src" is a directory. Pass a file path (for example src/index.ts), not a folder.',
	)
	const boom = new Error('Durable Object storage unavailable')
	applyPatch.mockRejectedValueOnce(boom)
	await expect(run()).rejects.toBe(boom)
})
