import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	accessFixture,
	seedPackageAppAccessFixture,
} from '#worker/test-support/package-app-access-fixture.ts'
import { readPackageAppAdmission } from './package-app-admission.ts'

test('record lookup on an unmigrated database still requires primary approval', async () => {
	const db = env.APP_DB
	const { orgSlug, publicApp } = accessFixture
	await seedPackageAppAccessFixture()
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		db,
		TEST_MIGRATIONS.filter(({ name }) =>
			name.endsWith('-package-app-admission-cache-invalidation.sql'),
		),
	)
	const { results } = await db
		.prepare('PRAGMA table_info(package_app_admission_cache_keys)')
		.all<{ name: string }>()
	const columns = results.map(({ name }) => name)
	expect(columns).toContain('cache_key')
	expect(columns).not.toContain('admission_json')

	const request = {
		db,
		handle: orgSlug,
		slug: publicApp.slug,
		preferAdmissionRecord: true,
	}
	expect(await readPackageAppAdmission(request)).toMatchObject({
		approvedCommit: publicApp.approvedCommit,
	})
	await db
		.prepare('DELETE FROM package_capability_approvals WHERE package_id = ?')
		.bind(publicApp.id)
		.run()
	expect(await readPackageAppAdmission(request)).toMatchObject({
		approvedCommit: null,
	})
})
