import { expect, test, vi } from 'vitest'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import type * as PackageSourceModule from '#worker/package-registry/source.ts'
import { packageTransferScope } from './run.ts'
import {
	connectionId,
	createEffects,
	dst,
	env as cryptoEnv,
	expectNoSecretMaterial,
	insertPlatformConnection,
	pkgA,
	seed,
	src,
} from '#worker/test-support/org-transfer.ts'

vi.mock('#worker/package-registry/source.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PackageSourceModule>()),
	loadServingPackageManifestBySourceId: async () => ({
		manifest: { kody: {} },
	}),
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({ listJobsForUser: async () => [] }),
}))

async function seedPlatformConnection() {
	const seeded = await seed()
	const { sqlite } = seeded
	sqlite
		.prepare(`INSERT INTO users (username, email, password_hash, stable_user_id, personal_org_id)
	 VALUES ('fixture', 'fixture@example.com', 'x', 'person-fixture', ?)`)
		.run(src)
	await insertPlatformConnection(sqlite)
	const { id: credentialId } = sqlite
		.prepare(`SELECT id FROM secret_entries WHERE name = 'API_KEY'`)
		.get()!
	return { ...seeded, credentialId: String(credentialId) }
}

async function transfer(input: {
	db: D1Database
	from: string
	to: string
	credentialIds: Array<string>
	packageIds?: Array<string>
	mode: 'dry-run' | 'apply'
	expectedFingerprint?: string
	actorUserId?: string
	applyGate?: () => Promise<Array<never>>
}) {
	return runOrgResourceTransfer({
		db: input.db,
		effects: createEffects({ db: input.db, calls: [], backups: [] }),
		actorUserId: input.actorUserId ?? 'person-fixture',
		fromOrgId: input.from,
		toOrgId: input.to,
		mode: input.mode,
		skipOrphans: false,
		expectedFingerprint: input.expectedFingerprint,
		scope: {
			...packageTransferScope({
				env: { APP_DB: input.db, ...cryptoEnv } as Env,
				baseUrl: 'https://kody.test',
				packageIds: input.packageIds ?? [],
				credentialIds: input.credentialIds,
				transferId: crypto.randomUUID(),
				applyGate: input.applyGate,
			}),
			freezeStorage: undefined,
		},
	})
}

test('another admin cannot discover a private connection or Key by its id', async () => {
	const { db, sqlite, credentialId } = await seedPlatformConnection()
	sqlite
		.prepare(
			`UPDATE secret_entries SET name = 'private-vault-name' WHERE id = ?`,
		)
		.run(credentialId)
	const result = await transfer({
		db,
		from: src,
		to: dst,
		actorUserId: 'other-admin',
		credentialIds: [connectionId, credentialId],
		mode: 'dry-run',
	})
	expect(result.refusals.map(({ code }) => code)).toEqual([
		'credential_not_in_source',
		'credential_not_in_source',
	])
	expect(JSON.stringify(result)).not.toMatch(
		/private-connection|private-vault-name/,
	)
})

test('BYO and pinned connections refuse; a platform connection refuses during refresh', async () => {
	const { db, sqlite } = await seedPlatformConnection()
	sqlite
		.prepare(
			`UPDATE user_integrations SET id = 'byo-connection' WHERE app_slug = 'myapp'`,
		)
		.run()
	sqlite
		.prepare(`INSERT INTO user_integrations (id, user_id, name, app_slug, app_owner_id)
	 VALUES ('pinned-connection', ?, 'private-pinned', 'myapp', ?)`)
		.run(dst, src)
	// The other org is the actor's personal org for the pinned row.
	sqlite
		.prepare(
			`UPDATE users SET personal_org_id = ? WHERE stable_user_id = 'person-fixture'`,
		)
		.run(dst)
	const args = { db, from: src, to: dst, mode: 'dry-run' as const }
	const unsupported = await transfer({
		...args,
		credentialIds: ['byo-connection', 'pinned-connection'],
	})
	expect(unsupported.refusals.map(({ message }) => message)).toEqual([
		expect.stringContaining('bring-your-own OAuth app'),
		expect.stringContaining('pinned to an external OAuth app'),
	])
	const inaccessible = await transfer({
		...args,
		actorUserId: 'other-admin',
		credentialIds: ['pinned-connection'],
	})
	expect(inaccessible.refusals).toMatchObject([
		{ code: 'credential_not_in_source' },
	])
	expect(JSON.stringify(inaccessible)).not.toContain('private-pinned')
	const selected = { ...args, credentialIds: [connectionId] }
	const planned = await transfer(selected)
	sqlite
		.prepare(
			`UPDATE user_integrations SET token_refresh_lease_id = 'lease', token_refresh_lease_expires_at = '2099-01-01T00:00:00.000Z' WHERE id = ?`,
		)
		.run(connectionId)
	const refused = await transfer({
		...selected,
		mode: 'apply',
		expectedFingerprint: planned.fingerprint,
	})
	expect(refused.refusals).toMatchObject([
		{ code: 'connection_refresh_in_progress' },
	])
})

test('an OAuth refresh that races the apply guard rolls back the ownership batch', async () => {
	const { db, sqlite } = await seedPlatformConnection()
	const args = {
		db,
		from: src,
		to: dst,
		credentialIds: [connectionId],
		packageIds: [pkgA],
	}
	const planned = await transfer({ ...args, mode: 'dry-run' })
	const info = vi.spyOn(console, 'info').mockImplementation(() => {})
	try {
		const result = await transfer({
			...args,
			mode: 'apply',
			expectedFingerprint: planned.fingerprint,
			applyGate: async () => {
				sqlite
					.prepare(
						`UPDATE user_integrations SET token_refresh_lease_expires_at = '2099-01-01T00:00:00.000Z' WHERE id = ?`,
					)
					.run(connectionId)
				return []
			},
		})
		expect(result.failure).toMatchObject({
			committed: false,
			failed_step: 'commit',
		})
		expect(
			sqlite
				.prepare('SELECT user_id FROM user_integrations WHERE id = ?')
				.get(connectionId),
		).toEqual({ user_id: src })
		expect(
			sqlite
				.prepare('SELECT user_id FROM saved_packages WHERE id = ?')
				.get(pkgA),
		).toEqual({ user_id: src })
		expectNoSecretMaterial(
			JSON.stringify({ result, log: info.mock.calls }),
			sqlite,
		)
	} finally {
		info.mockRestore()
	}
})
