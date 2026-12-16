import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'

export async function ensurePackageAppCredentialNeedsTestSchema() {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(
			({ name }) =>
				name.endsWith('-package-app-credential-needs.sql') ||
				name.endsWith('-package-app-credential-needs-write-locks.sql'),
		),
	)
}
