import { env, exports } from 'cloudflare:workers'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { ensurePackageAppLastOpenedTestSchema } from '#worker/test-support/package-app-last-opened-test-schema.ts'
import { expect, test } from 'vitest'
import runtimeWorker from '#worker/runtime-worker.ts'
import { ensureAuditEventsTestSchema } from '#worker/test-support/audit-events-test-schema.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import { packageAppHandoffQueryParam } from '#app/package-app-handoff.ts'
import { createVerifiedCustomHostnameResolver } from '#app/package-app-origin.ts'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'
import { silenceExpectedConsoleErrors } from '#worker/test-support/console-spies.ts'
import {
	ensurePackageSubscriptionTestSchema,
	insertWorkerFixtureGrant,
	ensureRbacTestSchema,
	seedAccount,
} from '#worker/test-support/workers-seed.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { ensurePackageAppCustomHostnamesTestSchema } from '#worker/test-support/package-app-custom-hostnames-test-schema.ts'
import {
	accessFixture,
	seedPackageAppAccessFixture,
} from '#worker/test-support/package-app-access-fixture.ts'

const appOrigin = 'https://app.kody.test:8788'
const packageAppOrigin = 'https://packages.isolated.test'
const ownerEmail = 'custom-host-owner@example.com'
const ownerUsername = 'customhost'
const customHostname = 'app.customer-test.example'
const customOrigin = `https://${customHostname}`
const packageId = 'pkg-custom-demo'

function configureOrigins() {
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.APP_BASE_URL = appOrigin
	mutableEnv.PACKAGE_APP_BASE_URL = packageAppOrigin
	mutableEnv.SENTRY_ENVIRONMENT = 'production'
}

async function workerFetch(url: string | URL, init: RequestInit = {}) {
	return await exports.default.fetch(
		new Request(url, { redirect: 'manual', ...init }),
	)
}

async function runtimeFetch(url: string, init: RequestInit = {}) {
	const ctx = createExecutionContext()
	const response = await runtimeWorker.fetch!(
		new Request(url, { redirect: 'manual', ...init }) as Request<
			unknown,
			IncomingRequestCfProperties
		>,
		env,
		ctx,
	)
	await waitOnExecutionContext(ctx)
	return response
}

async function seedOwnerSessionCookie() {
	await ensureAuditEventsTestSchema(env.AUDIT_DB)
	await ensurePackageAppLastOpenedTestSchema()
	await ensureRbacTestSchema(env.APP_DB)
	await ensurePackageSubscriptionTestSchema(env.APP_DB)
	await ensureOrgsTestSchema(env.APP_DB)
	try {
		await env.APP_DB.prepare(
			`ALTER TABLE users ADD COLUMN password_changed_at TEXT`,
		).run()
	} catch {
		// Column already present from an earlier seed in this suite.
	}
	for (const statement of [
		`CREATE TABLE IF NOT EXISTS permissions (
			id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
			action TEXT NOT NULL,
			entity TEXT NOT NULL,
			access TEXT NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS role_permissions (
			role_id INTEGER NOT NULL,
			permission_id INTEGER NOT NULL,
			PRIMARY KEY (role_id, permission_id)
		)`,
	]) {
		await env.APP_DB.prepare(statement).run()
	}
	await seedAccount({
		db: env.APP_DB,
		email: ownerEmail,
		username: ownerUsername,
	})
	setAuthSessionSecret(env.COOKIE_SECRET)
	const setCookie = await createAuthCookie(
		{
			stableUserId: testStableUserIdFromEmail(ownerEmail),
			email: ownerEmail,
			rememberMe: false,
		},
		true,
	)
	return setCookie.split(';')[0] ?? ''
}

async function ensureCustomHostnameSchema() {
	// Workers-unit D1 starts empty; suites create the tables they touch.
	// Production applies migration 0128. CREATE IF NOT EXISTS covers both.
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS feature_flags (
			key TEXT PRIMARY KEY NOT NULL,
			enabled INTEGER NOT NULL DEFAULT 0,
			rollout_percent INTEGER,
			note TEXT NOT NULL DEFAULT '',
			audience TEXT NOT NULL DEFAULT 'everyone',
			updated_by INTEGER,
			updated_at TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
		)`,
	).run()
	await ensurePackageAppCustomHostnamesTestSchema()
}

async function seedCustomHostnamePackage() {
	await ensureCustomHostnameSchema()
	const ownerId = testStableUserIdFromEmail(ownerEmail)
	const now = '2026-10-13T00:00:00.000Z'
	await env.APP_DB.prepare(
		`DELETE FROM package_app_custom_hostnames WHERE hostname = ?`,
	)
		.bind(customHostname)
		.run()
	await env.APP_DB.prepare(`DELETE FROM saved_packages WHERE id = ?`)
		.bind(packageId)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, search_text,
			source_id, has_app, hidden, is_private, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, '[]', NULL, ?, 1, 0, 1, ?, ?)`,
	)
		.bind(
			packageId,
			ownerId,
			`@${ownerUsername}/demo`,
			'demo',
			'Custom hostname package.',
			`source-${packageId}`,
			now,
			now,
		)
		.run()
	const owner = await env.APP_DB.prepare('SELECT id FROM orgs WHERE id = ?')
		.bind(ownerId)
		.first()
	if (owner) {
		await insertWorkerFixtureGrant(env.APP_DB, {
			orgId: ownerId,
			personId: ownerId,
			resourceType: 'app',
			resourceId: packageId,
			permissions: ['app:execute'],
		})
	}
	await env.APP_DB.prepare(
		`INSERT INTO package_app_custom_hostnames (
			id, hostname, binding_kind, package_id, org_id,
			hostname_status, ssl_status, verified_at, created_at, updated_at
		) VALUES (?, ?, 'app', ?, NULL, 'active', 'active', ?, ?, ?)`,
	)
		.bind(`host-${packageId}`, customHostname, packageId, now, now, now)
		.run()
}

/** A disabled row for the deleted `package-app-custom-domains` flag key. */
async function seedLeftoverDisabledFlagRow() {
	await ensureCustomHostnameSchema()
	await env.APP_DB.prepare(
		`INSERT INTO feature_flags (key, enabled, note, audience, updated_at)
		 VALUES ('package-app-custom-domains', 0, '', 'everyone', CURRENT_TIMESTAMP)
		 ON CONFLICT(key) DO UPDATE SET
			enabled = excluded.enabled,
			updated_at = CURRENT_TIMESTAMP`,
	).run()
}

async function deleteLeftoverFlagRow() {
	await env.APP_DB.prepare(
		`DELETE FROM feature_flags WHERE key = 'package-app-custom-domains'`,
	).run()
}

test('verified custom hostnames upgrade HTTP on runtime and single-worker ingress', async () => {
	configureOrigins()
	await seedOwnerSessionCookie()
	await seedCustomHostnamePackage()
	const request = new Request(customOrigin)
	const resolveCustomHostname = createVerifiedCustomHostnameResolver(
		request,
		env,
	)
	const mapping = resolveCustomHostname()
	expect(resolveCustomHostname()).toBe(mapping)
	await expect(mapping).resolves.toMatchObject({ hostname: customHostname })
	expect(resolveCustomHostname()).toBe(mapping)
	expect(createVerifiedCustomHostnameResolver(request, env)()).not.toBe(mapping)

	for (const fetch of [runtimeFetch, workerFetch]) {
		for (const [method, suffix] of [
			['GET', '/'],
			['HEAD', '/path?one=1'],
			['POST', '/a%2Fb?x=%2B&x=%20'],
		]) {
			const response = await fetch(`http://${customHostname}${suffix}`, {
				method,
			})
			expect(response.status).toBe(301)
			expect(response.headers.get('Location')).toBe(`${customOrigin}${suffix}`)
			expect(response.headers.get('Strict-Transport-Security')).toBeNull()
		}
	}
	const pendingHostname = 'pending.customer-test.example'
	await env.APP_DB.prepare(
		`INSERT INTO package_app_custom_hostnames (
			id, hostname, binding_kind, package_id, hostname_status, ssl_status,
			created_at, updated_at
		) VALUES ('host-pending', ?, 'app', ?, 'active', 'pending', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
	)
		.bind(pendingHostname, packageId)
		.run()
	const pending = await runtimeFetch(`http://${pendingHostname}/`)
	expect(pending.status).toBe(404)
	expect(pending.headers.get('Location')).toBeNull()
	expect(pending.headers.get('Strict-Transport-Security')).toBeNull()
	await env.APP_DB.prepare(
		'DELETE FROM package_app_custom_hostnames WHERE hostname = ?',
	)
		.bind(pendingHostname)
		.run()

	for (const path of ['acme-challenge', 'pki-validation']) {
		const challenge = await runtimeFetch(
			`http://${customHostname}/.well-known/${path}/token`,
		)
		expect(challenge.status).not.toBe(301)
		expect(challenge.headers.get('Strict-Transport-Security')).toBeNull()
	}
})

test('a leftover disabled row for the deleted flag key does not hide a verified custom hostname', async () => {
	configureOrigins()
	const sessionCookie = await seedOwnerSessionCookie()
	await seedCustomHostnamePackage()
	await seedLeftoverDisabledFlagRow()

	const unknownHost = await workerFetch('https://unknown-host.example.com/')
	expect(unknownHost.status).toBe(404)
	await expect(unknownHost.json()).resolves.toEqual({ error: 'not_found' })

	const appOriginResponse = await workerFetch(
		`${appOrigin}/@${ownerUsername}/packages/demo`,
		{ headers: { Cookie: sessionCookie } },
	)
	expect(appOriginResponse.status).toBe(302)
	const location = new URL(appOriginResponse.headers.get('Location') ?? '')
	expect(location.origin).toBe(customOrigin)
	expect(location.searchParams.get(packageAppHandoffQueryParam)).toBeTruthy()
	await deleteLeftoverFlagRow()
})

test('verified app custom host OAuth uses the configured Kody origin', async () => {
	configureOrigins()
	await seedCustomHostnamePackage()
	await ensureCustomHostnameSchema()

	const response = await workerFetch(
		`${customOrigin}${packageAppOauthPaths.login}?scope=profile`,
	)
	expect(response.status).toBe(302)
	expect(response.headers.get('Strict-Transport-Security')).toBe(
		'max-age=604800',
	)
	expect(new URL(response.headers.get('Location') ?? '').origin).toBe(appOrigin)
})

test('anonymous and signed-in outsiders are not redirected to an app custom hostname', async () => {
	configureOrigins()
	const sessionCookie = await seedOwnerSessionCookie()
	await seedCustomHostnamePackage()
	await ensureCustomHostnameSchema()
	const outsiderEmail = 'custom-host-outsider@example.com'
	await seedAccount({
		db: env.APP_DB,
		email: outsiderEmail,
		username: 'customoutsider',
	})
	setAuthSessionSecret(env.COOKIE_SECRET)
	const outsiderCookie = (
		await createAuthCookie(
			{
				stableUserId: testStableUserIdFromEmail(outsiderEmail),
				email: outsiderEmail,
				rememberMe: false,
			},
			true,
		)
	).split(';')[0]

	const packagePage = `${appOrigin}/@${ownerUsername}/demo`
	const anonymousGet = await workerFetch(
		`${appOrigin}/@${ownerUsername}/packages/demo?tab=1`,
	)
	const anonymousLogin = new URL(anonymousGet.headers.get('Location') ?? '')
	expect(anonymousGet.status).toBe(302)
	expect(anonymousLogin.origin).toBe(appOrigin)
	expect(anonymousLogin.pathname).toBe('/login')
	expect(anonymousLogin.href).not.toContain(customHostname)
	for (const [name, init, status] of [
		['outsider GET', { headers: { Cookie: outsiderCookie ?? '' } }, 302],
		['anonymous POST', { method: 'POST' }, 303],
		[
			'outsider POST',
			{ method: 'POST', headers: { Cookie: outsiderCookie ?? '' } },
			303,
		],
	] as const) {
		const response = await workerFetch(
			`${appOrigin}/@${ownerUsername}/packages/demo?tab=1`,
			init,
		)
		const location = response.headers.get('Location') ?? ''
		expect({ name, status: response.status, location }).toEqual({
			name,
			status,
			location: packagePage,
		})
		expect(location).not.toContain(customHostname)
	}

	// The owner still hands off onto the custom hostname.
	const ownerResponse = await workerFetch(
		`${appOrigin}/@${ownerUsername}/packages/demo`,
		{ headers: { Cookie: sessionCookie } },
	)
	expect(ownerResponse.status).toBe(302)
	expect(new URL(ownerResponse.headers.get('Location') ?? '').origin).toBe(
		customOrigin,
	)

	// A visitor who started on the app's own host returns there: the custom
	// hostname would hold the session and leave the app host signed out.
	const appHostResponse = await workerFetch(
		`${appOrigin}/@${ownerUsername}/packages/demo/open?__kody_app_host=1`,
		{ headers: { Cookie: sessionCookie } },
	)
	expect(appHostResponse.status).toBe(302)
	expect(new URL(appHostResponse.headers.get('Location') ?? '').origin).toBe(
		`https://demo--${ownerUsername}.packages.isolated.test`,
	)
})

test('a private app on its verified custom hostname serves at / behind the same host-only handoff', async () => {
	silenceExpectedConsoleErrors([
		'Package app handler failed:',
		'package-app-http-error',
	])
	configureOrigins()
	const sessionCookie = await seedOwnerSessionCookie()
	await seedCustomHostnamePackage()
	await ensureCustomHostnameSchema()
	const entryUrl = `${appOrigin}/@${ownerUsername}/packages/demo`

	const missingSession = await workerFetch(`${customOrigin}/`)
	expect(missingSession.status).toBe(403)
	expect(missingSession.headers.get('X-Kody-Handoff')).toBe('required')
	const missingSessionBody = await missingSession.text()
	expect(missingSessionBody).toContain(entryUrl)

	const appOriginResponse = await workerFetch(entryUrl, {
		headers: { Cookie: sessionCookie },
	})
	expect(appOriginResponse.status).toBe(302)
	const handoffLocation = new URL(
		appOriginResponse.headers.get('Location') ?? '',
	)
	expect(handoffLocation.origin).toBe(customOrigin)
	expect(handoffLocation.pathname).toBe('/')
	expect(
		handoffLocation.searchParams.get(packageAppHandoffQueryParam),
	).toBeTruthy()
	expect(handoffLocation.host).not.toContain(ownerUsername)

	const handoffResponse = await workerFetch(handoffLocation)
	expect(handoffResponse.status).toBe(302)
	const setCookies = handoffResponse.headers.getSetCookie()
	const setCookie =
		setCookies.find((cookie) =>
			cookie.startsWith('__Host-kody_pkg_session_'),
		) ?? ''
	expect(setCookie).toContain('__Host-kody_pkg_session_')
	expect(setCookie).not.toContain('Domain=')
	expect(setCookie).not.toMatch(/^__Host-kody_pkg_session=/)
	const cleanLocation = new URL(handoffResponse.headers.get('Location') ?? '')
	expect(cleanLocation.origin).toBe(customOrigin)
	expect(cleanLocation.pathname).toBe('/')
	expect(cleanLocation.searchParams.has(packageAppHandoffQueryParam)).toBe(
		false,
	)

	const packageSessionCookie = setCookie.split(';')[0] ?? ''
	const served = await workerFetch(`${customOrigin}/`, {
		headers: { Cookie: packageSessionCookie },
	})
	// Auth and mount are proven: session accepted on the custom host, no
	// handoff bounce. Workers-unit D1 does not seed a full package source, so
	// serve may 404 (missing app) or 500 (host-setup); either means we passed
	// the session gate. A 403/302 would mean handoff/session failed.
	expect([404, 500]).toContain(served.status)
	expect(served.headers.get('Strict-Transport-Security')).toBe('max-age=604800')
	expect(served.headers.get('X-Kody-Handoff')).toBeNull()
	expect(served.headers.get('Location')).toBeNull()
	// OPTIONS is a preflight, not a mutation, so a foreign Origin still reaches
	// the app gate. POST from that Origin stays blocked.
	const crossOriginOptions = await workerFetch(`${customOrigin}/`, {
		method: 'OPTIONS',
		headers: {
			Cookie: packageSessionCookie,
			Origin: 'https://example.com',
		},
	})
	expect(crossOriginOptions.headers.get('X-Kody-Handoff')).toBeNull()
	await expect(crossOriginOptions.text()).resolves.not.toContain(
		'Cross-origin mutating requests',
	)
	const crossOriginPost = await workerFetch(`${customOrigin}/`, {
		method: 'POST',
		headers: {
			Cookie: packageSessionCookie,
			Origin: 'https://example.com',
		},
	})
	expect(crossOriginPost.status).toBe(403)
	await expect(crossOriginPost.text()).resolves.toContain(
		'Cross-origin mutating requests to a package-app custom hostname are not allowed.',
	)
})

test('internet-visible apps skip an org-level custom hostname and go to the subdomain', async () => {
	configureOrigins()
	await seedPackageAppAccessFixture()
	await ensureCustomHostnameSchema()
	const { orgId, orgSlug, privateApp, publicApp } = accessFixture
	const orgHostname = 'apps.cost-org-test.example'
	const now = '2026-10-14T00:00:00.000Z'
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO package_app_custom_hostnames (
			id, hostname, binding_kind, package_id, org_id,
			hostname_status, ssl_status, verified_at, created_at, updated_at
		) VALUES ('host-cost-org', ?, 'org', NULL, ?, 'active', 'active', ?, ?, ?)`,
	)
		.bind(orgHostname, orgId, now, now, now)
		.run()

	const robots = await workerFetch(`https://${orgHostname}/robots.txt`)
	expect(robots.status).toBe(200)
	expect(robots.headers.get('Strict-Transport-Security')).toBe('max-age=604800')
	expect(robots.headers.get('x-kody-default')).toBe('robots.txt')
	await expect(robots.text()).resolves.toBe('User-agent: *\nAllow: /\n')

	// Session-gated apps still hand off to the org domain.
	const memberSession = await createAuthCookie(
		{
			stableUserId: testStableUserIdFromEmail(
				accessFixture.people.member.email,
			),
			email: accessFixture.people.member.email,
			rememberMe: false,
		},
		true,
	)
	const privateEntry = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${privateApp.slug}`,
		{ headers: { Cookie: memberSession.split(';')[0] ?? '' } },
	)
	expect(new URL(privateEntry.headers.get('Location') ?? '').host).toBe(
		orgHostname,
	)

	// The path-mount cutover retires `{handle}.kody.run/{app}/` only. The org
	// domain keeps serving its apps by path, so the handoff still lands.
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.PACKAGE_APP_PATH_MOUNT_CUTOVER_AT = '2020-01-01T00:00:00Z'
	try {
		const afterCutoverEntry = await workerFetch(
			`${appOrigin}/@${orgSlug}/packages/${privateApp.slug}`,
			{ headers: { Cookie: memberSession.split(';')[0] ?? '' } },
		)
		const handoffLocation = new URL(
			afterCutoverEntry.headers.get('Location') ?? '',
		)
		expect(handoffLocation.host).toBe(orgHostname)
		const handoff = await workerFetch(handoffLocation)
		expect(handoff.status).toBe(302)
		expect(
			new URL(handoff.headers.get('Location') ?? '', handoffLocation).host,
		).toBe(orgHostname)
	} finally {
		delete mutableEnv.PACKAGE_APP_PATH_MOUNT_CUTOVER_AT
	}

	// The org domain serves only session-gated apps. A signed-out visitor of
	// an internet-visible app is not redirected there or to the subdomain;
	// the page links at the subdomain.
	const publicEntry = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${publicApp.slug}`,
	)
	expect(publicEntry.status).toBe(200)
	expect(publicEntry.headers.get('Location')).toBeNull()
	const publicBody = await publicEntry.text()
	expect(publicBody).toContain(
		`https://${publicApp.slug}--${orgSlug}.packages.isolated.test/`,
	)
	expect(publicBody).not.toContain(orgHostname)
	const publicPost = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${publicApp.slug}`,
		{ method: 'POST' },
	)
	expect(publicPost.status).toBe(303)
	expect(new URL(publicPost.headers.get('Location') ?? '').origin).toBe(
		appOrigin,
	)

	await env.APP_DB.prepare(
		`DELETE FROM package_app_custom_hostnames WHERE id = 'host-cost-org'`,
	).run()
})
