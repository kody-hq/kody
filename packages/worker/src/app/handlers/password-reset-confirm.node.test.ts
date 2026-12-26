import { quoteSqlString } from '@kody-internal/shared/sql-literals.ts'
import { expect, test, vi } from 'vitest'
import type * as CloudflareEmail from '#app/email/cloudflare-email.ts'
import {
	createPasswordHash,
	verifyPassword,
} from '@kody-internal/shared/password-hash.ts'
import {
	createAppEnv,
	createMigratedDb,
	getCookiePair,
	seedUser,
} from '#worker/test-support/auth-provider-harness.ts'
import { logAuditEventSpy } from '#worker/test-support/audit-log-spy.ts'
import {
	createPasswordResetToken,
	hashPasswordResetToken,
} from '#worker/identity/password-reset-tokens.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { loadResolvedRequestAuth } from '#app/request-auth-cache.ts'
import { replaceBrowserSession } from '#app/auth-session-revocation.ts'

const mockSendCloudflareEmail = vi.fn(
	async (..._args: Parameters<typeof CloudflareEmail.sendCloudflareEmail>) => ({
		ok: true,
	}),
)

vi.mock('#app/email/cloudflare-email.ts', () => ({
	sendCloudflareEmail: (
		...args: Parameters<typeof CloudflareEmail.sendCloudflareEmail>
	) => mockSendCloudflareEmail(...args),
}))

const { confirmWebsitePasswordReset } =
	await import('#worker/identity/password-reset-operations.ts')

const emailConfig = {
	APP_BASE_URL: 'https://kody.codes',
	SYSTEM_EMAIL_DOMAIN: 'kody.codes',
	CLOUDFLARE_ACCOUNT_ID: 'account-id',
	CLOUDFLARE_API_BASE_URL: 'https://api.cloudflare.test',
	CLOUDFLARE_API_TOKEN: 'api-token',
}

test('password reset confirm clears TOTP, passkeys, and linked providers', async () => {
	const { sqlite, db } = createMigratedDb()
	const email = 'reset-owner@example.com'
	const passwordHash = await createPasswordHash('old-password-ok')
	const stableUserId = testStableUserIdFromEmail(email)
	const token = 'b'.repeat(64)
	const tokenHash = await hashPasswordResetToken(token)
	sqlite.exec(`
		INSERT INTO users (
			id, username, email, stable_user_id, password_hash, email_verified_at
		) VALUES (
			1,
			'reset-owner',
			${quoteSqlString(email)},
			${quoteSqlString(stableUserId)},
			${quoteSqlString(passwordHash)},
			CURRENT_TIMESTAMP
		);
		INSERT INTO verifications (
			type, target, secret, algorithm, digits, period, char_set
		) VALUES ('2fa', '1', 'RESETSECRET', 'SHA-1', 6, 30, '0123456789');
		INSERT INTO verifications (
			type, target, secret, algorithm, digits, period, char_set
		) VALUES ('2fa-verify', '1', 'PENDINGSECRET', 'SHA-1', 6, 30, '0123456789');
		INSERT INTO passkeys (
			id, aaguid, public_key, user_id, webauthn_user_handle, counter,
			device_type, backed_up, transports, name
		) VALUES (
			'reset-passkey', '00000000-0000-0000-0000-000000000000', 'cHVibGlj',
			1, 'd2ViYXV0aG4tdXNlcg', 0, 'multiDevice', 1, 'internal', 'laptop'
		);
		INSERT INTO oauth_connections (provider_name, provider_id, user_id, provider_display_name)
		VALUES ('github', 'reset-github', 1, 'reset-owner');
		INSERT INTO password_resets (user_id, token_hash, expires_at)
		VALUES (1, ${quoteSqlString(tokenHash)}, ${Date.now() + 60_000});
	`)

	const revokedGrantIds = new Array<string>()
	const env = createAppEnv(db, {
		...emailConfig,
		OAUTH_PROVIDER: {
			listUserGrants: async () => ({
				items: revokedGrantIds.includes('grant-1')
					? []
					: [{ id: 'grant-1', clientId: 'client-a' }],
			}),
			revokeGrant: async (grantId: string) => {
				revokedGrantIds.push(grantId)
			},
		},
	})

	const response = await confirmWebsitePasswordReset({
		env,
		body: { token, password: 'brand-new-password' },
		request: new Request('https://kody.codes/password-reset/confirm', {
			method: 'POST',
			body: JSON.stringify({
				token,
				password: 'brand-new-password',
			}),
		}),
		url: new URL('https://kody.codes/password-reset/confirm'),
	})

	expect(response.status).toBe(200)
	expect(response.data).toEqual({
		ok: true,
		requiresSignIn: false,
		redirectTo: '/account',
	})
	const cookie = response.headers.get('Set-Cookie')
	expect(cookie).toMatch(/^__Host-kody_session=/)
	expect(cookie).toContain('Secure')
	expect(cookie).toContain('HttpOnly')
	const auth = await loadResolvedRequestAuth(
		new Request('https://kody.codes/account', {
			headers: { Cookie: cookie!.split(';')[0]! },
		}),
		env,
	)
	expect(auth.user?.mcpUser.userId).toBe(stableUserId)
	expect(revokedGrantIds).toEqual(['grant-1'])

	const row = sqlite
		.prepare(`SELECT password_hash FROM users WHERE id = 1`)
		.get() as { password_hash: string }
	expect(await verifyPassword('brand-new-password', row.password_hash)).toBe(
		true,
	)
	expect(await verifyPassword('old-password-ok', row.password_hash)).toBe(false)
	expect(
		sqlite.prepare(`SELECT COUNT(*) AS count FROM password_resets`).get(),
	).toEqual({ count: 0 })
	expect(
		sqlite
			.prepare(`SELECT COUNT(*) AS count FROM verifications WHERE target = '1'`)
			.get(),
	).toEqual({ count: 0 })
	expect(
		sqlite
			.prepare(`SELECT COUNT(*) AS count FROM passkeys WHERE user_id = 1`)
			.get(),
	).toEqual({ count: 0 })
	expect(
		sqlite
			.prepare(
				`SELECT COUNT(*) AS count FROM oauth_connections WHERE user_id = 1`,
			)
			.get(),
	).toEqual({ count: 0 })
	expect(logAuditEventSpy).toHaveBeenCalledWith(
		expect.objectContaining({
			category: 'auth',
			action: 'password_reset_confirm',
			result: 'success',
			reason: 'two_factor=2;passkeys=1;oauth_connections=1',
		}),
	)
	const [, message] = mockSendCloudflareEmail.mock.calls[0]!
	expect((message as { to: string }).to).toBe(email)
	expect((message as { text: string }).text).toContain(
		'Two-factor authentication, passkeys, and linked sign-in providers were removed',
	)

	const replay = await confirmWebsitePasswordReset({
		env,
		body: { token, password: 'brand-new-password' },
		request: new Request('https://kody.codes/password-reset/confirm'),
		url: new URL('https://kody.codes/password-reset/confirm'),
	})
	expect(replay.status).toBe(400)
	expect(replay.headers.has('Set-Cookie')).toBe(false)
})

test.each(['success', 'concurrent sign-in', 'write failure'])(
	'password reset handles session replacement (%s)',
	async (outcome) => {
		const { sqlite, db } = createMigratedDb()
		const env = createAppEnv(db, {
			...emailConfig,
			OAUTH_PROVIDER: { listUserGrants: async () => ({ items: [] }) },
		})
		const original = 'original@example.test'
		const target = 'target@example.test'
		await seedUser(sqlite, { id: 1, email: original, username: 'original' })
		await seedUser(sqlite, { id: 2, email: target, username: 'target' })
		const { token } = await createPasswordResetToken({
			db,
			userId: 2,
			expiresAt: Date.now() + 60_000,
		})
		const url = new URL('https://kody.codes/reset-password')
		const request = (cookies: Array<string>) =>
			new Request(url, {
				method: 'POST',
				headers: { Cookie: cookies.map(getCookiePair).join('; ') },
			})
		const session = {
			email: original,
			stableUserId: testStableUserIdFromEmail(original),
			rememberMe: false,
		}
		const first = await replaceBrowserSession(request([]), env, session)
		if (!first) throw new Error('Expected the first sign-in to succeed')
		const current =
			outcome === 'concurrent sign-in'
				? await replaceBrowserSession(request(first), env, session)
				: first
		if (!current) throw new Error('Expected the other tab to sign in')
		if (outcome === 'write failure') {
			sqlite.exec(`CREATE TRIGGER reject_visit BEFORE INSERT ON revoked_auth_sessions
				BEGIN SELECT RAISE(ABORT, 'visit write failed'); END`)
		}
		const response = await confirmWebsitePasswordReset({
			env,
			request: request(first),
			body: { token, password: 'brand-new-password' },
			url,
		})
		expect(response.status).toBe(200)
		if (outcome !== 'write failure') {
			const previous = await loadResolvedRequestAuth(request(first), env)
			expect(previous.user).toBeNull()
		}
		if (outcome !== 'success') {
			expect(response.headers.has('Set-Cookie')).toBe(false)
			expect(response.data).toEqual({
				ok: true,
				requiresSignIn: true,
				redirectTo:
					'/login?intent=add-account&formError=password_reset_sign_in',
			})
			const auth = await loadResolvedRequestAuth(request(current), env)
			expect(auth.user?.mcpUser.userId).toBe(session.stableUserId)
			expect(
				sqlite.prepare('SELECT COUNT(*) AS count FROM password_resets').get(),
			).toEqual({ count: 0 })
			const targetUser = sqlite
				.prepare('SELECT password_hash FROM users WHERE id = 2')
				.get() as { password_hash: string }
			expect(
				await verifyPassword('brand-new-password', targetUser.password_hash),
			).toBe(true)
		} else {
			expect(response.data).toEqual({
				ok: true,
				requiresSignIn: false,
				redirectTo: '/account',
			})
			const auth = await loadResolvedRequestAuth(
				request(response.headers.getSetCookie()),
				env,
			)
			expect(auth.user?.mcpUser.userId).toBe(testStableUserIdFromEmail(target))
		}
	},
)
