import { env } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'

export async function ensurePackageAppVisitTestSchema() {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(
			({ name }) =>
				name.endsWith('-package-app-last-opened.sql') ||
				name.endsWith('-package-app-visits.sql') ||
				name.endsWith('-package-app-visit-work.sql'),
		),
	)
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS package_static_deployments (
			package_id TEXT PRIMARY KEY NOT NULL,
			source_id TEXT NOT NULL,
			build_id TEXT NOT NULL,
			deployment_digest TEXT NOT NULL
		)`,
	).run()
}
