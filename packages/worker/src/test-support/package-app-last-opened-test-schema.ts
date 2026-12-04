import { env } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'

/** Suites that launch a package app as a signed-in person need this table. */
export async function ensurePackageAppLastOpenedTestSchema() {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(({ name }) =>
			name.endsWith('-package-app-last-opened.sql'),
		),
	)
}
