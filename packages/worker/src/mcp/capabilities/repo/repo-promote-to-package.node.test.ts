import { runEdge as runCapabilityEffect } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import type * as OrgAuditModule from '#worker/orgs/org-audit.ts'
import type * as PublishedRuntimeArtifactsModule from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { OrgPermission } from '@kody-internal/shared/org-permissions.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import { createMcpCallerContext } from '#mcp/context.ts'

const mockModule = vi.hoisted(() => ({
	resolveOwnedUserRepo: vi.fn(),
	resolveArtifactSourceHead: vi.fn(),
	readArtifactFileAtCommit: vi.fn(),
	getSavedPackageById: vi.fn(),
	resolveSavedPackageRef: vi.fn(),
	insertSavedPackage: vi.fn(),
	assertWithinEntitlement: vi.fn(),
	repoSessionRpc: vi.fn(),
	updateEntitySource: vi.fn(),
	getEntitySourceById: vi.fn(),
	readPublishedSourceSnapshot: vi.fn(),
	upsertSavedPackageVector: vi.fn(),
	refreshSavedPackageProjection: vi.fn(),
	deleteUserRepo: vi.fn(),
	publishCommunityListing: vi.fn(),
}))

vi.mock('./resolve-user-repo.ts', () => ({
	resolveOwnedUserRepo: (...args: Array<unknown>) =>
		mockModule.resolveOwnedUserRepo(...args),
}))

vi.mock('#worker/repo/artifacts.ts', () => ({
	resolveArtifactSourceHead: (...args: Array<unknown>) =>
		mockModule.resolveArtifactSourceHead(...args),
}))

vi.mock('#worker/repo/artifact-file.ts', () => ({
	readArtifactFileAtCommit: (...args: Array<unknown>) =>
		mockModule.readArtifactFileAtCommit(...args),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...args),
	resolveSavedPackageRef: (...args: Array<unknown>) =>
		mockModule.resolveSavedPackageRef(...args),
	insertSavedPackage: (...args: Array<unknown>) =>
		mockModule.insertSavedPackage(...args),
}))

vi.mock('#worker/entitlements/service.ts', () => ({
	assertWithinEntitlement: (...args: Array<unknown>) =>
		mockModule.assertWithinEntitlement(...args),
}))

vi.mock('#worker/repo/repo-session-rpc.ts', () => ({
	repoSessionRpc: (...args: Array<unknown>) =>
		mockModule.repoSessionRpc(...args),
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	updateEntitySource: (...args: Array<unknown>) =>
		mockModule.updateEntitySource(...args),
	getEntitySourceById: (...args: Array<unknown>) =>
		mockModule.getEntitySourceById(...args),
}))

vi.mock(
	'#worker/package-runtime/published-runtime-artifacts.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof PublishedRuntimeArtifactsModule>()),
		readPublishedSourceSnapshot: (...args: Array<unknown>) =>
			mockModule.readPublishedSourceSnapshot(...args),
	}),
)

const auditWriter = { write: vi.fn() }
vi.mock('#worker/orgs/org-audit.ts', async (importOriginal) => ({
	...(await importOriginal<typeof OrgAuditModule>()),
	optionalOrgAuditWriter: () => auditWriter,
}))

vi.mock('#worker/package-registry/vectorize.ts', () => ({
	upsertSavedPackageVector: (...args: Array<unknown>) =>
		mockModule.upsertSavedPackageVector(...args),
}))

vi.mock('#worker/package-registry/service.ts', () => ({
	refreshSavedPackageProjection: (...args: Array<unknown>) =>
		mockModule.refreshSavedPackageProjection(...args),
}))

vi.mock('#worker/repo/user-repos.ts', () => ({
	deleteUserRepo: (...args: Array<unknown>) =>
		mockModule.deleteUserRepo(...args),
}))

vi.mock('#worker/community/service.ts', () => ({
	publishCommunityListing: (...args: Array<unknown>) =>
		mockModule.publishCommunityListing(...args),
}))

const { repoPromoteToPackageCapability } =
	await import('./repo-promote-to-package.ts')

const sessionId = 'repo-promote-source-1-test'

function setup({
	repoIsPrivate = false,
	manifest = {},
	publish = {},
	scopes = null,
}: {
	scopes?: ReadonlyArray<OrgPermission> | null
	repoIsPrivate?: boolean
	manifest?: Record<string, unknown>
	publish?: {
		status?: string
		publishedCommit?: string | null
		message?: string
	}
} = {}) {
	for (const fn of Object.values(mockModule)) fn.mockReset()
	mockModule.resolveOwnedUserRepo.mockReturnValue(
		Effect.succeed({
			userRepo: {
				id: 'repo-1',
				userId: ownerIdFromStored('user-1'),
				name: 'brave-search',
				description: null,
				isPrivate: repoIsPrivate,
				isInternetVisible: false,
				createdAt: '2026-01-01T00:00:00.000Z',
				updatedAt: '2026-01-01T00:00:00.000Z',
			},
			source: {
				id: 'source-1',
				user_id: ownerIdFromStored('user-1'),
				entity_kind: 'repo' as const,
				entity_id: 'repo-1',
				repo_id: 'repo-artifacts-1',
				published_commit: null,
				indexed_commit: null,
				manifest_path: 'package.json',
				source_root: '/',
				last_external_check_at: null,
				external_check_until: null,
				created_at: '2026-01-01T00:00:00.000Z',
				updated_at: '2026-01-01T00:00:00.000Z',
			},
		}),
	)
	mockModule.resolveArtifactSourceHead.mockReturnValue(
		Effect.succeed({
			branch: 'main',
			commit: 'commit-1',
		}),
	)
	mockModule.readArtifactFileAtCommit.mockReturnValue(
		Effect.succeed(
			new TextEncoder().encode(
				JSON.stringify({
					name: '@user/brave-search',
					...manifest,
					exports: { '.': './src/index.ts' },
					kody: {
						id: 'brave-search',
						description: 'Search the web with Brave.',
					},
				}),
			),
		),
	)
	mockModule.getSavedPackageById.mockReturnValue(Effect.succeed(null))
	mockModule.resolveSavedPackageRef.mockReturnValue(Effect.succeed(null))
	mockModule.insertSavedPackage.mockReturnValue(Effect.succeed(undefined))
	mockModule.assertWithinEntitlement.mockReturnValue(Effect.succeed(undefined))
	mockModule.updateEntitySource.mockReturnValue(Effect.succeed(true))
	mockModule.upsertSavedPackageVector.mockReturnValue(Effect.succeed(undefined))
	mockModule.refreshSavedPackageProjection.mockReturnValue(
		Effect.succeed({ record: {} }),
	)
	mockModule.deleteUserRepo.mockReturnValue(Effect.succeed(undefined))
	mockModule.publishCommunityListing.mockReturnValue(
		Effect.succeed({ id: 'listing-1' }),
	)

	const rpc = {
		openSession: vi.fn(async () => ({
			id: sessionId,
			base_commit: 'commit-1',
		})),
		runChecks: vi.fn(async () => ({
			ok: true,
			results: [
				{ kind: 'manifest', ok: true, message: 'Validated package.json.' },
			],
		})),
		publishSession: vi.fn(async () => ({
			status: 'ok',
			sessionId,
			publishedCommit: 'commit-1',
			message: 'Published session to repo-artifacts-1.',
			...publish,
		})),
		discardSession: vi.fn(async () => ({ ok: true, sessionId, deleted: true })),
	}
	mockModule.repoSessionRpc.mockReturnValue(rpc)

	const deleted: Array<Array<unknown>> = []
	const ctx = {
		env: {
			APP_DB: {
				prepare: (sql: string) => ({
					bind: (...values: Array<unknown>) => ({
						run: async () => {
							deleted.push([sql, ...values])
							return { meta: { changes: 1 } }
						},
					}),
				}),
			} as unknown as D1Database,
		} as Env,
		callerContext: createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			user: {
				userId: personIdFromStored('user-1'),
				email: 'user@test.invalid',
				displayName: 'User',
				username: 'user',
			},
			baseUrl: 'https://kody.test',
			scopes,
		}),
	}
	const promote = () =>
		repoPromoteToPackageCapability.handler({ name: 'brave-search' }, ctx)
	return { rpc, deleted, promote }
}

const insertedAs = (isPrivate: 0 | 1) => [
	expect.anything(),
	expect.objectContaining({
		is_private: isPrivate,
		name: '@user/brave-search',
	}),
	null,
	{ stamp: false },
]
const deletedRepo = [
	expect.anything(),
	{ userId: ownerIdFromStored('user-1'), repoId: 'repo-1' },
]

test('repoPromoteToPackage rejects repos without package.json at HEAD', async () => {
	const { promote } = setup()
	mockModule.readArtifactFileAtCommit.mockReturnValueOnce(Effect.succeed(null))
	await expect(runCapabilityEffect(promote())).rejects.toThrow(McpCallerError)
	expect(mockModule.repoSessionRpc).not.toHaveBeenCalled()
})

test('repoPromoteToPackage leaves published_commit unset until publish stores the snapshot', async () => {
	const { rpc, promote } = setup()

	const result = await runCapabilityEffect(promote())

	expect(result).toMatchObject({
		status: 'promoted',
		kody_id: 'brave-search',
		name: '@user/brave-search',
		published_commit: 'commit-1',
	})
	expect(result).not.toHaveProperty('message')
	expect(mockModule.insertSavedPackage).toHaveBeenCalledWith(...insertedAs(0))
	expect(mockModule.insertSavedPackage.mock.calls[0]?.[1]).not.toHaveProperty(
		'kody_id',
	)
	expect(rpc.runChecks).toHaveBeenCalledWith(
		expect.objectContaining({
			userId: ownerIdFromStored('user-1'),
			expectedPackageScope: 'user',
		}),
	)
	// Only publishSession writes the pointer, after the snapshot is stored.
	// A promote that dies before then leaves no published commit behind.
	expect(mockModule.updateEntitySource.mock.calls).toEqual([
		[
			expect.anything(),
			{
				id: 'source-1',
				userId: ownerIdFromStored('user-1'),
				entityKind: 'package',
				entityId: result.package_id,
				manifestPath: 'package.json',
				sourceRoot: '/',
			},
		],
	])
	expect(rpc.publishSession).toHaveBeenCalled()
	expect(mockModule.publishCommunityListing).toHaveBeenCalledWith(
		expect.objectContaining({
			packageId: result.package_id,
			userId: ownerIdFromStored('user-1'),
		}),
	)
	expect(mockModule.deleteUserRepo).toHaveBeenCalledWith(...deletedRepo)
})

test('repoPromoteToPackage hands the promoting credential to the package projection', async () => {
	const { promote } = setup({ scopes: ['package:create', 'package:write'] })

	await runCapabilityEffect(promote())

	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({
			firstPublish: true,
			actorCredential: expect.objectContaining({
				scopes: ['package:create', 'package:write'],
			}),
		}),
	)
})

test('repoPromoteToPackage leaves the first publish audit row to publishSession', async () => {
	const { promote } = setup()

	await runCapabilityEffect(promote())

	// publishSession records the first publish. A second row from the
	// projection refresh would emit `package.created` twice.
	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({ firstPublish: true, audit: null }),
	)
})

async function promoteRecoveredAfterFinalize(
	savedPackageStamp: (insertedAt: string) => string,
) {
	const { rpc, promote } = setup()
	rpc.publishSession.mockRejectedValue(new Error('session bookkeeping failed'))
	mockModule.getEntitySourceById.mockReturnValue(
		Effect.succeed({
			id: 'source-1',
			published_commit: 'commit-1',
		}),
	)
	mockModule.readPublishedSourceSnapshot.mockReturnValue(
		Effect.succeed({ files: {} }),
	)
	mockModule.getSavedPackageById.mockImplementation(() =>
		Effect.sync(() => ({
			updatedAt: savedPackageStamp(
				mockModule.insertSavedPackage.mock.calls[0]?.[1].updated_at,
			),
		})),
	)
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	await runCapabilityEffect(promote())
	consoleError.mockRestore()
}

test('repoPromoteToPackage records the first publish itself when publish threw before its projection refresh', async () => {
	await promoteRecoveredAfterFinalize((insertedAt) => insertedAt)

	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({ firstPublish: true, audit: auditWriter }),
	)
})

test('repoPromoteToPackage writes no second audit row when publish threw after its projection refresh', async () => {
	await promoteRecoveredAfterFinalize(() => '2999-01-01T00:00:00.000Z')

	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({ firstPublish: true, audit: null }),
	)
})

test('repoPromoteToPackage finishes a recovered promote when the saved package stamp cannot be read', async () => {
	const { rpc, promote } = setup()
	rpc.publishSession.mockRejectedValue(new Error('session bookkeeping failed'))
	mockModule.getEntitySourceById.mockReturnValue(
		Effect.succeed({
			id: 'source-1',
			published_commit: 'commit-1',
		}),
	)
	mockModule.readPublishedSourceSnapshot.mockReturnValue(
		Effect.succeed({ files: {} }),
	)
	mockModule.getSavedPackageById.mockReturnValue(
		Effect.fail(new Error('D1 is down')),
	)
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

	await runCapabilityEffect(promote())
	consoleError.mockRestore()

	expect(mockModule.refreshSavedPackageProjection).toHaveBeenCalledWith(
		expect.objectContaining({ firstPublish: true, audit: auditWriter }),
	)
	expect(mockModule.deleteUserRepo).toHaveBeenCalledWith(...deletedRepo)
})

test('repoPromoteToPackage inherits repo visibility, not package.json private', async () => {
	const { promote } = setup({
		repoIsPrivate: true,
		manifest: { private: false },
	})

	await runCapabilityEffect(promote())

	expect(mockModule.insertSavedPackage).toHaveBeenCalledWith(...insertedAs(1))
	expect(mockModule.publishCommunityListing).not.toHaveBeenCalled()
})

test('repoPromoteToPackage rolls back the kind flip when publish reports base_moved', async () => {
	const { rpc, deleted, promote } = setup({
		publish: {
			status: 'base_moved',
			publishedCommit: null,
			message:
				'The source repo has moved since this session opened. Rebase the session before publishing.',
		},
	})

	await expect(runCapabilityEffect(promote())).rejects.toThrow(
		/source repo has moved/,
	)

	expect(mockModule.updateEntitySource.mock.calls).toEqual([
		[
			expect.anything(),
			expect.not.objectContaining({ publishedCommit: expect.anything() }),
		],
		[
			expect.anything(),
			expect.objectContaining({
				id: 'source-1',
				entityKind: 'repo',
				entityId: 'repo-1',
				manifestPath: 'package.json',
				sourceRoot: '/',
				publishedCommit: null,
			}),
		],
	])
	expect(deleted[0]?.[0]).toMatch(/DELETE FROM saved_packages/)
	expect(rpc.discardSession).toHaveBeenCalled()
	expect(mockModule.deleteUserRepo).not.toHaveBeenCalled()
})

test('repoPromoteToPackage still finishes when community listing publish fails', async () => {
	const { promote } = setup()
	mockModule.publishCommunityListing.mockReturnValue(
		Effect.fail(new Error('listing failed')),
	)

	const result = await runCapabilityEffect(promote())

	expect(result).toMatchObject({
		status: 'promoted',
		kody_id: 'brave-search',
		published_commit: 'commit-1',
	})
	expect(result.message).toContain('listing failed')
	expect(result.message).toContain('communityPublish')
	expect(result.message).toContain(result.package_id)
	expect(mockModule.deleteUserRepo).toHaveBeenCalledWith(...deletedRepo)
})
