/**
 * Personal-org credential detail soft-fails: list stays up when selected-only
 * work (usage, grants, local reads) rejects. Metadata only; no secret values.
 */
import type * as CredentialDetailModule from '#worker/credentials/credential-detail.ts'
import type * as CredentialLocalReadsModule from '#app/credential-local-reads.ts'
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { createInMemoryUserMeterEnv } from '#worker/test-support/user-meter.ts'
import { saveSecret } from '#worker/secrets/service.ts'
import { setLocalReadEnabled } from '#worker/credentials/local-read-store.ts'
import { findCredentialIdsByLegacyName } from '#worker/credentials/credential-ids.ts'

const mocks = vi.hoisted(() => ({
	detailError: null as Error | null,
	detailHeld: null as Promise<never> | null,
	localReadsError: null as Error | null,
}))

vi.mock('#worker/credentials/credential-detail.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof CredentialDetailModule>()
	return {
		...actual,
		loadCredentialDetail: async (
			...args: Parameters<typeof actual.loadCredentialDetail>
		) => {
			if (mocks.detailHeld) return mocks.detailHeld
			if (mocks.detailError) throw mocks.detailError
			return actual.loadCredentialDetail(...args)
		},
	}
})

vi.mock('#app/credential-local-reads.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof CredentialLocalReadsModule>()
	return {
		...actual,
		loadCredentialLocalReadsView: async (
			...args: Parameters<typeof actual.loadCredentialLocalReadsView>
		) => {
			if (mocks.localReadsError) throw mocks.localReadsError
			return actual.loadCredentialLocalReadsView(...args)
		},
	}
})

vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(
			await import('#worker/credentials/cached-migrations.test-support.ts')
		).withCachedMigrations(await importOriginal()),
)

const { loadAccountCredentialsData } =
	await import('./account-credentials-data.ts')

const now = '2026-11-06T00:00:00.000Z'
const fixtureValue = 'synthetic-fixture-value-not-a-secret'

async function setup() {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const db = createD1FromSqlite(sqlite)
	const stableUserId = testStableUserIdFromEmail('ann@example.com')
	const personId = personIdFromStored(stableUserId)
	const personalOrgId = ownerIdFromStored(stableUserId)
	await db
		.prepare(
			`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
			 VALUES (?, ?, 'x', ?, ?)`,
		)
		.bind('ann', 'ann@example.com', stableUserId, personalOrgId)
		.run()
	await provisionPersonalOrg(db, {
		stableUserId,
		username: 'ann',
		createdAt: now,
	})
	const env = {
		APP_DB: db,
		...createInMemoryUserMeterEnv().env,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
	} as unknown as Env
	await saveSecret({
		env,
		userId: personalOrgId,
		scope: 'user',
		name: 'annToken',
		value: fixtureValue,
		audit: null,
	})
	const credentialId = (
		await findCredentialIdsByLegacyName(db, personalOrgId, {
			type: 'secret',
			name: 'annToken',
		})
	)[0]!
	for (const [id, kodyId] of [
		['pkg-a', 'alpha'],
		['pkg-b', 'beta'],
	] as const) {
		await db
			.prepare(
				`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
				 VALUES (?, ?, ?, ?, '', ?)`,
			)
			.bind(id, personalOrgId, kodyId, kodyId, `src-${id}`)
			.run()
	}
	const request = deriveRequestContext({
		user: {
			userId: personId,
			username: 'ann',
			personalOrgId,
		},
		source: { kind: 'session' },
		orgBinding: { org: { id: personalOrgId, slug: 'ann' }, role: 'owner' },
	})
	const user = {
		request,
		mcpUser: {
			userId: personId,
			username: 'ann',
			email: 'ann@example.com',
			personalOrgId,
		},
		username: 'ann',
	} as unknown as AuthenticatedAppUser
	return { env, user, credentialId, personalOrgId }
}

test('credential setup reads existing credentials and only the package labels named by the link', async () => {
	const { env, user, credentialId } = await setup()
	const plain = await loadAccountCredentialsData({
		env,
		user,
		creationPackageLabelIds: [],
	})
	const scoped = await loadAccountCredentialsData({
		env,
		user,
		creationPackageLabelIds: ['pkg-a', 'pkg-missing'],
	})
	expect(plain.credentials.map((item) => item.id)).toContain(credentialId)
	expect(plain.packages).toEqual([])
	expect(scoped.packages).toEqual([
		{ id: 'pkg-a', kodyId: 'alpha', name: 'alpha' },
	])
})

test('personal org credential detail keeps the list and local-reads pane', async () => {
	mocks.detailError = null
	mocks.localReadsError = null
	const t = await setup()
	const page = await loadAccountCredentialsData({
		env: t.env,
		user: t.user,
		selectedId: t.credentialId,
	})
	expect(page.ok).toBe(true)
	expect(page.teamOrg).toBe(false)
	expect(page.credentials.some((item) => item.id === t.credentialId)).toBe(true)
	expect(page.packages).toHaveLength(2)
	expect(page.selected?.id).toBe(t.credentialId)
	expect(page.selected?.canApproveRequestProfile).toBe(true)
	expect(page.selected?.placeholder).toBe('{{secret:annToken}}')
	expect(page.selected?.grants).toEqual([])
	expect(page.selected?.grantsUnavailable).toBe(false)
	expect(page.selected?.usageUnreadable).toBe(0)
	expect(page.selectedLocalReadsUnavailableFor).toBeNull()
	expect(page.selectedLocalReads).toEqual(
		expect.objectContaining({
			credentialId: t.credentialId,
			enabled: false,
			canChange: true,
			manageHref: null,
		}),
	)
})

test('personal org detail degrades selected sections when detail load rejects', async () => {
	mocks.detailError = new Error('detail blew up')
	mocks.localReadsError = null
	const t = await setup()
	const page = await loadAccountCredentialsData({
		env: t.env,
		user: t.user,
		selectedId: t.credentialId,
	})
	expect(page.ok).toBe(true)
	expect(page.credentials.some((item) => item.id === t.credentialId)).toBe(true)
	expect(page.selected).toEqual({
		id: t.credentialId,
		placeholder: '{{secret:annToken}}',
		grants: [],
		grantsUnavailable: true,
		usage: [],
		usageTruncated: false,
		usageUnreadable: 2,
		hostSettings: null,
		fillPlacementObservation: null,
	})
	expect(page.selectedLocalReads).toEqual(
		expect.objectContaining({ credentialId: t.credentialId, canChange: true }),
	)
})

test('personal org detail keeps selected metadata when local reads reject', async () => {
	mocks.detailError = null
	mocks.localReadsError = new Error('local reads blew up')
	const t = await setup()
	const page = await loadAccountCredentialsData({
		env: t.env,
		user: t.user,
		selectedId: t.credentialId,
	})
	expect(page.ok).toBe(true)
	expect(page.selected?.id).toBe(t.credentialId)
	expect(page.selected?.usageUnreadable).toBe(0)
	expect(page.selectedLocalReads).toBeNull()
	expect(page.selectedLocalReadsUnavailableFor).toBe(t.credentialId)
})

test('the other panels load while the detail is still loading, and keep their data when it fails', async () => {
	mocks.detailError = null
	mocks.localReadsError = null
	const t = await setup()
	await setLocalReadEnabled({
		db: t.env.APP_DB,
		credentialId: t.credentialId,
		orgId: t.personalOrgId,
		enabled: true,
		userId: 'ann',
	})
	const counting = createCountingD1(t.env.APP_DB)
	const detail = Promise.withResolvers<never>()
	mocks.detailHeld = detail.promise
	const loading = loadAccountCredentialsData({
		env: { ...t.env, APP_DB: counting.db },
		user: t.user,
		selectedId: t.credentialId,
	})
	try {
		await vi.waitFor(() => {
			for (const panel of [
				/ FROM grants g .* g\.resource_id = \?/, // direct grants
				/ FROM credential_local_read_events /, // local reads
				/ FROM credential_local_read_settings WHERE credential_id IN /, // badges
			]) {
				expect(counting.statements).toContainEqual(expect.stringMatching(panel))
			}
		})
	} finally {
		mocks.detailHeld = null
		detail.reject(new Error('detail blew up'))
	}
	const page = await loading
	expect(page.selected?.grantsUnavailable).toBe(true)
	expect(page.selectedDirectGrants).toEqual([])
	expect(page.selectedLocalReads).toMatchObject({ enabled: true, reads: [] })
	expect(page.localReadBadges).toEqual({
		[t.credentialId]: { lastReadAt: null },
	})
})
