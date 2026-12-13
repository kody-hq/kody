import type { D1Migration } from 'cloudflare:test'
import { beforeAll } from 'vitest'

beforeAll(async () => {
	const [{ applyD1Migrations }, { env }] = await Promise.all([
		import('cloudflare:test'),
		import('cloudflare:workers'),
	])
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(({ name }) =>
			/^\d{4}-org-transfer-(staging|artifacts|artifact-hashes|reconciliation|resource-cleanup)\.sql$/.test(
				name,
			),
		),
	)
})
