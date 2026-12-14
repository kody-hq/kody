import { instrumentD1WithSentry } from '@sentry/cloudflare'
import { applyD1Migrations, env, type D1Migration } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { installD1ReplicaReads } from '#worker/d1-replica-reads.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import { registerPackageAppAdmissionSnapshot } from './package-app-admission-invalidation.ts'
import { installPackageAppAdmissionWrites } from './package-app-admission-writes.ts'

test('repeated module installs keep Sentry-instrumented D1 batches bounded and purge admission snapshots', async () => {
	const { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } = env
	await applyD1Migrations(
		db,
		(env as Env & { TEST_MIGRATIONS: Array<D1Migration> }).TEST_MIGRATIONS,
	)
	await db
		.prepare(
			"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES ('host', 'host', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
		)
		.run()
	const revision = await db
		.prepare('SELECT revision FROM package_app_admission_cache_revision')
		.first<number>('revision')
	expect(
		await registerPackageAppAdmissionSnapshot({
			db,
			key: 'cached',
			handle: 'host',
			slug: 'app',
			hostOrgId: 'host',
			packageOrgId: 'host',
			packageId: 'app',
			sourceId: 'source',
			readStartedAt: Date.now(),
			revision: revision!,
		}),
	).toBe(true)
	await kv.put('cached', 'snapshot')

	const moduleEnv = { APP_DB: db, BUNDLE_ARTIFACTS_KV: kv } as Env
	instrumentD1WithSentry(moduleEnv.APP_DB)
	installPackageAppAdmissionWrites(moduleEnv)
	installD1ReplicaReads(moduleEnv)
	const installedDb = moduleEnv.APP_DB
	for (let request = 0; request < 600; request++) {
		instrumentD1WithSentry(moduleEnv.APP_DB)
		installPackageAppAdmissionWrites(moduleEnv)
		installD1ReplicaReads(moduleEnv)
	}
	expect(moduleEnv.APP_DB).toBe(installedDb)

	const work: Array<Promise<unknown>> = []
	await runWithDeferredWork(
		(promise) => work.push(promise),
		() =>
			moduleEnv.APP_DB.batch([
				moduleEnv.APP_DB.prepare(
					"UPDATE orgs SET display_name = 'Changed' WHERE id = 'host'",
				),
			]),
	)
	await work[0]
	expect(await kv.get('cached')).toBeNull()
	await Promise.all(work)
})
