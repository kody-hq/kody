import * as Effect from 'effect/Effect'
import { DatabaseSync } from 'node:sqlite'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import type { CredentialListItem } from '#universal/credential-contracts.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import type * as CredentialCandidates from './credential-candidates.ts'
import type { CredentialNeed } from './credential-needs.ts'

const mocks = vi.hoisted(() => ({
	needs: new Map<string, Array<CredentialNeed>>(),
	usable: [] as Array<{
		id: string
		name: string
		kind: CredentialNeed['kind']
		provider: string | null
		hosts: Array<string>
		scope: 'org' | 'personal'
		packageId: string | null
		expired: boolean
	}>,
	usableByPackageError: null as Error | null,
	suppliersFlag: vi.fn<() => Effect.Effect<boolean, unknown>>(() =>
		Effect.succeed(false),
	),
}))

vi.mock('./credential-needs-closure.ts', () => ({
	loadPublishedCredentialNeeds: (input: { sourceId: string }) =>
		Effect.suspend(() => {
			if (input.sourceId === 'broken')
				return Effect.fail(new Error('closure unreadable'))
			return Effect.succeed(mocks.needs.get(input.sourceId) ?? [])
		}),
}))

vi.mock('./credential-suppliers-flag.ts', () => ({
	isPackageCredentialSuppliersEnabled: (
		...args: Parameters<typeof mocks.suppliersFlag>
	) => mocks.suppliersFlag(...args),
}))

vi.mock('./credential-candidates.ts', async (importOriginal) => ({
	...(await importOriginal<typeof CredentialCandidates>()),
	listUsableCredentials: () => Effect.sync(() => mocks.usable),
	listUsableCredentialsByPackage: (input: {
		packageIds: ReadonlyArray<string>
	}) =>
		Effect.suspend(() => {
			if (mocks.usableByPackageError)
				return Effect.fail(mocks.usableByPackageError)
			const byPackage = new Map<string, typeof mocks.usable>()
			for (const packageId of input.packageIds) {
				byPackage.set(packageId, mocks.usable)
			}
			return Effect.succeed(byPackage)
		}),
}))

const { loadCredentialDetail } = await import('./credential-detail.ts')

function item(
	overrides: Partial<CredentialListItem> & { id: string; name: string },
): CredentialListItem {
	return {
		kind: 'secret',
		scope: 'org',
		provider: null,
		description: '',
		hosts: [],
		inject: null,
		placement: null,
		placementOrigin: null,
		packageId: null,
		lockedToPackageIds: [],
		expiresAt: null,
		createdAt: '2026-10-11T00:00:00.000Z',
		updatedAt: '2026-10-11T00:00:00.000Z',
		status: 'ok',
		statusMessage: null,
		mcp: null,
		...overrides,
	}
}

function pkg(id: string, sourceId = `src-${id}`) {
	return { id, kodyId: id, sourceId } as SavedPackageRecord
}

function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const env = { APP_DB: createD1FromSqlite(sqlite) } as unknown as Env
	return { sqlite, env }
}

beforeEach(() => {
	mocks.needs.clear()
	mocks.usable = []
	mocks.usableByPackageError = null
	mocks.suppliersFlag.mockReset().mockReturnValue(Effect.succeed(false))
})

test('a usable-credentials failure marks usage unreadable without failing detail', async () => {
	const { env } = setup()
	mocks.usable = [
		{
			id: 'openai-1',
			name: 'OPENAI',
			kind: 'secret',
			provider: 'openai',
			hosts: [],
			scope: 'org',
			packageId: null,
			expired: false,
		},
	]
	for (const source of ['src-triage', 'src-digest']) {
		mocks.needs.set(source, [
			{
				key: 'openai',
				kind: 'secret',
				provider: 'openai',
				description: '',
				multiple: false,
			},
		])
	}
	mocks.usableByPackageError = new Error('usable load failed')
	const detail = await Effect.runPromise(
		loadCredentialDetail({
			env,
			request: {} as RequestContext,
			orgId: 'org-1',
			ownedByViewer: true,
			credential: item({ id: 'openai-1', name: 'OPENAI', provider: 'openai' }),
			packages: [pkg('triage'), pkg('digest')],
		}),
	)
	expect(detail.usage).toEqual([])
	expect(detail.usageUnreadable).toBe(2)
	expect(detail.grants).toEqual([])
	expect(detail.placeholder).toBe('{{secret:OPENAI}}')
})

test('a suppliers-flag failure marks usage unreadable without failing detail', async () => {
	const { env } = setup()
	mocks.suppliersFlag.mockReturnValue(
		Effect.fail(new Error('flag lookup failed')),
	)
	const detail = await Effect.runPromise(
		loadCredentialDetail({
			env,
			request: {} as RequestContext,
			orgId: 'org-1',
			ownedByViewer: false,
			credential: item({ id: 'openai-1', name: 'OPENAI', provider: 'openai' }),
			packages: [pkg('triage'), pkg('digest')],
		}),
	)
	expect(detail.usage).toEqual([])
	expect(detail.usageUnreadable).toBe(2)
	expect(detail.placeholder).toBe('{{secret:OPENAI}}')
})

test('credential usage respects package locks and package scope', async () => {
	const { env } = setup()
	mocks.usable = [
		{
			id: 'openai-1',
			name: 'OPENAI',
			kind: 'secret',
			provider: 'openai',
			hosts: [],
			scope: 'org',
			packageId: null,
			expired: false,
		},
	]
	for (const source of ['src-triage', 'src-digest']) {
		mocks.needs.set(source, [
			{
				key: 'openai',
				kind: 'secret',
				provider: 'openai',
				description: '',
				multiple: false,
			},
		])
	}
	const detail = (credential: CredentialListItem) =>
		Effect.runPromise(
			loadCredentialDetail({
				env,
				request: {} as RequestContext,
				orgId: 'org-1',
				ownedByViewer: false,
				credential,
				packages: [pkg('triage'), pkg('digest'), pkg('broken', 'broken')],
			}),
		)
	const credential = item({
		id: 'openai-1',
		name: 'OPENAI',
		provider: 'openai',
	})
	const unrestricted = await detail(credential)
	expect(unrestricted.usage.map((use) => use.packageId)).toEqual([
		'digest',
		'triage',
	])
	expect(unrestricted.usageUnreadable).toBe(1)
	const locked = await detail({ ...credential, lockedToPackageIds: ['digest'] })
	expect(locked.usage.map((use) => use.packageId)).toEqual(['digest'])
	const packageScoped = await detail({ ...credential, packageId: 'triage' })
	expect(packageScoped.usage.map((use) => use.packageId)).toEqual(['triage'])
	expect(packageScoped.usageUnreadable).toBe(0)
})

test('usage checks a bounded number of packages and says so', async () => {
	const { env } = setup()
	const atCap = Array.from({ length: 40 }, (_, i) => pkg(`p${i}`))
	const overCap = [...atCap, pkg('p40'), pkg('p41')]
	const load = (packages: Array<ReturnType<typeof pkg>>) =>
		Effect.runPromise(
			loadCredentialDetail({
				env,
				request: {} as RequestContext,
				orgId: 'org-1',
				ownedByViewer: false,
				credential: item({ id: 'a', name: 'A' }),
				packages,
			}),
		)
	expect((await load(atCap)).usageTruncated).toBe(false)
	expect((await load(overCap)).usageTruncated).toBe(true)
})

test("the viewer's own credential lists the team orgs it is granted to", async () => {
	const { sqlite, env } = setup()
	sqlite.exec(`
		INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
		VALUES ('org-acme', 'acme', 'Acme', '2026-10-01', '2026-10-01'),
			('org-gone', 'gone', 'Gone', '2026-10-01', '2026-10-01');
		UPDATE orgs SET deleted_at = '2026-10-02' WHERE id = 'org-gone';
		INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
		VALUES ('mine', 'ann', 'org-acme', '2026-10-05T00:00:00.000Z'),
			('mine', 'ann', 'org-gone', '2026-10-05T00:00:00.000Z');
	`)
	const load = (ownedByViewer: boolean) =>
		Effect.runPromise(
			loadCredentialDetail({
				env,
				request: {} as RequestContext,
				orgId: 'ann-org',
				ownedByViewer,
				credential: item({ id: 'mine', name: 'mine' }),
				packages: [],
			}),
		)
	const owned = await load(true)
	expect(owned.grants).toEqual([
		{ orgSlug: 'acme', orgName: 'Acme', grantedAt: '2026-10-05T00:00:00.000Z' },
	])
	const notOwned = await load(false)
	expect(notOwned.grants).toEqual([])
	// Empty because the viewer does not own it, not because the query failed.
	expect(notOwned.grantsUnavailable).toBe(false)
})

test('a grants query failure leaves detail usable with shared-with unavailable', async () => {
	const { sqlite, env } = setup()
	sqlite.exec(`
		INSERT INTO orgs (id, slug, display_name, created_at, updated_at)
		VALUES ('org-acme', 'acme', 'Acme', '2026-10-01', '2026-10-01');
		INSERT INTO credential_org_grants (credential_id, user_id, org_id, created_at)
		VALUES ('mine', 'ann', 'org-acme', '2026-10-05T00:00:00.000Z');
	`)
	const originalPrepare = env.APP_DB.prepare.bind(env.APP_DB)
	env.APP_DB.prepare = ((query: string) => {
		if (query.includes('credential_org_grants')) {
			throw new Error('grants query failed')
		}
		return originalPrepare(query)
	}) as typeof env.APP_DB.prepare
	const detail = await Effect.runPromise(
		loadCredentialDetail({
			env,
			request: {} as RequestContext,
			orgId: 'ann-org',
			ownedByViewer: true,
			credential: item({ id: 'mine', name: 'mine' }),
			packages: [],
		}),
	)
	expect(detail.grants).toEqual([])
	expect(detail.grantsUnavailable).toBe(true)
	expect(detail.placeholder).toBe('{{secret:mine}}')
})

test("host settings cover the org's own Keys and OAuth connections only", async () => {
	const { sqlite, env } = setup()
	sqlite.exec(`
		INSERT INTO user_oauth_apps (user_id, slug, provider, client_id, token_url, api_base_url, flow)
		VALUES ('org-1', 'dropbox', 'dropbox', 'dbx-client',
			'https://api.dropboxapi.com/oauth2/token', 'https://api.dropboxapi.com', 'pkce');
		INSERT INTO user_integrations (id, user_id, name, app_slug, required_hosts_json)
		VALUES ('dbx', 'org-1', 'dropbox', 'dropbox',
			'["api.dropboxapi.com","content.dropboxapi.com"]');
		INSERT INTO secret_buckets (id, user_id, scope, binding_key)
		VALUES ('bucket-1', 'org-1', 'user', '');
		INSERT INTO secret_entries (id, bucket_id, name, encrypted_value, allowed_hosts, kind)
		VALUES ('key', 'bucket-1', 'OPENAI', 'ct', '["api.openai.com"]', 'secret'),
			('hook', 'bucket-1', 'HOOK', 'ct', '["hooks.example.com"]', 'url');
	`)
	const hostSettings = async (credential: CredentialListItem) =>
		(
			await Effect.runPromise(
				loadCredentialDetail({
					env,
					request: {} as RequestContext,
					orgId: 'org-1',
					ownedByViewer: true,
					credential,
					packages: [],
				}),
			)
		).hostSettings

	expect(
		await hostSettings(item({ id: 'dbx', name: 'dropbox', kind: 'oauth' })),
	).toEqual({
		hosts: ['content.dropboxapi.com'],
		fixedHosts: ['api.dropboxapi.com'],
	})
	expect(await hostSettings(item({ id: 'key', name: 'OPENAI' }))).toEqual({
		hosts: ['api.openai.com'],
		fixedHosts: [],
	})
	expect(
		await hostSettings(item({ id: 'hook', name: 'HOOK', kind: 'url' })),
	).toBeNull()
	// A personal credential granted in is edited from the org that owns it.
	expect(
		await hostSettings(item({ id: 'key', name: 'OPENAI', scope: 'personal' })),
	).toBeNull()
})
