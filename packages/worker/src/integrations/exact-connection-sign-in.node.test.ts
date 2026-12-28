import { emit, harness } from '#worker/test-support/connection-sign-in.ts'
import { expect, test, vi } from 'vitest'
import { persistConnectOauthTokens } from './connect-oauth-persist.ts'
import {
	resolveIntegrationAccessToken,
	resolveIntegrationRefreshToken,
} from './credentials.ts'
import { startIntegrationDeviceConnect } from './device-connect.ts'
import { upsertPlatformOauthApp } from './platform-apps.ts'
import {
	clearIntegrationRefreshToken,
	upsertIntegrationConnection,
} from './repo.ts'

async function setupPublishedSignIn() {
	const context = harness()
	const { db, input } = context
	const platformApp = await upsertPlatformOauthApp({
		db,
		env: input.env,
		app: {
			slug: 'messages',
			clientId: input.clientId,
			clientSecret: 'test-secret',
			authorizeUrl: 'https://account.example.org/authorize',
			deviceAuthorizationUrl: 'https://account.example.org/device',
			tokenUrl: input.tokenUrl,
			flow: 'confidential',
			usePkce: true,
			tokenOptions: { requireExactScopes: true },
			allowedScopes: ['mail.read', 'mail.write'],
			visibility: 'published',
		},
	})
	return { ...context, platformApp }
}

test('a delayed settings write cannot move or clear an exact grant even after an earlier name check', async () => {
	const { db, input, connection, snapshot, platformApp } =
		await setupPublishedSignIn()
	await expect(
		persistConnectOauthTokens({ ...input, platformApp, connectTarget: null }),
	).resolves.toMatchObject({ ok: true })
	const original = snapshot()
	await clearIntegrationRefreshToken({
		db,
		userId: connection.userId,
		name: connection.name,
	})
	expect(snapshot()).toEqual(original)
	await expect(
		upsertIntegrationConnection({
			db,
			row: {
				user_id: connection.userId,
				name: connection.name,
				app_slug: 'other-app',
				platform_app_slug: null,
				account_label: null,
				description: 'stale',
				scopes_json: '[]',
				required_hosts_json: '[]',
				connected_at: null,
				token_refreshed_at: null,
			},
		}),
	).rejects.toThrow(/already in use/)
	expect(snapshot()).toEqual(original)
	expect(await resolveIntegrationRefreshToken(connection)).toBe(
		'current-refresh',
	)
})

test('a registration requiring verified code grants cannot use device authorization', async () => {
	const { input, platformApp, snapshot } = await setupPublishedSignIn()
	const fetchImpl = vi.fn(async () => new Response(null, { status: 500 }))
	await expect(
		startIntegrationDeviceConnect({
			...input,
			platformAppSlug: platformApp.slug,
			fetchImpl,
		}),
	).resolves.toMatchObject({ ok: false, status: 400 })
	expect(fetchImpl).not.toHaveBeenCalled()
	expect(snapshot()).toEqual({ apps: [], connections: [] })
	expect(emit).not.toHaveBeenCalled()
})

test('changing the requested permission, narrowing the registration or disabling it prevents use of a saved exact grant', async () => {
	const { sqlite, input, connection, platformApp, snapshot } =
		await setupPublishedSignIn()
	await expect(
		persistConnectOauthTokens({ ...input, platformApp, connectTarget: null }),
	).resolves.toMatchObject({ ok: true })
	const initial = snapshot()
	await expect(persistConnectOauthTokens(input)).rejects.toThrow(/already/)
	expect(snapshot()).toEqual(initial)
	for (const edit of [
		`UPDATE user_integrations SET scopes_json='["mail.write"]'`,
		`UPDATE platform_oauth_apps SET allowed_scopes_json='["mail.write"]'`,
		'UPDATE platform_oauth_apps SET enabled=0',
		`UPDATE platform_oauth_apps SET token_options_json='{"futureOption":true}'`,
		`UPDATE user_integrations SET granted_scopes_json='["mail.read",false]'`,
		`UPDATE user_integrations SET granted_scopes_source='github-x-oauth-scopes'`,
	]) {
		sqlite.exec('SAVEPOINT before_edit')
		sqlite.exec(edit)
		await expect(resolveIntegrationAccessToken(connection)).rejects.toThrow(
			/current permissions/,
		)
		sqlite.exec('ROLLBACK TO before_edit; RELEASE before_edit')
		expect((await resolveIntegrationAccessToken(connection))?.accessToken).toBe(
			'current-access',
		)
	}
	expect(emit).toHaveBeenCalledTimes(1)
})
