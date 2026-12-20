import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import {
	accessFixture,
	seedPackageAppAccessFixture,
} from '#worker/test-support/package-app-access-fixture.ts'
import { readPackageAppAdmission } from './package-app-admission.ts'
import { createPackageAppColoArtifacts } from '#worker/package-runtime/package-app-colo-artifacts.ts'
import { writePublishedCredentialNeeds } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'

test('admission projection retries a transient D1 overload', async () => {
	const db = env.APP_DB
	const { orgSlug, publicApp } = accessFixture
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, TEST_MIGRATIONS)
	await seedPackageAppAccessFixture()
	const prepare = vi.fn((sql: string) => db.prepare(sql))
	prepare.mockImplementationOnce(() => {
		throw new Error(
			'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
		)
	})
	const writes: Array<Promise<unknown>> = []
	const admission = await runWithDeferredWork(
		(write) => writes.push(write),
		() =>
			readPackageAppAdmission({
				db: { prepare } as unknown as D1Database,
				handle: orgSlug,
				slug: publicApp.slug,
				preferAdmissionRecord: true,
			}),
	)
	await Promise.all(writes)
	expect(admission).toMatchObject({ approvedCommit: publicApp.approvedCommit })
	expect(
		prepare.mock.calls.filter(([sql]) => sql.includes('AS live_artifacts')),
	).toHaveLength(2)
})

test('fast-path artifacts follow the live revision and hostname, not the admission snapshot', async () => {
	const db = env.APP_DB
	const { orgSlug, orgId, publicApp } = accessFixture
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, TEST_MIGRATIONS)
	await seedPackageAppAccessFixture()
	const read = () =>
		readPackageAppAdmission({
			db,
			handle: orgSlug,
			slug: publicApp.slug,
			preferAdmissionRecord: true,
		})
	const identity = {
		ownerId: orgId,
		packageId: publicApp.id,
		sourceId: `src-${publicApp.id}`,
		publishedCommit: publicApp.approvedCommit,
	}
	const need = {
		key: 'calendar',
		provider: 'calendar',
		description: 'Calendar',
		multiple: false,
	}
	const oldNeeds = [{ ...need, supplier: 'publisher' }]
	const newNeeds = [{ ...need, supplier: 'executor', required: true }]
	const write = (needs: unknown) =>
		writePublishedCredentialNeeds({
			sourceId: identity.sourceId,
			publishedCommit: identity.publishedCommit,
			env,
			userId: orgId,
			needs,
		})
	expect((await read())?.artifacts).toBeUndefined()
	await write(oldNeeds)
	expect((await read())?.artifacts).toBeUndefined()
	await db
		.prepare(
			'UPDATE package_app_credential_needs_rollout SET enabled = 1, epoch = 1',
		)
		.run()
	expect((await read())?.artifacts).toBeUndefined()
	await write(oldNeeds)
	const first = (await read())?.artifacts
	expect(first).toMatchObject({ hostname: null, epoch: 1 })
	if (!first) throw new Error('Expected an admitted revision')
	const artifacts = createPackageAppColoArtifacts(identity, first)
	const timing: Array<ServerTimingEntry> = []
	expect(await artifacts.readCredentialNeeds(db, timing)).toEqual(oldNeeds)
	expect(timing).toEqual([
		{ name: 'credentialNeedsD1', durationMs: expect.any(Number) },
	])
	const writes: Array<Promise<unknown>> = []
	runWithDeferredWork(
		(write) => writes.push(write),
		() => artifacts.commit(),
	)
	await Promise.all(writes)
	const failingDb = {
		prepare() {
			throw new Error('D1 unavailable')
		},
	} as unknown as D1Database
	expect(
		await createPackageAppColoArtifacts(identity, first).readCredentialNeeds(
			failingDb,
			timing,
		),
	).toEqual(oldNeeds)
	expect(timing).toHaveLength(2)
	await expect(
		readPackageAppAdmission({
			db: failingDb,
			handle: orgSlug,
			slug: publicApp.slug,
			preferAdmissionRecord: true,
		}),
	).rejects.toThrow('D1 unavailable')
	await db
		.prepare(`INSERT INTO package_app_custom_hostnames
		(id, hostname, binding_kind, package_id, hostname_status, ssl_status, created_at, updated_at)
		VALUES ('first', 'a.example.test', 'app', ?, 'active', 'pending', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
			('second', 'b.example.test', 'app', ?, 'active', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
		.bind(publicApp.id, publicApp.id)
		.run()
	expect((await read())?.artifacts).toMatchObject({
		hostname: 'b.example.test',
		revision: first.revision,
	})
	await write(newNeeds)
	const repaired = (await read())?.artifacts
	expect(repaired?.revision).not.toBe(first.revision)
	if (!repaired) throw new Error('Expected the repaired revision')
	const cache = await caches.open('kody-package-app-artifacts-v1')
	const needsKey = (revision: string) =>
		JSON.stringify([
			1,
			'credential-needs',
			orgId,
			publicApp.id,
			identity.sourceId,
			identity.publishedCommit,
			repaired.epoch,
			revision,
		])
	await cache.put(
		'https://package-app-artifacts.invalid/' +
			encodeURIComponent(needsKey(repaired.revision)),
		Response.json(
			{ key: needsKey(first.revision), payload: oldNeeds },
			{
				headers: { 'Cache-Control': 'max-age=300' },
			},
		),
	)
	await expect(
		createPackageAppColoArtifacts(identity, repaired).readCredentialNeeds(
			failingDb,
			timing,
		),
	).rejects.toThrow('D1 unavailable')
	expect(timing).toHaveLength(2)
	await expect(
		createPackageAppColoArtifacts(
			{ ...identity, ownerId: 'unrelated-owner' },
			repaired,
		).readCredentialNeeds(db),
	).rejects.toThrow('revision is unavailable')
	expect(
		await createPackageAppColoArtifacts(identity, repaired).readCredentialNeeds(
			db,
		),
	).toEqual(newNeeds)
	await db.prepare('UPDATE package_app_credential_needs SET complete = 0').run()
	expect((await read())?.artifacts).toBeUndefined()
	await write(newNeeds)
	await db
		.prepare('UPDATE package_app_credential_needs_rollout SET enabled = 0')
		.run()
	await write(oldNeeds)
	expect((await read())?.artifacts).toBeUndefined()
	await db
		.prepare('UPDATE package_app_credential_needs_rollout SET enabled = 1')
		.run()
	await db
		.prepare('DELETE FROM package_capability_approvals WHERE package_id = ?')
		.bind(publicApp.id)
		.run()
	expect(await read()).toMatchObject({ approvedCommit: null })
	expect((await read())?.artifacts).toBeUndefined()

	const movedOwner = 'moved-owner'
	await db.batch([
		db
			.prepare(`INSERT INTO orgs (id, slug, created_at, updated_at)
			VALUES (?, 'moved-owner', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`)
			.bind(movedOwner),
		db
			.prepare('UPDATE saved_packages SET user_id = ?, name = ? WHERE id = ?')
			.bind(movedOwner, '@moved-owner/site', publicApp.id),
		db
			.prepare('UPDATE entity_sources SET user_id = ? WHERE id = ?')
			.bind(movedOwner, identity.sourceId),
		db
			.prepare(`INSERT INTO package_owner_redirects
			(old_owner_id, old_slug, package_id, transfer_id, created_at)
			VALUES (?, ?, ?, 'test-transfer', CURRENT_TIMESTAMP)`)
			.bind(orgId, publicApp.slug, publicApp.id),
	])
	expect(await read()).toMatchObject({
		lookup: { savedPackage: { id: publicApp.id, userId: movedOwner } },
	})
	expect((await read())?.artifacts).toBeUndefined()
	expect(
		await db
			.prepare(
				'SELECT revision FROM package_app_credential_needs WHERE package_id = ?',
			)
			.bind(publicApp.id)
			.first(),
	).toBeNull()
	await db
		.prepare('UPDATE saved_packages SET name = ? WHERE id = ?')
		.bind(`@${orgSlug}/${publicApp.slug}`, accessFixture.unapprovedPublicApp.id)
		.run()
	expect(await read()).toMatchObject({
		lookup: { savedPackage: { id: accessFixture.unapprovedPublicApp.id } },
		approvedCommit: null,
	})
	expect((await read())?.artifacts).toBeUndefined()
})
