import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import type * as FacetNames from '#mcp/app-runner-facet-names.ts'

const mockModule = vi.hoisted(() => ({
	buildPackageAppWorker: vi.fn(),
	createMcpCallerContext: vi.fn(),
	buildFacetName: vi.fn<typeof FacetNames.buildFacetName>(
		(value) => value?.trim() || 'main',
	),
	getSavedPackageById: vi.fn(),
	getEntitySourceById: vi.fn(),
	loadPackageSourceBySourceId: vi.fn(),
	loadPackageAppRunsAs: vi.fn(),
	isPersonalOrg: vi.fn(),
}))

vi.mock('#worker/orgs/is-personal-org.ts', () => ({
	isPersonalOrg: (...args: Array<unknown>) =>
		effectFromMock(mockModule.isPersonalOrg(...args)),
}))

vi.mock('./package-app-authority.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('./package-app-authority.ts')>()),
	loadPackageAppRunsAs: (...args: Array<unknown>) =>
		Effect.sync(() => mockModule.loadPackageAppRunsAs(...args)),
}))

vi.mock('#mcp/context.ts', () => ({
	createMcpCallerContext: (...args: Array<unknown>) =>
		mockModule.createMcpCallerContext(...args),
}))

vi.mock('#mcp/app-runner-facet-names.ts', () => ({
	buildFacetName: (...args: Parameters<typeof FacetNames.buildFacetName>) =>
		mockModule.buildFacetName(...args),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		effectFromMock(mockModule.getSavedPackageById(...args)),
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		effectFromMock(mockModule.getEntitySourceById(...args)),
}))

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageSourceBySourceId: (...args: Array<unknown>) =>
		effectFromMock(mockModule.loadPackageSourceBySourceId(...args)),
	loadServingPackageSourceBySourceId: (...args: Array<unknown>) =>
		effectFromMock(mockModule.loadPackageSourceBySourceId(...args)),
}))

vi.mock('./package-app.ts', () => ({
	buildPackageAppWorker: (...args: Array<unknown>) =>
		Effect.sync(() => mockModule.buildPackageAppWorker(...args)),
}))

const { resolvePackageAppWorkerBuildInput, resolvePackageAppWorkerCacheKey } =
	await import('./realtime-session.ts')

beforeEach(() => {
	mockModule.loadPackageAppRunsAs.mockReturnValue(
		Effect.succeed({
			status: 'ready',
			personId: 'person-1',
			role: 'member',
		}),
	)
})

const binding = {
	userId: ownerIdFromStored('user-1'),
	packageId: 'package-1',
	kodyId: 'example',
	sourceId: 'source-1',
	baseUrl: 'https://example.com',
}

test('resolvePackageAppWorkerCacheKey encodes binding identity and published commit state', async () => {
	const env = {
		APP_DB: {} as D1Database,
	} as Env

	mockModule.isPersonalOrg.mockReturnValue(Effect.succeed(false))
	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockReturnValue(
		Effect.succeed({
			id: 'source-1',
			user_id: ownerIdFromStored('user-1'),
			entity_kind: 'package',
			entity_id: 'package-1',
			repo_id: 'repo-1',
			published_commit: 'commit-2',
			indexed_commit: 'commit-2',
			manifest_path: 'package.json',
			source_root: '/',
			created_at: '2026-04-20T00:00:00.000Z',
			updated_at: '2026-04-20T00:00:00.000Z',
		}),
	)

	const publishedCommitCacheKey = await runEdge(
		resolvePackageAppWorkerCacheKey({
			env,
			binding,
		}),
	)

	expect(publishedCommitCacheKey).toBe(
		JSON.stringify([
			false,
			'person-1',
			'member',
			'user-1',
			'package-1',
			'source-1',
			'https://example.com',
			'commit-2',
		]),
	)
	expect(mockModule.getEntitySourceById).toHaveBeenCalledWith({}, 'source-1')

	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockReturnValue(
		Effect.succeed({
			id: 'source-1',
			user_id: ownerIdFromStored('user-1'),
			entity_kind: 'package',
			entity_id: 'package-1',
			repo_id: 'repo-1',
			published_commit: null,
			indexed_commit: null,
			manifest_path: 'package.json',
			source_root: '/',
			created_at: '2026-04-20T00:00:00.000Z',
			updated_at: '2026-04-20T00:00:00.000Z',
		}),
	)

	const unpublishedCacheKey = await runEdge(
		resolvePackageAppWorkerCacheKey({
			env,
			binding,
		}),
	)

	expect(unpublishedCacheKey).toBe(
		JSON.stringify([
			false,
			'person-1',
			'member',
			'user-1',
			'package-1',
			'source-1',
			'https://example.com',
			null,
		]),
	)
})

test('resolvePackageAppWorkerCacheKey keys a held app on the commit everyone runs', async () => {
	mockModule.isPersonalOrg.mockReturnValue(Effect.succeed(false))
	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockReturnValue(
		Effect.succeed({
			id: 'source-1',
			user_id: ownerIdFromStored('user-1'),
			entity_kind: 'package',
			entity_id: 'package-1',
			repo_id: 'repo-1',
			published_commit: 'held-commit',
			serving_commit: 'served-commit',
			held_commit: 'held-commit',
			manifest_path: 'package.json',
			source_root: '/',
		}),
	)

	const cacheKey = await runEdge(
		resolvePackageAppWorkerCacheKey({
			env: { APP_DB: {} as D1Database } as Env,
			binding,
		}),
	)

	expect(cacheKey).toBe(
		JSON.stringify([
			false,
			'person-1',
			'member',
			'user-1',
			'package-1',
			'source-1',
			'https://example.com',
			'served-commit',
		]),
	)
})

test('resolvePackageAppWorkerCacheKey changes with the runs-as person and their role, and refuses with nobody to run as', async () => {
	mockModule.isPersonalOrg.mockReturnValue(Effect.succeed(false))
	mockModule.getEntitySourceById.mockReset()
	mockModule.getEntitySourceById.mockReturnValue(
		Effect.succeed({
			id: 'source-1',
			user_id: ownerIdFromStored('user-1'),
			published_commit: 'commit-2',
		}),
	)
	const resolve = () =>
		runEdge(
			resolvePackageAppWorkerCacheKey({
				env: { APP_DB: {} as D1Database } as Env,
				binding,
			}),
		)
	const asMember = await resolve()

	mockModule.loadPackageAppRunsAs.mockReturnValue(
		Effect.succeed({
			status: 'ready',
			personId: 'person-1',
			role: 'admin',
		}),
	)
	const asAdmin = await resolve()
	mockModule.loadPackageAppRunsAs.mockReturnValue(
		Effect.succeed({
			status: 'ready',
			personId: 'person-2',
			role: 'admin',
		}),
	)
	const asOther = await resolve()
	// A personal org that becomes a team org must rebuild, or its hooks keep
	// the former owner as their visitor.
	mockModule.isPersonalOrg.mockReturnValue(Effect.succeed(true))
	const asPersonalOrg = await resolve()
	mockModule.isPersonalOrg.mockReturnValue(Effect.succeed(false))
	expect(new Set([asMember, asAdmin, asOther, asPersonalOrg]).size).toBe(4)
	expect(mockModule.loadPackageAppRunsAs).toHaveBeenCalledWith(
		expect.objectContaining({
			scope: { orgId: 'user-1', packageId: 'package-1' },
		}),
	)

	mockModule.loadPackageAppRunsAs.mockReturnValue(
		Effect.succeed({
			status: 'unavailable',
			reason: 'person-unavailable',
		}),
	)
	await expect(resolve()).rejects.toMatchObject({
		name: 'PackageAppRunsAsUnavailableError',
		reason: 'person-unavailable',
	})
})

async function hookCallerContextFor(personalOrg: boolean) {
	mockModule.isPersonalOrg.mockReturnValue(Effect.succeed(personalOrg))
	mockModule.loadPackageAppRunsAs.mockReturnValue(
		Effect.succeed({
			status: 'ready',
			personId: 'person-1',
			role: 'admin',
			email: 'person@example.com',
			username: 'person',
			displayName: 'Person',
			request: { org: { slug: 'acme' } },
		}),
	)
	mockModule.getSavedPackageById.mockReturnValue(
		Effect.succeed({
			id: 'package-1',
			kodyId: 'example',
			name: '@acme/example',
			sourceId: 'source-1',
			hasApp: true,
		}),
	)
	mockModule.loadPackageSourceBySourceId.mockReturnValue(
		Effect.succeed({
			source: {
				published_commit: 'commit-2',
				manifest_path: 'package.json',
				source_root: '/',
			},
			files: {},
		}),
	)
	mockModule.createMcpCallerContext.mockReset()
	const buildInput = await runEdge(
		resolvePackageAppWorkerBuildInput({
			env: { APP_DB: {} as D1Database } as Env,
			binding,
		}),
	)
	return {
		buildInput,
		callerContext: mockModule.createMcpCallerContext.mock.calls[0]?.[0],
	}
}

test('a team-org hook carries no visitor, so it cannot act with the runs-as person identity or consent', async () => {
	const { callerContext, buildInput } = await hookCallerContextFor(false)

	expect(callerContext.user).toBeNull()
	expect(callerContext).not.toHaveProperty('orgBinding')
	expect(buildInput.runtime.servingUsername).toBe('acme')
})

test('a personal-org hook still carries its one person as the visitor', async () => {
	const { callerContext, buildInput } = await hookCallerContextFor(true)

	expect(buildInput.runtime).not.toHaveProperty('servingUsername')
	expect(callerContext.user).toMatchObject({ userId: 'person-1' })
	expect(callerContext.orgBinding).toEqual({
		org: { id: 'user-1', slug: 'acme' },
		role: 'admin',
	})
})

function effectFromMock(value: unknown): Effect.Effect<unknown, unknown> {
	return Effect.isEffect(value)
		? (value as Effect.Effect<unknown, unknown>)
		: Effect.tryPromise({
				try: async () => await value,
				catch: (error) => error,
			})
}
