import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, test, vi } from 'vitest'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	bindBuildProvider,
	listBuildProviderBindings,
	requireBuildProviderOwner,
	reviewBuildProvider,
	unbindBuildProvider,
} from './build-provider-admin.ts'

const mocks = vi.hoisted(() => ({
	manifest: vi.fn(),
	owner: vi.fn(),
	flag: vi.fn(),
	audit: vi.fn(),
}))
vi.mock('#worker/package-registry/source.ts', () => ({
	loadServingPackageManifestBySourceId: mocks.manifest,
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: async (
		_db: unknown,
		{ packageId }: { packageId: string },
	) =>
		packageId === 'missing' ? null : { id: packageId, sourceId: packageId },
}))
vi.mock('#worker/authorization/authorize.ts', () => ({
	isAuthorizedOwner: mocks.owner,
	isLivePersonRequest: () => true,
}))
vi.mock('./flag.ts', () => ({ buildProvidersEnabled: mocks.flag }))
vi.mock('#worker/orgs/org-audit.ts', () => ({
	async runAppDbBatchWithOrgAudit(input: {
		statements: Array<{ run(): Promise<{ meta?: { changes?: number } }> }>
		event: unknown
		onlyIfChanged?: boolean
	}) {
		let changes = 0
		for (const statement of input.statements)
			changes += (await statement.run()).meta?.changes ?? 0
		if (!input.onlyIfChanged || changes > 0) mocks.audit(input.event)
		return { changed: changes > 0 }
	},
}))

const orgId = 'org' as OwnerId
const audit = {} as OrgAuditWriter
let env: Env

function bind(
	overrides: Partial<Parameters<typeof bindBuildProvider>[0]> = {},
) {
	return bindBuildProvider({
		env,
		baseUrl: 'https://kody.test',
		audit,
		orgId,
		personId: 'owner',
		providerPackageId: 'provider',
		providerCommit: 'abc123',
		targetPackageId: '',
		priority: 0,
		approveExecutableBuilds: true,
		...overrides,
	})
}

beforeEach(() => {
	vi.clearAllMocks()
	const db = new DatabaseSync(':memory:')
	for (const migration of [
		'0247-publish-builds',
		'0289-publish-build-documents-in-r2',
		'0467-build-provider-bindings',
	])
		db.exec(
			readFileSync(
				new URL(`../../migrations/${migration}.sql`, import.meta.url),
				'utf8',
			),
		)
	env = { APP_DB: createD1FromSqlite(db) } as Env
	mocks.owner.mockResolvedValue(true)
	mocks.flag.mockResolvedValue(true)
	mocks.manifest.mockResolvedValue({
		source: { published_commit: 'abc123' },
		manifest: {
			kody: { buildProvider: { id: 'ci', version: 1 } },
			exports: { './buildProvider': './build.ts', './canBuild': './can.ts' },
		},
	})
})

const request = {
	org: { id: orgId },
	actor: { userId: 'owner' },
	credential: { kind: 'session' },
	attribution: { kind: 'user' },
} as never

test('only an owner with build-providers on can manage providers', async () => {
	await expect(requireBuildProviderOwner({ env, request })).resolves.toEqual({
		orgId,
		personId: 'owner',
		request,
	})
	mocks.flag.mockResolvedValueOnce(false)
	await expect(requireBuildProviderOwner({ env, request })).rejects.toThrow(
		'Build providers are disabled.',
	)
	mocks.owner.mockResolvedValueOnce(false)
	await expect(requireBuildProviderOwner({ env, request })).rejects.toThrow(
		'Only a signed-in org owner',
	)
	await expect(
		requireBuildProviderOwner({ env, request: null }),
	).rejects.toThrow('Only a signed-in org owner')
})

test('review returns the commit the owner must approve', async () => {
	await expect(
		reviewBuildProvider({
			env,
			baseUrl: 'https://kody.test',
			orgId,
			providerPackageId: 'provider',
		}),
	).resolves.toEqual({
		providerId: 'ci',
		commit: 'abc123',
		version: 1,
		canProbe: true,
	})
})

test('bind, list and unbind an org default and an app override', async () => {
	await bind()
	await bind({ targetPackageId: 'site', priority: 2 })
	expect(mocks.audit).toHaveBeenCalledTimes(2)
	expect(await listBuildProviderBindings(env.APP_DB, orgId)).toMatchObject([
		{ target_package_id: '', priority: 0, provider_id: 'ci' },
		{ target_package_id: 'site', priority: 2, provider_commit: 'abc123' },
	])

	await expect(
		unbindBuildProvider({
			db: env.APP_DB,
			audit,
			orgId,
			targetPackageId: 'site',
			priority: null,
		}),
	).resolves.toEqual({ removed: true })
	await expect(
		unbindBuildProvider({
			db: env.APP_DB,
			audit,
			orgId,
			targetPackageId: 'site',
			priority: null,
		}),
	).resolves.toEqual({ removed: false })
	expect(mocks.audit).toHaveBeenCalledTimes(3)
	expect(await listBuildProviderBindings(env.APP_DB, orgId)).toHaveLength(1)
})

test('bind refuses a stale commit, the provider itself, or a missing app', async () => {
	await expect(bind({ providerCommit: 'old' })).rejects.toThrow(
		'Review the currently published provider commit',
	)
	await expect(bind({ targetPackageId: 'provider' })).rejects.toThrow(
		'Choose another app in this org.',
	)
	await expect(bind({ targetPackageId: 'missing' })).rejects.toThrow(
		'Choose another app in this org.',
	)
	expect(await listBuildProviderBindings(env.APP_DB, orgId)).toEqual([])
})

test('a provider appears once per list', async () => {
	await bind({ priority: 1 })
	await expect(bind({ priority: 4 })).rejects.toThrow(
		'already in the list at priority 1',
	)
	await expect(bind({ priority: 1 })).resolves.toMatchObject({ priority: 1 })
	await expect(
		bind({ targetPackageId: 'site', priority: 4 }),
	).resolves.toMatchObject({ priority: 4 })
})

test('a concurrent duplicate bind returns the duplicate message, not SQL', async () => {
	await bind({ priority: 1 })
	const real = env.APP_DB
	// Simulate a second bind that passed the duplicate check before the first wrote.
	env = {
		APP_DB: {
			...real,
			batch: real.batch.bind(real),
			prepare(sql: string) {
				const statement = real.prepare(sql)
				if (!sql.startsWith('SELECT priority FROM build_provider_bindings'))
					return statement
				return {
					bind: () => ({ first: async () => null }),
				} as unknown as D1PreparedStatement
			},
		} as D1Database,
	} as Env
	await expect(bind({ priority: 4 })).rejects.toThrow(
		'already in the list at another priority',
	)
})

test('unbind with an approval id removes only that approval', async () => {
	await bind({ priority: 2 })
	const [first] = await listBuildProviderBindings(env.APP_DB, orgId)
	// Another owner replaces the slot with a new approval.
	await bind({ priority: 2 })
	await expect(
		unbindBuildProvider({
			db: env.APP_DB,
			audit,
			orgId,
			targetPackageId: '',
			priority: 2,
			approvalId: first?.approval_id ?? null,
		}),
	).resolves.toEqual({ removed: false })
	const [current] = await listBuildProviderBindings(env.APP_DB, orgId)
	expect(current?.approval_id).not.toBe(first?.approval_id)
	await expect(
		unbindBuildProvider({
			db: env.APP_DB,
			audit,
			orgId,
			targetPackageId: '',
			priority: 2,
			approvalId: current?.approval_id ?? null,
		}),
	).resolves.toEqual({ removed: true })
})

test('a bind with an expected slot refuses when the slot moved', async () => {
	// The owner saw an empty slot, but another approval landed there.
	await bind({ priority: 5 })
	await expect(
		bind({
			providerPackageId: 'other',
			priority: 5,
			expectedApprovalId: null,
		}),
	).rejects.toThrow('That priority changed since you reviewed it.')
	const [seen] = await listBuildProviderBindings(env.APP_DB, orgId)
	await expect(
		bind({
			providerPackageId: 'other',
			priority: 5,
			expectedApprovalId: 'f'.repeat(32),
		}),
	).rejects.toThrow('That priority changed since you reviewed it.')
	await expect(
		bind({
			providerPackageId: 'other',
			priority: 5,
			expectedApprovalId: seen?.approval_id ?? null,
		}),
	).resolves.toMatchObject({ provider_package_id: 'other', priority: 5 })
	await expect(
		bind({ targetPackageId: 'site', expectedApprovalId: null }),
	).resolves.toMatchObject({ target_package_id: 'site' })
})

test('a bind expecting an approval refuses when that slot was emptied', async () => {
	await bind({ priority: 6 })
	const [seen] = await listBuildProviderBindings(env.APP_DB, orgId)
	await unbindBuildProvider({
		db: env.APP_DB,
		audit,
		orgId,
		targetPackageId: '',
		priority: 6,
	})
	await expect(
		bind({
			providerPackageId: 'other',
			priority: 6,
			expectedApprovalId: seen?.approval_id ?? null,
		}),
	).rejects.toThrow('That priority changed since you reviewed it.')
	expect(await listBuildProviderBindings(env.APP_DB, orgId)).toEqual([])
})
