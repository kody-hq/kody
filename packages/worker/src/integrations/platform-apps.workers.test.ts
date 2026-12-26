import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import {
	getPlatformOauthAppBySlug,
	getPlatformOauthAppClientSecret,
	renamePlatformOauthApp,
	upsertPlatformOauthApp,
} from './platform-apps.ts'

test('D1 returns the exact preview written by a rename and preserves the connection', async () => {
	const { APP_DB: db, TEST_MIGRATIONS: migrations } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(db, migrations)
	const context = {
		db,
		env: { SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum' },
	}
	const app = {
		slug: 'test-mail',
		clientId: 'sample-client',
		flow: 'confidential' as const,
		tokenUrl: 'https://example.org/token',
		authorizeUrl: 'https://example.org/authorize',
	}
	const preview = {
		orgId: 'review',
		expiresAt: new Date(Date.now() + 600_000).toISOString(),
	}
	await db
		.prepare(
			"INSERT INTO orgs (id, slug, created_at, updated_at) VALUES ('review','review',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
		)
		.run()
	const original = await upsertPlatformOauthApp({
		...context,
		app: { ...app, clientSecret: 'fake-secret' },
	})
	await db
		.prepare(
			"INSERT INTO user_integrations (user_id, name, platform_app_slug) VALUES ('review','work-mail','test-mail')",
		)
		.run()
	const newSlug = 'review-mail'
	const saved = await renamePlatformOauthApp({
		...context,
		slug: app.slug,
		newSlug,
		edit: { ...app, preview, label: 'Mail' },
	})
	expect(saved).toMatchObject({ slug: newSlug, preview, label: 'Mail' })
	expect(original.registrationRevision).toBeTruthy()
	expect(saved.registrationRevision).toBeTruthy()
	expect(saved.registrationRevision).not.toBe(original.registrationRevision)
	expect(await getPlatformOauthAppBySlug({ db, slug: app.slug })).toBeNull()
	expect(await getPlatformOauthAppBySlug({ db, slug: newSlug })).toEqual(saved)
	expect(
		await getPlatformOauthAppClientSecret({ ...context, slug: newSlug }),
	).toBe('fake-secret')
	expect(
		await db
			.prepare(
				"SELECT platform_app_slug FROM user_integrations WHERE name = 'work-mail' AND user_id='review'",
			)
			.first(),
	).toEqual({ platform_app_slug: newSlug })
})
