import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import { loadRepoSourceFilesFromSession } from './repo-kody-execution.ts'
import type { RepoSessionRpc } from './repo-session-rpc.ts'

test('reads files under the requested session source root', async () => {
	const tree = vi.fn<RepoSessionRpc['tree']>(async () => ({
		type: 'directory',
		path: 'src',
		name: 'src',
		size: 0,
		children: [
			{ type: 'file', path: 'src/index.ts', name: 'index.ts', size: 22 },
			{ type: 'file', path: 'src/missing.ts', name: 'missing.ts', size: 0 },
		],
	}))
	const readFile = vi.fn<RepoSessionRpc['readFile']>(async ({ path }) => ({
		path,
		content: path === 'src/index.ts' ? 'export default () => 1' : null,
	}))
	const files = await Effect.runPromise(
		loadRepoSourceFilesFromSession({
			sessionClient: { tree, readFile },
			sessionId: 'session-1',
			userId: 'user-1',
			sourceRoot: 'src',
		}),
	)
	expect(tree).toHaveBeenCalledExactlyOnceWith({
		sessionId: 'session-1',
		userId: 'user-1',
		path: 'src',
	})
	expect(readFile).toHaveBeenCalledTimes(2)
	expect(files).toEqual({ 'index.ts': 'export default () => 1' })
})
