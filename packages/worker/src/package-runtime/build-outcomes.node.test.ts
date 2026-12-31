import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { createMcpCallerContext } from '#mcp/context.ts'
import { RepoChecksPlatformError } from '#worker/repo/repo-checks-failed-error.ts'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: async () => ({
		id: 'pkg',
		name: 'demo',
		sourceId: 'src',
	}),
}))
vi.mock('#worker/package-registry/package-owner.ts', () => ({
	resolvePackageOwnerContext: async () => ({
		ownerUserId: 'user',
		ownerScope: 'demo',
	}),
}))
vi.mock('#mcp/capabilities/packages/resolve-package-source.ts', () => ({
	resolveOwnedPackageSource: async () => ({
		packageId: 'pkg',
		userId: 'user',
		kodyId: 'demo',
		name: 'demo',
		source: {
			id: 'src',
			repo_id: 'repo',
			source_root: '.',
			manifest_path: 'package.json',
		},
	}),
}))
vi.mock('#worker/repo/artifacts.ts', () => ({
	resolveArtifactSourceHead: async () => ({
		commit: 'b'.repeat(40),
		branch: 'main',
	}),
}))
vi.mock('#worker/publish-offload/context-dispatch.ts', () => ({
	dispatchContextPublishBuild: dispatch,
}))
vi.mock('#worker/publish-offload/store.ts', () => ({
	purgeExpiredPublishBuilds: async () => {},
	createPublishBuild: async () => ({
		buildId: 'build-1',
		ticket: 'ticket',
		expiresAt: '2027-01-01T12:00:00Z',
	}),
}))

const { publishBuildCreateCapability } =
	await import('#mcp/capabilities/packages/publish-build-create.ts')
const { runCommitCheck } = await import('./build-commit-check.ts')

function setup() {
	const callerContext = createMcpCallerContext({
		source: { kind: 'mcp-oauth' },
		baseUrl: 'https://kody.test',
		user: {
			userId: personIdFromStored('user'),
			displayName: 'user',
			email: 'user@example.com',
		},
	})
	const checkExternalRef = vi.fn()
	const put = vi.fn()
	const updateBuildUpload = vi
		.fn()
		.mockResolvedValueOnce(false)
		.mockResolvedValue(true)
	const env = {
		APP_DB: {},
		REPO_SESSION_BLOBS: { put },
		REPO_SESSION: { idFromName: () => ({}), get: () => ({ checkExternalRef }) },
		RUN_LOG: {
			idFromName: () => ({}),
			get: () => ({
				updateBuildUpload,
				setWorkflowProjectionProgress: async () => ({ ok: true }),
			}),
		},
	} as unknown as Env
	return {
		put,
		updateBuildUpload,
		checkExternalRef,
		check: () =>
			runCommitCheck(env, callerContext.request!, 'run', {
				packageId: 'pkg',
				sourceId: 'src',
				commit: 'b'.repeat(40),
			}),
		build: (assetsOnly = false) =>
			publishBuildCreateCapability.handler(
				{ origin: 'context', package_id: 'pkg', assets_only: assetsOnly },
				{ env, callerContext },
			),
	}
}

test('a platform failure is retried instead of saving a package diagnostic', async () => {
	const { checkExternalRef, check, put } = setup()
	const result = {
		kind: 'typecheck',
		ok: false,
		message: 'Check staging expired.',
	}
	checkExternalRef.mockResolvedValueOnce({
		ok: false,
		results: [{ ...result, failureOrigin: 'platform' }],
	})
	await expect(check()).rejects.toBeInstanceOf(RepoChecksPlatformError)
	expect(put).not.toHaveBeenCalled()
	checkExternalRef.mockResolvedValueOnce({
		ok: false,
		results: [{ ...result, message: 'Missing import.' }],
	})
	await expect(check()).resolves.toMatchObject({ ok: false, failed_checks: 1 })
	expect(put).toHaveBeenCalledOnce()
})

test('context success still seals the record after a missing start acknowledgement', async () => {
	const { build, updateBuildUpload } = setup()
	dispatch.mockResolvedValueOnce({ kind: 'context', contextName: 'desktop' })
	await expect(build()).resolves.toMatchObject({ status: 'sealed' })
	expect(updateBuildUpload.mock.calls).toEqual([
		[expect.objectContaining({ type: 'start', id: 'build-1' })],
		[{ type: 'sealed', id: 'build-1' }],
	])
})

test('a throwing context closes the record even if the start acknowledgement was lost', async () => {
	const { build, updateBuildUpload } = setup()
	dispatch.mockRejectedValueOnce(new Error('Context disconnected'))
	await expect(build()).rejects.toThrow('Context disconnected')
	expect(updateBuildUpload).toHaveBeenLastCalledWith({
		type: 'failed',
		id: 'build-1',
	})
})

test('an assets-only upload does not open or close a build record', async () => {
	const { build, updateBuildUpload } = setup()
	dispatch.mockResolvedValueOnce({ kind: 'context', contextName: 'desktop' })
	await expect(build(true)).resolves.toMatchObject({ status: 'sealed' })
	expect(updateBuildUpload).not.toHaveBeenCalled()
})
