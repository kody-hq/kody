import { expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { createMemoryKvNamespace } from '#worker/test-support/memory-kv.ts'
import { createDurableObjectState } from '#worker/test-support/repo-session-do.ts'
import { RepoSession } from './repo-session-do.ts'
import { cloneExternalPublishWorkspace } from './external-publish-clone.ts'

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<object>()),
	DurableObject: class {
		protected readonly ctx: DurableObjectState
		protected readonly env: Env

		constructor(ctx: DurableObjectState, env: Env) {
			this.ctx = ctx
			this.env = env
		}
	},
}))
vi.mock('./external-publish-clone.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	cloneExternalPublishWorkspace: vi.fn(),
}))

const demoPackageJson =
	'{"name":"@kody/demo","kody":{"id":"demo","description":"Demo"}}'

test('external publish reads the pinned native tree, checks the exact branch tip and never clones on failure', async () => {
	const { loadStagedPublishWorkFiles } = await import('./publish-work.ts')
	const { kv } = createMemoryKvNamespace()
	const userId = ownerIdFromStored('user-1')
	const head = '1'.repeat(40)
	const commit = '2'.repeat(40)
	const previousCommit = '3'.repeat(40)
	const files = [
		{ path: '.kodyignore', content: 'art/\n' },
		{ path: 'package.json', content: demoPackageJson },
	]
	const entries = files.map(({ path }) => ({
		name: path,
		hash: path,
		type: 'blob' as const,
		mode: '100644',
	}))
	const objects = {
		readCommit: vi.fn(async (hash: string) => ({
			hash,
			treeHash: 'root',
			parents: [previousCommit],
		})),
		readTree: vi.fn(
			async (hash: string): Promise<Array<ArtifactsTreeEntry> | null> => {
				if (hash === 'art') {
					return [
						{ name: 'big.png', hash: 'big', type: 'blob', mode: '100644' },
					]
				}
				expect(hash).toBe('root')
				return [
					...entries,
					{ name: 'art', hash: 'art', type: 'tree', mode: '040000' },
				]
			},
		),
		readBlob: vi.fn(
			async (hash: string) =>
				new Blob([files.find((file) => file.path === hash)!.content]),
		),
		[Symbol.dispose]: vi.fn(),
	}
	const repoHandle = {
		...objects,
		listRefs: vi.fn(async () => ({
			head: { target: 'refs/heads/main', hash: commit },
			refs: [{ name: 'refs/heads/dev', hash: head }],
		})),
		createToken: vi.fn(),
	}
	const env = {
		BUNDLE_ARTIFACTS_KV: kv,
		ARTIFACTS: { create: vi.fn(), get: async () => repoHandle },
	} as unknown as Env
	const repo = new RepoSession(createDurableObjectState(), env)
	const request = {
		source: {
			id: 'source-1',
			user_id: userId,
			entity_id: 'package-1',
			entity_kind: 'package' as const,
			repo_id: 'repo',
			manifest_path: 'package.json',
			source_root: '/',
			published_commit: previousCommit,
			indexed_commit: null,
			last_external_check_at: null,
			external_check_until: null,
			created_at: '',
			updated_at: '',
		},
		userId,
		commit,
		branch: 'dev',
		previousCommit,
		expectedHead: head,
	}
	await expect(
		repo.runIsolatedExternalRefClone({ ...request, expectedHead: commit }),
	).rejects.toThrow('Artifacts HEAD moved')
	expect(objects.readCommit).not.toHaveBeenCalled()
	const result = await repo.runIsolatedExternalRefClone(request)
	expect(result).toMatchObject({ headCommit: head, isFastForward: true })
	expect(objects.readCommit).toHaveBeenCalledExactlyOnceWith(commit)
	expect(objects.readTree.mock.calls).toEqual([['root'], ['root'], ['art']])
	expect(objects.readBlob).toHaveBeenCalledTimes(2)
	expect(
		await loadStagedPublishWorkFiles({ kv, stagingKey: result.stagingKey }),
	).toEqual({
		files: { '.kodyignore': 'art/\n', 'package.json': demoPackageJson },
		kodyIgnoredDeclarationFiles: [],
	})
	objects.readTree.mockRejectedValueOnce(new Error('tree unavailable'))
	await expect(repo.runIsolatedExternalRefClone(request)).rejects.toThrow(
		'tree unavailable',
	)
	expect(repoHandle.listRefs).toHaveBeenCalledWith({
		prefix: 'refs/heads/dev',
		limit: 1,
	})
	expect(repoHandle.createToken).not.toHaveBeenCalled()
	expect(cloneExternalPublishWorkspace).not.toHaveBeenCalled()
	expect(objects[Symbol.dispose]).toHaveBeenCalledTimes(3)

	const treeReads = objects.readTree.mock.calls.length
	objects.readTree.mockResolvedValue(null)
	await expect(repo.runIsolatedExternalRefClone(request)).rejects.toThrow(
		new Error(
			'Artifacts returned an incomplete or inconsistent Git tree. reason=missing_page recursive=false depth=0 continuation=false',
		),
	)
	expect(objects.readTree).toHaveBeenCalledTimes(treeReads + 3)
	expect(repoHandle.createToken).not.toHaveBeenCalled()
	expect(cloneExternalPublishWorkspace).not.toHaveBeenCalled()
})
