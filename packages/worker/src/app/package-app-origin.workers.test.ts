import { env, exports } from 'cloudflare:workers'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { beforeEach, expect, test, vi } from 'vitest'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { ensurePackageAppCustomHostnamesTestSchema } from '#worker/test-support/package-app-custom-hostnames-test-schema.ts'
import { ensureAuditEventsTestSchema } from '#worker/test-support/audit-events-test-schema.ts'
import { createAuthCookie, setAuthSessionSecret } from '#app/auth-session.ts'
import {
	issueBrowserSession,
	signOutBrowserAccount,
	startBrowserAccountAdd,
	switchBrowserAccount,
} from '#app/browser-account-switch.ts'
import {
	createPackageCodeRequest,
	handlePackageAppRequest,
} from '#app/handlers/package-app.ts'
import { packageAppHandoffQueryParam } from '#app/package-app-handoff.ts'
import { packageAppHostEntryQueryParam } from '@kody-internal/shared/public-urls.ts'
import {
	approvePackageAppRun,
	listPackageAppRunApprovals,
	needsPackageAppRunConsent,
	removePackageAppRunApproval,
} from '#app/package-app-run-consent.ts'
import {
	personIdFromStored,
	ownerIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { invalidatePackageAppOwnerCache } from '#app/package-app-owner.ts'
import { buildUnmatchedPackageAppOriginPathMessage } from '#worker/package-runtime/package-app-synthetic.ts'
import {
	consoleError,
	silenceExpectedConsoleErrors,
	silenceExpectedConsoleWarns,
} from '#worker/test-support/console-spies.ts'
import {
	createPackageAppSessionCookie,
	readPackageAppSession,
} from '#app/package-app-session.ts'
import {
	accessFixture,
	accessFixtureOrigin,
	packageAppSessionCookieFor,
	seedAgentApiToken,
	seedPackageAppAccessFixture,
} from '#worker/test-support/package-app-access-fixture.ts'
import { ensureOrgsTestSchema } from '#worker/orgs/orgs-test-schema.ts'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import {
	ensurePackageSubscriptionTestSchema,
	ensureRbacTestSchema,
	seedAccount,
} from '#worker/test-support/workers-seed.ts'
import { revokeApiToken } from '#worker/api-tokens/service.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	buildPackageAppWorkerTemplateKvKey,
	buildPublishedSourceManifestSnapshotKvKey,
	writePublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import { runWithDeferredWork } from '#worker/deferred-work.ts'
import { packageAppAdmissionRecordKey } from '#worker/package-runtime/package-app-admission-invalidation.ts'
import { readPackageAppAdmission } from './package-app-admission.ts'
import { handlePackageAppOriginRequest } from './package-app-origin.ts'
import { packageAppVisitSessionFor } from './package-app-visit-authorization.ts'
import { runKodyGatewayFetch } from '#mcp/fetch-gateway.ts'
// Registers the runtime handler for in-process self-fetches, as in production.
import '#worker/package-app-http.ts'
import {
	packageAppAdmissionSnapshotKey,
	packageAppAdmissionSnapshotMaxAgeMs,
} from '#worker/package-runtime/package-app-admission-snapshot.ts'
import { invalidateInvokeContractFreshness } from '#worker/package-invocations/invoke-contract-cache.ts'
import { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import { resolveInternetVisibleApprovedCommit } from '#app/package-app-internet-visible.ts'
import {
	approvedCommitCache,
	invalidateApprovedCommit,
} from '#worker/package-capabilities/approved-commit-cache.ts'

// Different ports on purpose: swapping origins by mutating a `URL` keeps the
// original port, and identical ports would hide that.

beforeEach(async () => {
	await ensurePackageAppCustomHostnamesTestSchema()
})

const appOrigin = 'https://app.kody.test:8788'
const packageAppOrigin = 'https://packages.isolated.test'
const ownerEmail = 'pkg-owner@example.com'
const ownerUsername = 'pkg-owner'
// Hosted package apps are served from the owner's own subdomain of the
// package-app origin; the bare origin only redirects.
const ownerPackageAppOrigin = `https://${ownerUsername}.packages.isolated.test`
const ownerDemoAppOrigin = `https://demo--${ownerUsername}.packages.isolated.test`

/**
 * The generated `Env` types pin production var literals, so origin overrides go
 * through a mutable view of the same object the worker handler receives.
 */
function configureOrigins(input: {
	packageAppBaseUrl?: string
	runtime: 'production' | 'preview'
}) {
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.APP_BASE_URL = appOrigin
	mutableEnv.PACKAGE_APP_BASE_URL = input.packageAppBaseUrl
	mutableEnv.SENTRY_ENVIRONMENT = input.runtime
}

async function workerFetch(
	url: string | URL,
	init: RequestInit = {},
): Promise<Response> {
	// `redirect: 'manual'` keeps the entrypoint stub from following the
	// cross-origin hops this suite is asserting on.
	return await exports.default.fetch(
		new Request(url, { redirect: 'manual', ...init }),
	)
}

async function seedOwnerSessionCookie() {
	await ensureAuditEventsTestSchema(env.AUDIT_DB)
	await ensureRbacTestSchema(env.APP_DB)
	await ensurePackageSubscriptionTestSchema(env.APP_DB)
	// Session resolution joins the permission tables; without them every request
	// logs a role-lookup failure.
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

const teamOrgSlug = 'acme-apps'
const teamOwnerEmail = 'acme-boss@example.com'
const teamOwnerUsername = 'acme-boss'
const teamRunnerEmail = 'acme-runner@example.com'
const teamReaderEmail = 'acme-reader@example.com'
const teamGuestEmail = 'acme-guest@example.com'
const teamOrgId = testStableUserIdFromEmail('acme-apps-org@example.com')
const teamDemoAppOrigin = `https://demo--${teamOrgSlug}.packages.isolated.test`

async function sessionCookieFor(email: string) {
	setAuthSessionSecret(env.COOKIE_SECRET)
	const setCookie = await createAuthCookie(
		{
			stableUserId: testStableUserIdFromEmail(email),
			email,
			rememberMe: false,
		},
		true,
	)
	return setCookie.split(';')[0] ?? ''
}

async function seedTeamOrgPackageAppFixture() {
	await ensureAuditEventsTestSchema(env.AUDIT_DB)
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
	for (const [email, username] of [
		[teamOwnerEmail, teamOwnerUsername],
		[teamRunnerEmail, 'acme-runner'],
		[teamReaderEmail, 'acme-reader'],
		[teamGuestEmail, 'acme-guest'],
	] as const) {
		await seedAccount({ db: env.APP_DB, email, username })
	}
	const now = '2026-10-14T00:00:00.000Z'
	const ownerId = testStableUserIdFromEmail(teamOwnerEmail)
	const runnerId = testStableUserIdFromEmail(teamRunnerEmail)
	const readerId = testStableUserIdFromEmail(teamReaderEmail)
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO orgs (id, slug, display_name, plan, created_at, updated_at)
		 VALUES (?, ?, 'Acme Apps', 'free', ?, ?)`,
	)
		.bind(teamOrgId, teamOrgSlug, now, now)
		.run()
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO handles (handle, org_id, created_at) VALUES (?, ?, ?)`,
	)
		.bind(teamOrgSlug, teamOrgId, now)
		.run()
	for (const [personId, role] of [
		[ownerId, 'owner'],
		[runnerId, 'member'],
		[readerId, 'member'],
	] as const) {
		await env.APP_DB.prepare(
			`INSERT OR IGNORE INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, ?, ?)`,
		)
			.bind(teamOrgId, personId, role, now)
			.run()
	}
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO grants (
			id, org_id, resource_type, resource_id, subject_type, subject_id,
			preset, created_by_user_id, created_at, updated_at
		) VALUES (?, ?, 'org', ?, 'user', ?, 'use', ?, ?, ?)`,
	)
		.bind(
			'grant-acme-apps-execute',
			teamOrgId,
			teamOrgId,
			runnerId,
			ownerId,
			now,
			now,
		)
		.run()
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO grant_permissions (grant_id, permission)
		 VALUES (?, 'app:execute')`,
	)
		.bind('grant-acme-apps-execute')
		.run()
}

async function outcome(response: Response) {
	return { status: response.status, body: await response.text() }
}

test.each([
	['default', ownerDemoAppOrigin],
	['admin', `https://admin--demo--${ownerUsername}.packages.isolated.test`],
] as const)(
	'a Kody frame for %s scopes its handoff to one app origin and a partitioned visit',
	async (name, origin) => {
		const appId = name === 'default' ? null : name
		silenceExpectedConsoleWarns(['Package app handoff rejected.'])
		configureOrigins({
			packageAppBaseUrl: packageAppOrigin,
			runtime: 'production',
		})
		const Cookie = await seedOwnerSessionCookie()
		const slug = appId ? 'demo@' + appId : 'demo'
		const entry = `${appOrigin}/@${ownerUsername}/packages/${encodeURIComponent(slug)}/open?__kody_embed=1`
		const frame = { 'Sec-Fetch-Dest': 'iframe' }
		for (const site of ['cross-site', 'same-site', 'none']) {
			const denied = await workerFetch(entry, {
				headers: { Cookie, ...frame, 'Sec-Fetch-Site': site },
			})
			expect(await denied.text()).not.toContain('<iframe')
			expect(denied.headers.has('Location')).toBe(false)
		}
		const headers = { Cookie, ...frame, 'Sec-Fetch-Site': 'same-origin' }
		for (const invalid of [
			entry.replace('/open?', '?'),
			entry.replace('/open?', '/open/extra?'),
			entry + '&next=private',
		]) {
			expect(
				await (await workerFetch(invalid, { headers })).text(),
			).not.toContain('<iframe')
		}
		const signedOut = await workerFetch(entry, {
			headers: { ...frame, 'Sec-Fetch-Site': 'same-origin' },
		})
		expect(signedOut.headers.get('Location')).toBeNull()
		expect(await signedOut.text()).toContain('data-kody-launch="unavailable"')
		const wrapper = await workerFetch(entry, { headers })
		expect(wrapper.headers.get('Cache-Control')).toContain('no-store')
		expect(wrapper.headers.get('Content-Security-Policy')).toContain(
			`frame-src ${origin}`,
		)
		expect(wrapper.headers.get('Content-Security-Policy')).toContain(
			"frame-ancestors 'self'",
		)
		const markup = await wrapper.text()
		expect(markup).toContain(
			'sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"',
		)
		const target = new URL(
			/<iframe\s+[^>]*\bsrc="([^"]+)"/.exec(markup)?.[1] ?? '',
		)
		expect(target.origin).toBe(origin)
		expect(target.searchParams.has('__kody_embed')).toBe(false)
		expect(target.searchParams.has(packageAppHandoffQueryParam)).toBe(true)
		// A top-level navigation cannot redeem or burn a frame handoff.
		expect((await workerFetch(target)).headers.getSetCookie()).toEqual([])
		const exchange = await workerFetch(target, { headers: frame })
		expect(exchange.status).toBe(302)
		expect(exchange.headers.get('Location')).toBe(origin + '/')
		const [cookie = '', clearUnpartitioned] = exchange.headers.getSetCookie()
		expect(cookie).toMatch(/^__Host-kody_pkg_session_\S+_frame=/)
		expect(clearUnpartitioned?.split('=')[0]).toBe(cookie.split('=')[0])
		expect(clearUnpartitioned).not.toContain('Partitioned')
		expect(clearUnpartitioned).toContain('Max-Age=0')
		for (const attr of ['HttpOnly', 'Secure', 'SameSite=None', 'Partitioned']) {
			expect(cookie).toContain(attr)
		}
		const visit = await readPackageAppSession({
			env,
			request: new Request(origin, {
				headers: {
					...frame,
					Referer: appOrigin + '/',
					Cookie: cookie.split(';')[0]!,
				},
			}),
			slug,
		})
		expect(visit?.session.frame?.origin).toBe(origin)
		const runtimeVisit = packageAppVisitSessionFor({
			parsed: visit!,
			handle: ownerUsername,
			kodyId: 'demo',
			packageAppId: appId,
		})
		expect(runtimeVisit.packageAppId ?? null).toBe(appId)
		expect(runtimeVisit.frame?.activationId).toBe(
			visit!.session.frame!.activationId,
		)
		const missing = new URL(target)
		missing.searchParams.set(packageAppHandoffQueryParam, '')
		const rejected = await workerFetch(missing, {
			headers: {
				...frame,
				Referer: appOrigin + '/',
				Cookie: cookie.split(';')[0]!,
			},
		})
		expect(rejected.status).toBe(403)
		expect(rejected.headers.get('X-Kody-Handoff')).toBe('rejected')
	},
)

test('switching accounts starts a new authorized frame visit or keeps the host out of the page', async () => {
	silenceExpectedConsoleWarns(['Package app handoff rejected.'])
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	await ensurePackageAppOauthGrantsTable()
	await ensureUsersTestSchema({ db: env.APP_DB, columns: ['avatar_key'] })
	const { orgSlug, publicApp, people } = accessFixture
	const entry = `${appOrigin}/@${orgSlug}/packages/${publicApp.slug}/open?__kody_embed=1`
	const frame = { 'Sec-Fetch-Dest': 'iframe' }
	const open = async (Cookie: string) => {
		const wrapper = await workerFetch(entry, {
			headers: {
				...frame,
				'Sec-Fetch-Site': 'same-origin',
				Cookie,
			},
		})
		return wrapper.text()
	}
	const start = async (account: string) =>
		new URL(
			/<iframe\s+[^>]*\bsrc="([^"]+)"/.exec(await open(account))?.[1] ?? '',
		)
	const exchange = (target: URL, Cookie: string) =>
		workerFetch(target, {
			headers: { ...frame, Referer: appOrigin + '/', Cookie },
		})
	const visitAs = async (
		email: string,
		account: string,
		previousCookie = '',
	) => {
		const person = testStableUserIdFromEmail(email)
		await approvePackageAppRun(
			env.APP_DB,
			personIdFromStored(person),
			publicApp.id,
		)
		const target = await start(account)
		const response = await exchange(target, previousCookie)
		expect(response.status).toBe(302)
		const cookie = response.headers.getSetCookie()[0]?.split(';')[0] ?? ''
		if (previousCookie) {
			const previousName = previousCookie.split('=')[0]!
			expect(cookie.split('=')[0]).not.toBe(previousName)
			expect(response.headers.getSetCookie()).toContainEqual(
				expect.stringContaining(previousName + '=;'),
			)
		}
		const visit = await readPackageAppSession({
			env,
			request: new Request(response.headers.get('Location')!, {
				headers: { ...frame, Referer: appOrigin + '/', Cookie: cookie },
			}),
			slug: publicApp.slug,
		})
		expect(visit?.session.stableUserId).toBe(person)
		const me = (Cookie = cookie) =>
			workerFetch(new URL('/-/auth/me', target), {
				headers: { 'Sec-Fetch-Site': 'same-origin', Cookie },
			})
		expect(await (await me()).json()).toMatchObject({ userId: person })
		return { account, person, cookie, me }
	}
	const browser = (Cookie: string) =>
		new Request(appOrigin, { headers: { Cookie } })
	const cookieHeader = (cookies: Array<string>) =>
		cookies.map((cookie) => cookie.split(';')[0]).join('; ')
	const owner = await visitAs(
		people.owner.email,
		await sessionCookieFor(people.owner.email),
	)
	const delayed = await start(owner.account)
	const intent = await startBrowserAccountAdd(
		browser(owner.account),
		env,
		owner.person,
		undefined,
	)
	const added = await issueBrowserSession(
		browser(cookieHeader([owner.account, intent])),
		env,
		{
			email: people.member.email,
			stableUserId: testStableUserIdFromEmail(people.member.email),
			rememberMe: false,
		},
	)
	expect((await owner.me()).status).toBe(401)
	const member = await visitAs(
		people.member.email,
		cookieHeader(added),
		owner.cookie,
	)
	// An already authorized owner response might reach the browser last.
	// Its Set-Cookie cannot displace the new visit, in either header order.
	for (const cookies of [
		[owner.cookie, member.cookie],
		[member.cookie, owner.cookie],
	]) {
		expect(await (await member.me(cookieHeader(cookies))).json()).toMatchObject(
			{
				userId: member.person,
			},
		)
	}
	// The owner stays signed in, but a late launch cannot replace the member.
	const rejected = await exchange(delayed, member.cookie)
	expect(rejected.status).toBe(403)
	expect(rejected.headers.get('X-Kody-Handoff')).toBe('rejected')
	expect(rejected.headers.getSetCookie()).toEqual([])
	expect((await owner.me()).status).toBe(401)
	expect(await (await member.me()).json()).toMatchObject({
		userId: member.person,
	})
	const switched = await switchBrowserAccount(
		browser(member.account),
		env,
		member.person,
		0,
		owner.person,
	)
	const restored = await visitAs(
		people.owner.email,
		cookieHeader(switched),
		member.cookie,
	)
	expect((await member.me()).status).toBe(401)
	expect((await owner.me()).status).toBe(401)
	const inFlight = await start(restored.account)
	await signOutBrowserAccount(
		browser(restored.account),
		env,
		owner.person,
		false,
	)
	expect((await restored.me()).status).toBe(401)
	const signedOut = await exchange(inFlight, restored.cookie)
	expect(signedOut.status).toBe(403)
	expect(signedOut.headers.getSetCookie()).toEqual([])
	// The collaborator can run a different app in this workspace.
	const unavailable = await open(
		await sessionCookieFor(people.collaborator.email),
	)
	expect(unavailable).toContain('data-kody-launch="unavailable"')
	expect(unavailable).not.toContain('<iframe')
})

test('hosted package apps move to their own host behind a single-use handoff', async () => {
	silenceExpectedConsoleWarns(['Package app handoff rejected.'])
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	const sessionCookie = await seedOwnerSessionCookie()
	const entryUrl = `${appOrigin}/@${ownerUsername}/packages/demo/open/report`
	const legacyEntryUrl = `${appOrigin}/@${ownerUsername}/packages/demo/report`

	// 1. The app origin never executes package code: /open mints a handoff token
	// and redirects to the app's own {leaf}--{handle} host, which serves the app
	// at its root. Query preserved. Bare /packages/{name}/… still hands off for
	// old links.
	const appOriginResponse = await workerFetch(`${entryUrl}?tab=1`, {
		headers: { Cookie: sessionCookie },
	})
	expect(appOriginResponse.status).toBe(302)
	const handoffLocation = new URL(
		appOriginResponse.headers.get('Location') ?? '',
	)
	expect(handoffLocation.origin).toBe(ownerDemoAppOrigin)
	expect(handoffLocation.pathname).toBe('/report')
	expect(handoffLocation.searchParams.get('tab')).toBe('1')
	const handoffToken = handoffLocation.searchParams.get(
		packageAppHandoffQueryParam,
	)
	expect(handoffToken).toBeTruthy()
	const bareMountHandoff = await workerFetch(`${legacyEntryUrl}?tab=1`, {
		headers: { Cookie: sessionCookie },
	})
	expect(bareMountHandoff.status).toBe(302)
	expect(new URL(bareMountHandoff.headers.get('Location') ?? '').pathname).toBe(
		'/report',
	)

	// 2. The owner subdomain exchanges the token for its own host-scoped cookie,
	// then bounces to the clean URL so the token stops travelling. The secure
	// cookie uses the `__Host-` prefix, so browsers refuse any variant carrying a
	// `Domain` attribute (cookie tossing from sibling subdomains).
	const handoffResponse = await workerFetch(handoffLocation)
	expect(handoffResponse.status).toBe(302)
	const setCookies = handoffResponse.headers.getSetCookie()
	const setCookie =
		setCookies.find((cookie) =>
			cookie.startsWith('__Host-kody_pkg_session_'),
		) ?? ''
	const cookieAttributes = [
		'__Host-kody_pkg_session_',
		'HttpOnly',
		'SameSite=Lax',
		'Secure',
		'Path=/',
	]
	expect(cookieAttributes.filter((part) => !setCookie.includes(part))).toEqual(
		[],
	)
	expect(setCookie).not.toContain('Domain=')
	expect(setCookie).not.toMatch(/^__Host-kody_pkg_session=/)
	const packageSessionMaxAge = Number(/Max-Age=(\d+)/.exec(setCookie)?.[1])
	// Fresh non-remember-me `kody_session` is 7 days; the exchanged cookie
	// inherits that remaining time rather than a fixed 12-hour cap.
	expect(packageSessionMaxAge).toBeGreaterThan(7 * 24 * 60 * 60 - 30)
	expect(packageSessionMaxAge).toBeLessThanOrEqual(7 * 24 * 60 * 60)
	const cleanLocation = new URL(handoffResponse.headers.get('Location') ?? '')
	expect(cleanLocation.origin).toBe(ownerDemoAppOrigin)
	expect(cleanLocation.searchParams.has(packageAppHandoffQueryParam)).toBe(
		false,
	)
	expect(cleanLocation.searchParams.get('tab')).toBe('1')
	const packageSessionCookie = setCookie.split(';')[0] ?? ''
	const withPackageSession = (headers: Record<string, string> = {}) => ({
		headers: { Cookie: packageSessionCookie, ...headers },
	})

	// 3. With the package-app session, requests reach package-app serving: the
	// org named in the host is resolved and the saved package lookup 404s (none
	// is seeded), which is distinct from the origin-level 404 below. A stale or
	// forged token next to a valid session is ignored and stripped before
	// serving. Sibling subdomains are same-site, so a Lax cookie would attach
	// to their cross-origin requests: a mutating request whose Origin is not
	// this subdomain is rejected before package code runs; same-origin passes.
	const staleTokenUrl = new URL(cleanLocation)
	staleTokenUrl.searchParams.set(packageAppHandoffQueryParam, `${handoffToken}`)
	const servingCases: Array<{
		name: string
		url: URL
		method?: string
		origin?: string
	}> = [
		{ name: 'clean URL', url: cleanLocation },
		{ name: 'stale token', url: staleTokenUrl },
		{
			name: 'same-origin POST',
			url: cleanLocation,
			method: 'POST',
			origin: ownerDemoAppOrigin,
		},
		{
			name: 'cross-origin OPTIONS',
			url: cleanLocation,
			method: 'OPTIONS',
			origin: 'https://other-user.packages.isolated.test',
		},
	]
	for (const { name, url, method, origin } of servingCases) {
		const response = await workerFetch(url, {
			...(method ? { method } : {}),
			...withPackageSession(origin ? { Origin: origin } : {}),
		})
		const { status, body } = await outcome(response)
		expect({ name, status }).toEqual({ name, status: 404 })
		expect(body).toContain('Saved package app not found')
	}
	// A session on a handle with no org cannot invent an owner — fail closed
	// the same way a missing package-app session does.
	const otherUserSubdomain = await workerFetch(
		'https://other-user.packages.isolated.test/packages/demo',
		withPackageSession(),
	)
	expect(otherUserSubdomain.status).toBe(403)
	expect(otherUserSubdomain.headers.get('X-Kody-Handoff')).toBe('required')

	const crossOriginPost = await workerFetch(cleanLocation, {
		method: 'POST',
		...withPackageSession({
			Origin: 'https://other-user.packages.isolated.test',
		}),
	})
	expect(crossOriginPost.status).toBe(403)
	await expect(crossOriginPost.text()).resolves.toContain(
		'Cross-origin mutating requests',
	)

	// CORS does not cover WebSockets, so a cross-origin realtime upgrade that
	// carries the Lax session cookie is refused like a mutating request.
	const crossOriginUpgrade = await workerFetch(
		new URL('/demo/ws', cleanLocation),
		withPackageSession({
			Upgrade: 'websocket',
			Origin: 'https://other-user.packages.isolated.test',
		}),
	)
	expect(crossOriginUpgrade.status).toBe(403)
	await expect(crossOriginUpgrade.text()).resolves.toContain(
		'Cross-origin mutating requests',
	)
	const sameOriginUpgrade = await workerFetch(
		new URL('/demo/ws', cleanLocation),
		withPackageSession({ Upgrade: 'websocket', Origin: ownerDemoAppOrigin }),
	)
	expect(sameOriginUpgrade.status).toBe(404)

	// 4. The package-app session is re-checked against the account on every
	// request, so suspension and password changes revoke package-app access too.
	const ownerStableUserId = testStableUserIdFromEmail(ownerEmail)
	for (const [column, value] of [
		['suspended_at', new Date().toISOString()],
		['password_changed_at', new Date(Date.now() + 1000).toISOString()],
	] as const) {
		await env.APP_DB.prepare(`UPDATE users SET ${column} = ? WHERE email = ?`)
			.bind(value, ownerEmail)
			.run()
		invalidatePackageAppOwnerCache({ stableUserId: ownerStableUserId })
		const revoked = await workerFetch(cleanLocation, withPackageSession())
		expect({ column, status: revoked.status }).toEqual({ column, status: 403 })
		await env.APP_DB.prepare(
			`UPDATE users SET ${column} = NULL WHERE email = ?`,
		)
			.bind(ownerEmail)
			.run()
		invalidatePackageAppOwnerCache({ stableUserId: ownerStableUserId })
	}

	// 5. Replaying the consumed token is refused, and so is any request without a
	// package-app session. Both terminate here (never a redirect back to the app
	// origin) so a browser that drops the cookie cannot ping-pong between hosts.
	// The terminal page links to the app-origin entry path that restarts the
	// handoff. A presented-but-rejected token is not a cookie problem.
	const replayed = await workerFetch(handoffLocation)
	expect(replayed.status).toBe(403)
	expect(replayed.headers.get('Location')).toBeNull()
	expect(replayed.headers.get('X-Kody-Handoff')).toBe('rejected')
	const replayedBody = await replayed.text()
	expect(replayedBody).toContain(entryUrl)
	expect(replayedBody).toContain(
		'the package-app domain did not accept the token',
	)
	const missingSession = await workerFetch(cleanLocation)
	expect(missingSession.status).toBe(403)
	expect(missingSession.headers.get('X-Kody-Handoff')).toBe('required')
	const missingSessionBody = await missingSession.text()
	expect(missingSessionBody).toContain(entryUrl)
	expect(missingSessionBody).toContain('your browser is refusing this site')
	const rejectedJson = await workerFetch(cleanLocation, {
		headers: { Accept: 'application/json' },
	})
	expect(rejectedJson.status).toBe(403)
	await expect(rejectedJson.json()).resolves.toMatchObject({
		error: 'Package app session required',
	})

	// 6. Nothing first-party is reachable on the package-app domain (bare origin
	// or user subdomain), and hostnames that are not a valid username label fail
	// closed: wildcard DNS routes them here, but nothing serves.
	const unmatchedUrls = [
		...[packageAppOrigin, ownerPackageAppOrigin].flatMap((origin) =>
			[
				`/@${ownerUsername}/webhooks/demo/sentry/secret`,
				`/@${ownerUsername}/connectors/home/instance`,
				'/-/unknown',
				'/.well-known/unknown',
			].map((path) => `${origin}${path}`),
		),
		...['/account/secrets.json', '/login', '/mcp', '/session'].map(
			(path) => `${packageAppOrigin}${path}`,
		),
		'https://nested.label.packages.isolated.test/packages/demo',
		'https://Bad_Label.packages.isolated.test/packages/demo',
		'https://xy.packages.isolated.test/packages/demo',
	]
	const unmatched = buildUnmatchedPackageAppOriginPathMessage()
	for (const url of unmatchedUrls) {
		const response = await workerFetch(url, {
			headers: { Cookie: `${packageSessionCookie}; ${sessionCookie}` },
		})
		expect({ url, ...(await outcome(response)) }).toEqual({
			url,
			status: 404,
			body: unmatched,
		})
	}

	// 7. Legacy path-based URLs on the bare package-app origin redirect to the
	// app's own host (dropping any handoff token, keeping the query).
	const legacyUrl = new URL(
		`${packageAppOrigin}/@${ownerUsername}/packages/demo/report?tab=1`,
	)
	legacyUrl.searchParams.set(packageAppHandoffQueryParam, 'stale-token')
	const legacyResponse = await workerFetch(legacyUrl)
	expect(legacyResponse.status).toBe(302)
	expect(legacyResponse.headers.get('Location')).toBe(
		`${ownerDemoAppOrigin}/report?tab=1`,
	)

	// 8. The bare package-app origin and a bare user subdomain are plausible
	// bookmarks; send them home.
	for (const origin of [packageAppOrigin, ownerPackageAppOrigin]) {
		const rootResponse = await workerFetch(`${origin}/`)
		expect(rootResponse.status).toBe(302)
		expect(rootResponse.headers.get('Location')).toBe(`${appOrigin}/`)
	}

	// 9. The package-app session is not an app session. A session-gated app
	// sends an anonymous visitor to login on the app origin, not to the
	// package-app host.
	const appOriginWithPackageCookie = await workerFetch(
		`${appOrigin}/@${ownerUsername}/packages/demo`,
		withPackageSession(),
	)
	expect(appOriginWithPackageCookie.status).toBe(302)
	const packageCookieLogin = new URL(
		appOriginWithPackageCookie.headers.get('Location') ?? '',
	)
	expect(packageCookieLogin.origin).toBe(appOrigin)
	expect(packageCookieLogin.pathname).toBe('/login')

	// 10. A signed-in visitor on the owner-only handoff mount is sent to the
	// saved-package page (`/@{username}/{kodyId}`), not a "not found" 404.
	const visitorOnHandoffMount = await workerFetch(
		`${appOrigin}/@other-user/packages/demo/report`,
		{ headers: { Cookie: sessionCookie } },
	)
	expect(visitorOnHandoffMount.status).toBe(302)
	expect(visitorOnHandoffMount.headers.get('Location')).toBe(
		`${appOrigin}/@other-user/demo`,
	)
})

test('a package app serves at the root of its own {leaf}--{handle} host and signs in back to it', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	const sessionCookie = await seedOwnerSessionCookie()
	const appHostOrigin = `https://demo--${ownerUsername}.packages.isolated.test`

	// 1. No session: the terminal page links to the app origin, marked so the
	// handoff comes back to this host instead of the owner's shared subdomain.
	const signedOut = await workerFetch(`${appHostOrigin}/report?tab=1`, {
		headers: { Accept: 'application/json' },
	})
	expect(signedOut.status).toBe(403)
	const nextStep = ((await signedOut.json()) as { next_step: string }).next_step
	const entryUrl = new URL(
		/https:\/\/\S+/.exec(nextStep)?.[0].replace(/\.$/, '') ?? '',
	)
	expect(`${entryUrl.origin}${entryUrl.pathname}`).toBe(
		`${appOrigin}/@${ownerUsername}/packages/demo/open/report`,
	)
	expect(entryUrl.searchParams.get('tab')).toBe('1')

	// 2. The app origin hands off to the app host root: no `/demo` prefix, the
	// query is kept and the marker does not reach the app.
	const appOriginResponse = await workerFetch(entryUrl, {
		headers: { Cookie: sessionCookie },
	})
	expect(appOriginResponse.status).toBe(302)
	const handoffLocation = new URL(
		appOriginResponse.headers.get('Location') ?? '',
	)
	expect(handoffLocation.origin).toBe(appHostOrigin)
	expect(handoffLocation.pathname).toBe('/report')
	expect([...handoffLocation.searchParams.keys()].sort()).toEqual(
		[packageAppHandoffQueryParam, 'tab'].sort(),
	)

	// An unmarked entry URL hands off to the same app host, never the owner's
	// shared subdomain.
	const unmarked = new URL(entryUrl)
	unmarked.search = ''
	const unmarkedResponse = await workerFetch(unmarked, {
		headers: { Cookie: sessionCookie },
	})
	expect(new URL(unmarkedResponse.headers.get('Location') ?? '').origin).toBe(
		appHostOrigin,
	)

	// 3. The app host exchanges the token for its own host-only cookie.
	const handoffResponse = await workerFetch(handoffLocation)
	expect(handoffResponse.status).toBe(302)
	const setCookie =
		handoffResponse.headers
			.getSetCookie()
			.find((cookie) => cookie.startsWith('__Host-kody_pkg_session_')) ?? ''
	expect(setCookie).not.toContain('Domain=')
	const cleanLocation = new URL(handoffResponse.headers.get('Location') ?? '')
	expect(cleanLocation.toString()).toBe(`${appHostOrigin}/report?tab=1`)
	const packageSessionCookie = setCookie.split(';')[0] ?? ''

	// 4. With the session, requests reach package-app serving for the app named
	// by the host (none is seeded, so the saved package lookup 404s). A
	// cross-origin mutating request, including one from the owner's shared
	// subdomain, is refused before package code runs.
	const served = await outcome(
		await workerFetch(cleanLocation, {
			headers: { Cookie: packageSessionCookie },
		}),
	)
	expect(served.status).toBe(404)
	expect(served.body).toContain('Saved package app not found')
	const crossOrigin = await workerFetch(cleanLocation, {
		method: 'POST',
		headers: { Cookie: packageSessionCookie, Origin: ownerPackageAppOrigin },
	})
	expect(crossOrigin.status).toBe(403)

	// 5. Platform routes stay under `/-/`, and labels that are not an app host
	// fail closed.
	expect((await workerFetch(`${appHostOrigin}/-/health`)).status).toBe(200)
	expect(
		(await workerFetch(`https://xn--${ownerUsername}.packages.isolated.test/`))
			.status,
	).toBe(404)
})

test('production package apps fail closed when origin isolation is missing or unsafe', async () => {
	for (const packageAppBaseUrl of [
		undefined,
		appOrigin,
		'https://packages.kody.test',
	]) {
		configureOrigins({ packageAppBaseUrl, runtime: 'production' })
		const response = await workerFetch(
			`${appOrigin}/@${ownerUsername}/packages/demo`,
		)

		expect(response.status).toBe(500)
		expect(response.headers.get('Cache-Control')).toBe('no-store')
		expect(response.headers.get('Location')).toBeNull()
		await expect(response.text()).resolves.toContain(
			'Hosted package apps are unavailable.',
		)
	}

	// Defense in depth: even a future routing regression cannot call the inline
	// handler in production when the separate origin itself is configured safely.
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	consoleError.mockImplementation(() => {})
	const inlineResponse = await handlePackageAppRequest(
		new Request(`${appOrigin}/@${ownerUsername}/packages/demo`),
		env,
	)
	expect(consoleError).toHaveBeenCalledWith(
		'package-app-http-error',
		expect.objectContaining({
			status: 500,
			phase: 'inline-disabled',
			pathname: `/@${ownerUsername}/packages/demo`,
			runtimeRunId: null,
		}),
	)
	expect(inlineResponse.status).toBe(500)
	await expect(inlineResponse.text()).resolves.toContain(
		'Inline package-app serving is disabled in production.',
	)
})

test('createPackageCodeRequest drops credential headers in the workers runtime', async () => {
	const packageCodeRequest = createPackageCodeRequest(
		new Request(`${ownerPackageAppOrigin}/packages/demo/save`, {
			method: 'POST',
			headers: {
				Cookie: 'kody_session=owner; __Host-kody_pkg_session_testhash=package',
				Authorization: 'Bearer owner-token',
				'Proxy-Authorization': 'Basic owner',
				'X-Kody-Connector-Session-Key': 'internal',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ hello: 'world' }),
		}),
		new URL(`${ownerPackageAppOrigin}/save`),
	)

	expect(packageCodeRequest.url).toBe(`${ownerPackageAppOrigin}/save`)
	expect(
		[
			'Cookie',
			'Authorization',
			'Proxy-Authorization',
			'X-Kody-Connector-Session-Key',
		].filter((name) => packageCodeRequest.headers.has(name)),
	).toEqual([])
	expect(packageCodeRequest.headers.get('Content-Type')).toBe(
		'application/json',
	)
	await expect(packageCodeRequest.json()).resolves.toEqual({ hello: 'world' })
})

test('team org private apps hand off and open for owners and execute-granted members', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedTeamOrgPackageAppFixture()
	const entryUrl = `${appOrigin}/@${teamOrgSlug}/packages/demo`

	async function expectHandoffAndServe(email: string) {
		const appOriginResponse = await workerFetch(entryUrl, {
			headers: { Cookie: await sessionCookieFor(email) },
		})
		expect(appOriginResponse.status).toBe(302)
		const handoffLocation = new URL(
			appOriginResponse.headers.get('Location') ?? '',
		)
		expect(handoffLocation.origin).toBe(teamDemoAppOrigin)
		expect(handoffLocation.pathname).toBe('/')
		expect(
			handoffLocation.searchParams.get(packageAppHandoffQueryParam),
		).toBeTruthy()

		const handoffResponse = await workerFetch(handoffLocation)
		expect(handoffResponse.status).toBe(302)
		const packageSessionCookie =
			handoffResponse.headers
				.getSetCookie()
				.find((cookie) => cookie.includes('kody_pkg_session_'))
				?.split(';')[0] ?? ''
		expect(packageSessionCookie).toContain('kody_pkg_session_')
		const cleanLocation = new URL(handoffResponse.headers.get('Location') ?? '')
		const served = await workerFetch(cleanLocation, {
			headers: { Cookie: packageSessionCookie },
		})
		// Auth is proven: session accepted on the org subdomain. No package
		// source is seeded, so serve 404s the same way the personal-org path
		// does after a successful handoff.
		expect(served.status).toBe(404)
		await expect(served.text()).resolves.toContain(
			'Saved package app not found',
		)
	}

	// Team org owner (username ≠ org slug) and a member with app:execute.
	await expectHandoffAndServe(teamOwnerEmail)
	await expectHandoffAndServe(teamRunnerEmail)

	// Personal org owner path still works when username == slug.
	const personalEntry = `${appOrigin}/@${teamOwnerUsername}/packages/demo`
	const personalHandoff = await workerFetch(personalEntry, {
		headers: { Cookie: await sessionCookieFor(teamOwnerEmail) },
	})
	expect(personalHandoff.status).toBe(302)
	expect(new URL(personalHandoff.headers.get('Location') ?? '').origin).toBe(
		`https://demo--${teamOwnerUsername}.packages.isolated.test`,
	)

	for (const email of [teamReaderEmail, teamGuestEmail]) {
		const denied = await workerFetch(entryUrl, {
			headers: { Cookie: await sessionCookieFor(email) },
		})
		expect({ email, status: denied.status }).toEqual({
			email,
			status: 302,
		})
		expect(denied.headers.get('Location')).toBe(
			`${appOrigin}/@${teamOrgSlug}/demo`,
		)
	}
})

test('shared app confirmation gates handoff and blocks a previously established session after removal', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	const { privateApp, orgSlug, people } = accessFixture
	const personId = personIdFromStored(
		testStableUserIdFromEmail(people.collaborator.email),
	)
	const cookie = await sessionCookieFor(people.collaborator.email)
	const open = `${appOrigin}/@${orgSlug}/packages/${privateApp.slug}/open`
	const entry = open + '/report?tab=1'
	const navigate = () =>
		workerFetch(entry, { headers: { Cookie: cookie, Accept: 'text/html' } })
	const ask = await navigate()
	expect(ask.status).toBe(302)
	expect(ask.headers.getSetCookie()).toEqual([])
	const consent = new URL(ask.headers.get('Location') ?? '')
	expect(consent.origin).toBe(appOrigin)
	expect(consent.pathname).toBe('/oauth/package-app/run-as-me')
	expect(consent.searchParams.get('returnTo')).toBe(
		new URL(entry).pathname + '?tab=1',
	)
	await expect(
		listPackageAppRunApprovals(env.APP_DB, personId),
	).resolves.toEqual([])

	await approvePackageAppRun(env.APP_DB, personId, privateApp.id)
	await approvePackageAppRun(env.APP_DB, personId, privateApp.id)
	await expect(
		listPackageAppRunApprovals(env.APP_DB, personId),
	).resolves.toEqual([
		expect.objectContaining({ packageId: privateApp.id, publisher: orgSlug }),
	])
	// Consent is per app: the default app's approval does not cover a named app.
	const adminVisit = {
		db: env.APP_DB,
		packageId: privateApp.id,
		appId: 'admin',
		visitor: { userId: personId, role: null },
	}
	await expect(needsPackageAppRunConsent(adminVisit)).resolves.toBe(true)
	await approvePackageAppRun(env.APP_DB, personId, privateApp.id, 'admin')
	await approvePackageAppRun(env.APP_DB, personId, privateApp.id, 'admin')
	await expect(needsPackageAppRunConsent(adminVisit)).resolves.toBe(false)
	await expect(
		listPackageAppRunApprovals(env.APP_DB, personId),
	).resolves.toEqual(
		expect.arrayContaining([
			expect.objectContaining({ packageId: privateApp.id, appId: '' }),
			expect.objectContaining({ packageId: privateApp.id, appId: 'admin' }),
		]),
	)
	await removePackageAppRunApproval(
		env.APP_DB,
		personId,
		privateApp.id,
		'admin',
	)
	await expect(needsPackageAppRunConsent(adminVisit)).resolves.toBe(true)
	await expect(
		needsPackageAppRunConsent({ ...adminVisit, appId: null }),
	).resolves.toBe(false)
	const handoff = new URL((await navigate()).headers.get('Location') ?? '')
	expect(handoff.origin).toBe(
		`https://${privateApp.slug}--${orgSlug}.packages.isolated.test`,
	)
	expect(handoff.pathname).toBe('/report')
	expect(handoff.searchParams.get(packageAppHandoffQueryParam)).toBeTruthy()
	const exchange = await workerFetch(handoff)
	expect(exchange.status).toBe(302)
	expect(
		exchange.headers
			.getSetCookie()
			.some((value) => value.startsWith('__Host-kody_pkg_session_')),
	).toBe(true)
	const hostedUrl = exchange.headers.get('Location') ?? ''
	const session = exchange.headers.getSetCookie()[0]?.split(';')[0] ?? ''
	const lastOpened = () =>
		env.APP_DB.prepare(
			`SELECT package_id AS packageId, org_id AS orgId, person_id AS personId
			 FROM package_app_last_opened`,
		).all()
	// The handoff only mints the session; the served page is the open.
	await expect(lastOpened()).resolves.toMatchObject({ results: [] })
	// Fixture packages have no source, so a page past consent reaches the
	// runtime and fails there (500) instead of asking again.
	consoleError.mockImplementation(() => {})
	const served = await workerFetch(hostedUrl, {
		headers: { Cookie: session, Accept: 'text/html' },
	})
	expect(served.status).toBe(500)
	await vi.waitFor(async () => {
		await expect(lastOpened()).resolves.toMatchObject({
			results: [
				{ packageId: privateApp.id, orgId: accessFixture.orgId, personId },
			],
		})
	})
	await env.APP_DB.prepare('DELETE FROM package_app_last_opened').run()

	// An in-flight handoff must not mint another session after approval is removed.
	const pendingHandoff = (await navigate()).headers.get('Location') ?? ''
	const frameHeaders = {
		'Sec-Fetch-Dest': 'iframe',
		'Sec-Fetch-Mode': 'navigate',
		'Sec-Fetch-Site': 'same-origin',
		Cookie: cookie,
	}
	const openFrame = async () =>
		(
			await workerFetch(open + '?__kody_embed=1', { headers: frameHeaders })
		).text()
	const pendingFrame = new URL(
		/<iframe\s+[^>]*\bsrc="([^"]+)"/.exec(await openFrame())?.[1] ?? '',
	)
	await removePackageAppRunApproval(env.APP_DB, personId, privateApp.id)
	expect(await openFrame()).toContain('data-kody-launch="approval"')
	const blockedFrame = await workerFetch(pendingFrame, {
		headers: {
			'Sec-Fetch-Dest': 'iframe',
			'Sec-Fetch-Mode': 'navigate',
			'Sec-Fetch-Site': 'cross-site',
			Referer: appOrigin + '/',
		},
	})
	expect(blockedFrame.status).toBe(403)
	expect(blockedFrame.headers.has('Location')).toBe(false)
	expect(blockedFrame.headers.getSetCookie()).toEqual([])
	expect(await blockedFrame.text()).toContain('Open in browser')
	const blockedExchange = await workerFetch(pendingHandoff, {
		headers: { Accept: 'text/html' },
	})
	// The app host asks for consent marked so the retry comes back to it.
	const blockedConsent = new URL(blockedExchange.headers.get('Location') ?? '')
	expect(`${blockedConsent.origin}${blockedConsent.pathname}`).toBe(
		`${consent.origin}${consent.pathname}`,
	)
	expect(blockedConsent.searchParams.get('returnTo')).toBe(
		`${consent.searchParams.get('returnTo')}&${packageAppHostEntryQueryParam}=1`,
	)
	expect(blockedExchange.headers.getSetCookie()).toEqual([])
	expect((await navigate()).headers.get('Location')).toBe(consent.toString())
	const blockedRequest = await workerFetch(hostedUrl, {
		headers: { Cookie: session, Accept: 'application/json' },
	})
	expect(blockedRequest.status).toBe(403)
	expect(blockedRequest.headers.getSetCookie()).toEqual([])
	await expect(blockedRequest.json()).resolves.toMatchObject({
		error: 'app_run_confirmation_required',
	})
	// A page that stops at the confirmation is not an open.
	const blockedPage = await workerFetch(hostedUrl, {
		headers: { Cookie: session, Accept: 'text/html' },
	})
	expect(blockedPage.status).toBe(302)
	await expect(lastOpened()).resolves.toMatchObject({ results: [] })
})

test('denied handoff for a real private package still redirects to the package page (no-access HTML is covered by package-page + e2e)', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedTeamOrgPackageAppFixture()
	const now = '2026-10-14T00:00:00.000Z'
	await env.APP_DB.prepare(
		`INSERT OR IGNORE INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, search_text,
			source_id, has_app, hidden, is_private, created_at, updated_at
		) VALUES (?, ?, ?, ?, '', '[]', NULL, ?, 1, 0, 1, ?, ?)`,
	)
		.bind(
			'pkg-acme-private-demo',
			teamOrgId,
			`@${teamOrgSlug}/demo`,
			'demo',
			'src-acme-private-demo',
			now,
			now,
		)
		.run()

	// Guest has no app:execute on the seeded private app. Handoff must not mint
	// a token; it sends them to `/@{org}/{kodyId}` where the package page now
	// renders an explicit no-access shell (see package-page + e2e coverage —
	// full Remix SSR needs AUTH_RATE_LIMITER, which this suite does not bind).
	const denied = await workerFetch(
		`${appOrigin}/@${teamOrgSlug}/packages/demo`,
		{ headers: { Cookie: await sessionCookieFor(teamGuestEmail) } },
	)
	expect(denied.status).toBe(302)
	expect(denied.headers.get('Location')).toBe(
		`${appOrigin}/@${teamOrgSlug}/demo`,
	)
	expect(denied.headers.get('Location')).not.toContain(
		packageAppHandoffQueryParam,
	)
})

test('internet-visible apps serve signed-out visitors anonymously; private apps stay gated', async () => {
	silenceExpectedConsoleErrors([
		'Package app handler failed:',
		'Package realtime handler failed:',
		'Package app asset handler failed:',
		'package-app-http-error',
	])
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	const { orgSlug, privateApp, publicApp } = accessFixture

	// App origin: a signed-out visitor of an internet-visible app stays on the
	// app origin. The package page would hide this private package, so the
	// response is a landing page that links to the real origin (path and query
	// preserved) and does not redirect.
	const publicEntry = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${publicApp.slug}?tab=1`,
	)
	expect(publicEntry.status).toBe(200)
	expect(publicEntry.headers.get('Location')).toBeNull()
	const publicBody = await publicEntry.text()
	const publicAppUrl = `https://${publicApp.slug}--${orgSlug}.packages.isolated.test/?tab=1`
	expect(publicBody).toContain(publicAppUrl)
	expect(publicBody).toContain('data-testid="package-app-origin-link"')
	expect(publicBody).not.toContain(packageAppHandoffQueryParam)
	const blockedFrame = await workerFetch(publicAppUrl, {
		headers: { 'Sec-Fetch-Dest': 'iframe', Referer: appOrigin + '/' },
	})
	expect(blockedFrame.status).toBe(403)
	expect(blockedFrame.headers.get('X-Kody-Handoff')).toBe('required')
	expect(await blockedFrame.text()).toContain('Open in browser')
	const privateEntry = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${privateApp.slug}`,
	)
	expect(privateEntry.status).toBe(302)
	const privateLogin = new URL(privateEntry.headers.get('Location') ?? '')
	expect(privateLogin.origin).toBe(appOrigin)
	expect(privateLogin.pathname).toBe('/login')

	// Package-app origin: anonymous requests to the internet-visible app clear
	// the gate and reach serve (500: the fixture has no published source).
	// Responses vary on Cookie so a cache never mixes anonymous and signed-in
	// variants.
	for (const path of [
		`/${publicApp.slug}`,
		`/${publicApp.slug}/_assets/app.js`,
		`/packages/${publicApp.slug}`,
		`/packages/${publicApp.slug}/_assets/app.js`,
	]) {
		const response = await workerFetch(`${accessFixtureOrigin}${path}`, {
			headers: { Accept: 'application/json' },
		})
		expect({ path, status: response.status }).toEqual({ path, status: 500 })
		expect(response.headers.get('Vary')).toContain('Cookie')
		await expect(response.json()).resolves.toMatchObject({
			error: 'Package app could not be prepared',
		})
	}
	const privateAnonymous = await workerFetch(
		`${accessFixtureOrigin}/packages/${privateApp.slug}`,
	)
	expect(privateAnonymous.status).toBe(403)
	expect(privateAnonymous.headers.get('X-Kody-Handoff')).toBe('required')

	// Internet-visible without an approved capability set stays on the app
	// origin. It is not a public app, so the visitor gets the package page.
	const unapprovedEntry = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${accessFixture.unapprovedPublicApp.slug}`,
	)
	const unapprovedLogin = new URL(unapprovedEntry.headers.get('Location') ?? '')
	expect(unapprovedLogin.origin).toBe(appOrigin)
	expect(unapprovedLogin.pathname).toBe('/login')
	const unapprovedAnonymous = await workerFetch(
		`${accessFixtureOrigin}/packages/${accessFixture.unapprovedPublicApp.slug}`,
	)
	expect(unapprovedAnonymous.status).toBe(403)
	expect(unapprovedAnonymous.headers.get('X-Kody-Handoff')).toBe('required')

	// Anonymous realtime on an internet-visible app clears the gate and reaches
	// the `kody.app.realtime.anonymous` check, which reads the published
	// manifest (500: the fixture has no published source). The opt-in and pin
	// decision itself is covered by package-app-public-realtime.node.test.ts.
	const anonymousRealtime = await workerFetch(
		`${accessFixtureOrigin}/packages/${publicApp.slug}/ws`,
		{ headers: { Upgrade: 'websocket', Accept: 'application/json' } },
	)
	expect(anonymousRealtime.status).toBe(500)
	expect(await anonymousRealtime.text()).not.toContain('Sign in')

	// A session that cannot run the public app is served anonymously instead
	// of being bounced to the package page.
	const outsider = await sessionCookieForFixtureOutsider()
	const outsiderOnPublic = await workerFetch(
		`${accessFixtureOrigin}/packages/${publicApp.slug}`,
		{ headers: { Cookie: outsider, Accept: 'application/json' } },
	)
	expect(outsiderOnPublic.status).toBe(500)
	expect(outsiderOnPublic.headers.get('Cache-Control') ?? '').not.toContain(
		'private',
	)

	// Changed deliberately (identity-only visitors): an outsider who signed in
	// to the public app with Kody is still served as an anonymous visitor, but
	// the response may name them, so it is forced private. Without a live
	// grant (or after revoking it) they are plain anonymous again.
	await ensurePackageAppOauthGrantsTable()
	const signedInOutsider = await sessionCookieForFixtureOutsider(publicApp.slug)
	const fetchPublicAsSignedInOutsider = () =>
		workerFetch(`${accessFixtureOrigin}/packages/${publicApp.slug}`, {
			headers: { Cookie: signedInOutsider, Accept: 'application/json' },
		})
	const beforeGrant = await fetchPublicAsSignedInOutsider()
	expect(beforeGrant.status).toBe(500)
	expect(beforeGrant.headers.get('Cache-Control') ?? '').not.toContain(
		'private',
	)
	await grantFixtureOutsiderSignIn(publicApp.slug)
	const withGrant = await fetchPublicAsSignedInOutsider()
	expect(withGrant.status).toBe(500)
	expect(withGrant.headers.get('Cache-Control')).toContain('private')
	expect(withGrant.headers.get('Vary')).toContain('Cookie')
	await revokeFixtureOutsiderSignIn(publicApp.slug)
	const afterRevoke = await fetchPublicAsSignedInOutsider()
	expect(afterRevoke.headers.get('Cache-Control') ?? '').not.toContain(
		'private',
	)
	const outsiderOnPrivate = await workerFetch(
		`${accessFixtureOrigin}/packages/${privateApp.slug}`,
		{ headers: { Cookie: outsider } },
	)
	expect(outsiderOnPrivate.status).toBe(302)

	// A signed-in visitor's response is forced private.
	const member = await workerFetch(
		`${accessFixtureOrigin}/packages/${privateApp.slug}`,
		{
			headers: {
				Cookie: await packageAppSessionCookieFor('member'),
				Accept: 'application/json',
			},
		},
	)
	expect(member.status).toBe(500)
	expect(member.headers.get('Cache-Control')).toBe('private')
	expect(member.headers.get('Vary')).toContain('Cookie')

	// Signed-in outsiders on the app origin stay on the saved-package page,
	// including for an internet-visible app and for non-GET.
	const outsiderEmail = 'app-origin-outsider@example.com'
	await seedAccount({
		db: env.APP_DB,
		email: outsiderEmail,
		username: 'app-outsider',
	})
	const outsiderSession = await sessionCookieFor(outsiderEmail)
	const outsiderPublic = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${publicApp.slug}/play?tab=1`,
		{ headers: { Cookie: outsiderSession } },
	)
	expect(outsiderPublic.status).toBe(302)
	expect(outsiderPublic.headers.get('Location')).toBe(
		`${appOrigin}/@${orgSlug}/${publicApp.slug}`,
	)
	const outsiderPost = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${publicApp.slug}`,
		{ method: 'POST', headers: { Cookie: outsiderSession } },
	)
	expect(outsiderPost.status).toBe(303)
	expect(outsiderPost.headers.get('Location')).toBe(
		`${appOrigin}/@${orgSlug}/${publicApp.slug}`,
	)
	const anonymousPost = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${publicApp.slug}`,
		{ method: 'POST' },
	)
	expect(anonymousPost.status).toBe(303)
	expect(new URL(anonymousPost.headers.get('Location') ?? '').origin).toBe(
		appOrigin,
	)

	// People who may run the app still hand off. Other methods 307 without a
	// token, and only after the execute check.
	const ownerSession = await sessionCookieFor(accessFixture.people.owner.email)
	const ownerPost = await workerFetch(
		`${appOrigin}/@${orgSlug}/packages/${privateApp.slug}?tab=1`,
		{ method: 'POST', headers: { Cookie: ownerSession } },
	)
	expect(ownerPost.status).toBe(307)
	const ownerPostLocation = new URL(ownerPost.headers.get('Location') ?? '')
	expect(ownerPostLocation.origin).toBe(
		`https://${privateApp.slug}--${orgSlug}.packages.isolated.test`,
	)
	expect(ownerPostLocation.pathname).toBe('/')
	expect(ownerPostLocation.searchParams.get('tab')).toBe('1')
	expect(ownerPostLocation.searchParams.has(packageAppHandoffQueryParam)).toBe(
		false,
	)

	// A public package with no community listing renders unauthorized and has
	// no app link, so both anonymous and signed-in visitors get the landing.
	const openSiteId = 'pkg-cost-open-site'
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO saved_packages (
			id, user_id, name, kody_id, description, tags_json, search_text,
			source_id, has_app, hidden, is_private, is_internet_visible,
			created_at, updated_at
		) VALUES (?, ?, ?, 'open-site', '', '[]', NULL, ?, 1, 0, 0, 1, ?, ?)`,
	)
		.bind(
			openSiteId,
			accessFixture.orgId,
			`@${orgSlug}/open-site`,
			`src-${openSiteId}`,
			'2026-10-14T00:00:00.000Z',
			'2026-10-14T00:00:00.000Z',
		)
		.run()
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO package_capability_approvals (
			id, package_id, owner_user_id, published_commit, fingerprint,
			capability_set_json, approved_by_user_id, approved_at, created_at
		) VALUES ('approval-cost-open-site', ?, ?, 'commit-open-site', 'fp-open', '[]', ?, ?, ?)`,
	)
		.bind(
			openSiteId,
			accessFixture.orgId,
			accessFixture.orgId,
			'2026-10-14T00:00:00.000Z',
			'2026-10-14T00:00:00.000Z',
		)
		.run()
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO entity_sources (
			id, user_id, entity_kind, entity_id, repo_id, published_commit,
			serving_commit, manifest_path, source_root, created_at, updated_at
		) VALUES (?, ?, 'package', ?, ?, 'commit-open-site', 'commit-open-site',
			'package.json', '/', ?, ?)`,
	)
		.bind(
			`src-${openSiteId}`,
			accessFixture.orgId,
			openSiteId,
			`repo-${openSiteId}`,
			'2026-10-14T00:00:00.000Z',
			'2026-10-14T00:00:00.000Z',
		)
		.run()
	const openSiteHeaders: Array<HeadersInit> = [{}, { Cookie: outsiderSession }]
	for (const headers of openSiteHeaders) {
		const openSite = await workerFetch(
			`${appOrigin}/@${orgSlug}/packages/open-site`,
			{ headers },
		)
		expect(openSite.status).toBe(200)
		expect(openSite.headers.get('Location')).toBeNull()
		await expect(openSite.text()).resolves.toContain(
			`https://open-site--${orgSlug}.packages.isolated.test/`,
		)
	}
})

const fixtureOutsiderEmail = 'cost-outsider@example.com'

async function ensurePackageAppOauthGrantsTable() {
	await env.APP_DB.prepare(
		`CREATE TABLE IF NOT EXISTS package_app_oauth_grants (
			id TEXT PRIMARY KEY NOT NULL,
			person_id TEXT NOT NULL,
			org_username TEXT NOT NULL,
			kody_id TEXT NOT NULL,
			scopes TEXT NOT NULL,
			created_at TEXT NOT NULL,
			revoked_at TEXT,
			last_used_at TEXT
		)`,
	).run()
}

async function grantFixtureOutsiderSignIn(slug: string) {
	await env.APP_DB.prepare(
		`INSERT INTO package_app_oauth_grants (
			id, person_id, org_username, kody_id, scopes, created_at
		) VALUES (?, ?, ?, ?, 'profile', ?)`,
	)
		.bind(
			`grant-outsider-${slug}`,
			testStableUserIdFromEmail(fixtureOutsiderEmail),
			accessFixture.orgSlug,
			slug,
			new Date().toISOString(),
		)
		.run()
}

async function revokeFixtureOutsiderSignIn(slug: string) {
	await env.APP_DB.prepare(
		`UPDATE package_app_oauth_grants SET revoked_at = ? WHERE id = ?`,
	)
		.bind(new Date().toISOString(), `grant-outsider-${slug}`)
		.run()
}

async function sessionCookieForFixtureOutsider(
	slug: string = accessFixture.privateApp.slug,
) {
	const email = fixtureOutsiderEmail
	await seedAccount({ db: env.APP_DB, email, username: 'cost-outsider' })
	const setCookies = await createPackageAppSessionCookie({
		env,
		session: {
			stableUserId: testStableUserIdFromEmail(email),
			username: accessFixture.orgSlug,
		},
		slug,
		secure: true,
		expiresAt: Date.now() + 60 * 60 * 1000,
	})
	return setCookies[0]?.split(';')[0] ?? ''
}

test('from the cutover the path address answers every method with a 308 to the app host', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	const sessionCookie = await seedOwnerSessionCookie()
	const mutableEnv = env as unknown as Record<string, string | undefined>
	const appHostOrigin = `https://demo--${ownerUsername}.packages.isolated.test`
	const pathAddress = `${ownerPackageAppOrigin}/demo/report?tab=1`
	try {
		// Before the cutover moment the path address is still served (a signed-out
		// request reaches the app gate, not a redirect).
		mutableEnv.PACKAGE_APP_PATH_MOUNT_CUTOVER_AT = new Date(Date.now() + 60_000)
			.toISOString()
			.replace(/\.\d{3}Z$/, 'Z')
		const before = await workerFetch(pathAddress, {
			headers: { Accept: 'application/json' },
		})
		expect(before.status).toBe(403)

		mutableEnv.PACKAGE_APP_PATH_MOUNT_CUTOVER_AT = '2020-01-01T00:00:00Z'
		for (const method of ['GET', 'POST', 'DELETE']) {
			const after = await workerFetch(pathAddress, { method })
			expect(after.status).toBe(308)
			expect(after.headers.get('Location')).toBe(
				`${appHostOrigin}/report?tab=1`,
			)
		}
		const legacyMount = await workerFetch(
			`${ownerPackageAppOrigin}/packages/demo/report`,
			{ method: 'POST' },
		)
		expect(legacyMount.status).toBe(308)
		expect(legacyMount.headers.get('Location')).toBe(`${appHostOrigin}/report`)

		// Reserved platform paths stay on the owner's host.
		const health = await workerFetch(`${ownerPackageAppOrigin}/-/health`)
		expect(health.status).not.toBe(308)

		// "Open app" hands off straight to the app host, not through the redirect.
		const open = await workerFetch(
			`${appOrigin}/@${ownerUsername}/packages/demo/open/report`,
			{ headers: { Cookie: sessionCookie } },
		)
		expect(open.status).toBe(302)
		const handoff = new URL(open.headers.get('Location') ?? '')
		expect(handoff.origin).toBe(appHostOrigin)
		expect(handoff.pathname).toBe('/report')
	} finally {
		delete mutableEnv.PACKAGE_APP_PATH_MOUNT_CUTOVER_AT
	}
})

async function applyAdmissionMigration() {
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(({ name }) =>
			name.endsWith('-package-app-admission-cache-invalidation.sql'),
		),
	)
}
test('a package-app request reads its handle once, whether or not the handle exists', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedOwnerSessionCookie()
	const mutableEnv = env as unknown as Record<string, unknown>
	const realDb = env.APP_DB
	const handleReads: Array<string> = []
	// Capture prepare once: request instrumentation rewraps the binding's
	// methods, and calling back through it would recurse.
	const realPrepare = realDb.prepare.bind(realDb)
	mutableEnv.APP_DB = {
		prepare(query: string) {
			if (/FROM handles h/.test(query)) handleReads.push(query)
			return realPrepare(query)
		},
		batch: realDb.batch.bind(realDb),
		exec: realDb.exec.bind(realDb),
		withSession: realDb.withSession.bind(realDb),
		dump: realDb.dump.bind(realDb),
	}
	try {
		const unknown = await workerFetch(
			'https://nobody-here.packages.isolated.test/my-app/n',
		)
		expect(unknown.status).toBe(403)
		expect(unknown.headers.get('X-Kody-Handoff')).toBe('required')
		expect(handleReads).toHaveLength(1)

		// Misses are not kept across requests.
		await workerFetch('https://nobody-here.packages.isolated.test/my-app/n')
		expect(handleReads).toHaveLength(2)

		handleReads.length = 0
		const known = await workerFetch(`${ownerPackageAppOrigin}/demo/report`, {
			headers: { Accept: 'application/json' },
		})
		expect(known.status).toBe(403)
		expect(handleReads.length).toBeLessThanOrEqual(1)
	} finally {
		mutableEnv.APP_DB = realDb
	}
})

test('approved internet-visible immutable assets stay public only for signed-out visitors', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	const { orgSlug, publicApp } = accessFixture
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		env.APP_DB,
		TEST_MIGRATIONS.filter(({ name }) =>
			name.endsWith('-package-app-served-commits.sql'),
		),
	)
	const source = await getEntitySourceById(env.APP_DB, `src-${publicApp.id}`)
	if (!source) throw new Error('Missing fixture source')
	const content = JSON.stringify({
		name: `@${orgSlug}/${publicApp.slug}`,
		kody: {
			description: 'Immutable asset test fixture',
			app: {
				entry: './app.ts',
				assets: { directory: 'public', immutable: ['chunks'] },
			},
		},
	})
	await writePublishedSourceSnapshot({
		env,
		source,
		files: {
			'package.json': content,
			'public/chunks/fixture.123.js': 'export default "immutable"',
			'public/ordinary.css': 'body {}',
		},
	})
	const heldCommit = 'commit-cost-public-held'
	await writePublishedSourceSnapshot({
		env,
		source: { ...source, published_commit: heldCommit },
		files: {
			'package.json': content,
			'public/chunks/fixture.123.js': 'export default "held"',
			'public/chunks/fixture.124.js': 'export default "held only"',
		},
	})
	await env.APP_DB.prepare(
		'UPDATE entity_sources SET published_commit = ?, held_commit = ? WHERE id = ?',
	)
		.bind(heldCommit, heldCommit, source.id)
		.run()
	const previousCommit = 'commit-cost-public-previous'
	await writePublishedSourceSnapshot({
		env,
		source: { ...source, published_commit: previousCommit },
		files: {
			'package.json': content,
			'public/chunks/fixture.122.js': 'export default "previous"',
		},
	})
	await env.APP_DB.prepare(
		`INSERT INTO package_capability_approvals (
			id, package_id, owner_user_id, published_commit, fingerprint,
			capability_set_json, approved_by_user_id, approved_at, created_at, served_at
		) VALUES ('approval-cost-public-previous', ?, ?, ?, 'previous', '[]',
			?, '2026-10-01', '2026-10-01', '2026-10-01')`,
	)
		.bind(publicApp.id, source.user_id, previousCommit, source.user_id)
		.run()
	await env.APP_DB.prepare(
		`INSERT INTO package_app_served_commits
			(package_id, owner_user_id, published_commit, internet_visible, served_at)
		VALUES (?, ?, ?, 1, '2026-10-01')`,
	)
		.bind(publicApp.id, source.user_id, previousCommit)
		.run()
	const base = `${accessFixtureOrigin}/${publicApp.slug}/_assets`
	const url = `${base}/chunks/fixture.123.js`
	const anonymous = await workerFetch(url)
	expect(anonymous.status).toBe(200)
	expect(anonymous.headers.get('Cache-Control')).toBe(
		'public, max-age=31536000, immutable',
	)
	expect(anonymous.headers.get('Vary')).toBeNull()
	await expect(anonymous.text()).resolves.toBe('export default "immutable"')
	const signedIn = await workerFetch(url, {
		headers: {
			Cookie: await packageAppSessionCookieFor('member', publicApp.slug),
		},
	})
	expect(signedIn.status).toBe(200)
	expect(signedIn.headers.get('Cache-Control')).toBe(
		'private, max-age=31536000, immutable',
	)
	expect(signedIn.headers.get('Vary')).toContain('Cookie')
	const ownerHeaders = {
		Cookie: await packageAppSessionCookieFor('owner', publicApp.slug),
	}
	const owner = await workerFetch(url, { headers: ownerHeaders })
	expect(owner.status).toBe(200)
	expect(owner.headers.get('Cache-Control')).toBe(
		'private, max-age=31536000, immutable',
	)
	expect(owner.headers.get('Vary')).toContain('Cookie')
	await expect(owner.text()).resolves.toBe('export default "immutable"')
	const heldOnly = await workerFetch(`${base}/chunks/fixture.124.js`, {
		headers: ownerHeaders,
	})
	expect(heldOnly.status).toBe(404)
	expect(heldOnly.headers.get('Cache-Control')).toBe('no-store')
	const ordinary = await workerFetch(`${base}/ordinary.css`)
	expect(ordinary.status).toBe(200)
	expect(ordinary.headers.get('Cache-Control')).toBe('private, max-age=300')
	expect(ordinary.headers.get('Vary')).toContain('Cookie')
	const previous = await workerFetch(`${base}/chunks/fixture.122.js`)
	expect(previous.status).toBe(200)
	expect(previous.headers.get('Cache-Control')).toBe(
		'public, max-age=31536000, immutable',
	)
	await expect(previous.text()).resolves.toBe('export default "previous"')
	const missing = await workerFetch(`${base}/chunks/fixture.missing.js`)
	expect(missing.status).toBe(404)
	expect(missing.headers.get('Cache-Control')).toBe('no-store')
})

test('a package-app request looks its package slug up once, hit or miss', async () => {
	silenceExpectedConsoleErrors([
		'Package app handler failed:',
		'package-app-http-error',
	])
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	const { orgId, privateApp } = accessFixture
	await env.APP_DB.prepare(
		`INSERT OR REPLACE INTO package_slug_redirects (
			user_id, old_slug, package_id, created_at
		) VALUES (?, 'old-demo', ?, '2026-10-14T00:00:00.000Z')`,
	)
		.bind(orgId, privateApp.id)
		.run()
	const mutableEnv = env as unknown as Record<string, unknown>
	const realDb = env.APP_DB
	const reads: Array<{ query: 'live' | 'redirect'; slug: unknown }> = []
	const readsFor = (slug: string) => ({
		live: reads.filter((read) => read.query === 'live' && read.slug === slug)
			.length,
		redirect: reads.filter(
			(read) => read.query === 'redirect' && read.slug === slug,
		).length,
	})
	let admissionReads = 0
	const realPrepare = realDb.prepare.bind(realDb)
	mutableEnv.APP_DB = {
		prepare(query: string) {
			const statement = realPrepare(query)
			if (query.startsWith('WITH owner AS')) {
				admissionReads++
				return statement
			}
			const kind = /FROM package_slug_redirects/.test(query)
				? 'redirect'
				: /FROM saved_packages[\s\S]*substr\(/.test(query)
					? 'live'
					: null
			if (!kind) return statement
			const bind = statement.bind.bind(statement)
			return Object.assign(statement, {
				bind: (...values: Array<unknown>) => {
					reads.push({ query: kind, slug: values[1] })
					return bind(...values)
				},
			})
		},
		batch: realDb.batch.bind(realDb),
		exec: realDb.exec.bind(realDb),
		withSession: realDb.withSession.bind(realDb),
		dump: realDb.dump.bind(realDb),
	}
	const fetchAsMember = async (slug: string) =>
		await workerFetch(`${accessFixtureOrigin}/${slug}/n`, {
			headers: {
				Cookie: await packageAppSessionCookieFor('member', slug),
				Accept: 'application/json',
			},
		})
	try {
		const unknown = await workerFetch(`${accessFixtureOrigin}/no-such-app/n`)
		expect(unknown.status).toBe(403)
		expect(unknown.headers.get('X-Kody-Handoff')).toBe('required')
		expect(admissionReads).toBe(1)
		expect(readsFor('no-such-app')).toEqual({ live: 0, redirect: 0 })

		reads.length = 0
		const unknownForMember = await fetchAsMember('no-such-app')
		expect(unknownForMember.status).toBe(404)
		expect(await unknownForMember.text()).toContain(
			'Saved package app not found.',
		)
		expect(admissionReads).toBe(2)
		expect(readsFor('no-such-app')).toEqual({ live: 0, redirect: 0 })

		reads.length = 0
		const renamed = await fetchAsMember('old-demo')
		expect(renamed.status).toBe(308)
		expect(renamed.headers.get('Location')).toBe(`/${privateApp.slug}/n`)
		expect(admissionReads).toBe(3)
		expect(readsFor('old-demo')).toEqual({ live: 0, redirect: 0 })

		reads.length = 0
		const hit = await fetchAsMember(privateApp.slug)
		// The fixture has no published source, so serve answers 500.
		expect(hit.status).toBe(500)
		expect(readsFor(privateApp.slug)).toEqual({ live: 0, redirect: 0 })
		// At most one: the isolate's freshness cache may already hold the hit.
		expect(admissionReads).toBeLessThanOrEqual(4)
	} finally {
		mutableEnv.APP_DB = realDb
	}
})

test('anonymous package-app routing reuses a registered admission snapshot', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	await applyAdmissionMigration()
	const fixture = await seedAdmissionRefreshFixture()
	const { orgSlug, publicApp, wildcard, asset } = fixture
	const commit = await publishAdmissionRefreshFixture(fixture)
	const key = packageAppAdmissionSnapshotKey({
		handle: orgSlug,
		slug: publicApp.slug,
	})
	const fetchWithSnapshot = async (bindings: Env) => {
		const work: Array<Promise<unknown>> = []
		const response = await handlePackageAppOriginRequest(
			new Request(wildcard + asset),
			bindings,
			{ waitUntil: (promise) => work.push(promise) },
			{ useEdgeAdmission: true },
		)
		await Promise.all(work)
		expect(response?.status).toBe(200)
		await expect(response?.json()).resolves.toMatchObject({
			publishedCommit: commit,
		})
	}
	await fetchWithSnapshot(env)
	expect(await env.BUNDLE_ARTIFACTS_KV.get(key)).not.toBeNull()
	const registry = await env.APP_DB.prepare(
		'SELECT package_id FROM package_app_admission_cache_keys WHERE cache_key = ?',
	)
		.bind(key)
		.first()
	expect(registry).toEqual({ package_id: publicApp.id })

	const counted = createCountingD1(env.APP_DB)
	try {
		fixture.invalidate()
		await fetchWithSnapshot({ ...env, APP_DB: counted.db })
		expect(
			counted.statements.filter((query) => query.includes('WITH owner AS')),
		).toEqual([])
	} finally {
		await env.BUNDLE_ARTIFACTS_KV.delete(key)
		fixture.invalidate()
	}
})

test('anonymous custom-hostname routing reuses an admission snapshot keyed by its bound package', async () => {
	await seedPackageAppAccessFixture()
	await applyAdmissionMigration()
	const fixture = await seedAdmissionRefreshFixture()
	const { db, orgSlug, publicApp, asset } = fixture
	const commit = await publishAdmissionRefreshFixture(fixture)
	const customHostname = 'bound-snapshot.customer-test.example'
	await db
		.prepare(
			`INSERT INTO package_app_custom_hostnames (
				id, hostname, binding_kind, package_id, hostname_status, ssl_status,
				created_at, updated_at
			) VALUES ('bound-snapshot-host', ?, 'app', ?, 'active', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		)
		.bind(customHostname, publicApp.id)
		.run()
	const key = packageAppAdmissionSnapshotKey({
		handle: orgSlug,
		slug: publicApp.slug,
		boundPackageId: publicApp.id,
	})
	expect(key).not.toBe(
		packageAppAdmissionSnapshotKey({ handle: orgSlug, slug: publicApp.slug }),
	)
	const fetchAsset = async (bindings: Env) => {
		const work: Array<Promise<unknown>> = []
		const response = await handlePackageAppOriginRequest(
			new Request(`https://${customHostname}${asset}`),
			bindings,
			{ waitUntil: (promise) => work.push(promise) },
			{ useEdgeAdmission: true },
		)
		await Promise.all(work)
		expect(response?.status).toBe(200)
		await expect(response?.json()).resolves.toMatchObject({
			publishedCommit: commit,
		})
	}
	try {
		await fetchAsset(env)
		expect(await env.BUNDLE_ARTIFACTS_KV.get(key)).not.toBeNull()
		expect(
			await db
				.prepare(
					'SELECT package_id, invalidated FROM package_app_admission_cache_keys WHERE cache_key = ?',
				)
				.bind(key)
				.first(),
		).toEqual({ package_id: publicApp.id, invalidated: 0 })

		// A burst on a cold isolate: the in-memory admission caches are empty,
		// and the KV snapshot answers without the admission D1 read.
		const counted = createCountingD1(db)
		fixture.invalidate()
		await fetchAsset({ ...env, APP_DB: counted.db })
		expect(
			counted.statements.filter((query) => query.includes('WITH owner AS')),
		).toEqual([])

		// Revoking the approval marks the bound key for purge like any other.
		await db
			.prepare('DELETE FROM package_capability_approvals WHERE package_id = ?')
			.bind(publicApp.id)
			.run()
		expect(
			await db
				.prepare(
					'SELECT invalidated FROM package_app_admission_cache_keys WHERE cache_key = ?',
				)
				.bind(key)
				.first(),
		).toEqual({ invalidated: 1 })
	} finally {
		await env.BUNDLE_ARTIFACTS_KV.delete(key)
		await db
			.prepare(
				"DELETE FROM package_app_custom_hostnames WHERE id = 'bound-snapshot-host'",
			)
			.run()
		fixture.invalidate()
	}
})

test('an app reading its own assets on a custom hostname is served by the runtime handler in process', async () => {
	await seedPackageAppAccessFixture()
	await applyAdmissionMigration()
	const fixture = await seedAdmissionRefreshFixture()
	const { db, orgId, publicApp, asset } = fixture
	const commit = await publishAdmissionRefreshFixture(fixture)
	const customHostname = 'self-fetch.customer-test.example'
	await db
		.prepare(
			`INSERT INTO package_app_custom_hostnames (
				id, hostname, binding_kind, package_id, hostname_status, ssl_status,
				created_at, updated_at
			) VALUES ('self-fetch-host', ?, 'app', ?, 'active', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		)
		.bind(customHostname, publicApp.id)
		.run()
	const network = vi.spyOn(globalThis, 'fetch')
	const work: Array<Promise<unknown>> = []
	const selfFetch = (bindings: Env) =>
		runKodyGatewayFetch({
			env: bindings,
			props: {
				baseUrl: 'https://kody.example',
				userId: ownerIdFromStored(orgId),
				email: null,
				request: null,
				storageContext: null,
				packageAppSelfFetch: {
					origin: `https://${customHostname}`,
					appBasePath: '',
				},
			},
			request: new Request(`https://${customHostname}${asset}`),
			waitUntil: (promise) => work.push(promise),
		})
	try {
		const served = await selfFetch(env)
		expect(served.status).toBe(200)
		await expect(served.json()).resolves.toMatchObject({
			publishedCommit: commit,
		})
		// The real handler made the access decision: a revoked approval
		// refuses the same self-fetch, as it would over the network.
		await db
			.prepare('DELETE FROM package_capability_approvals WHERE package_id = ?')
			.bind(publicApp.id)
			.run()
		fixture.invalidate()
		await Promise.all(work)
		await env.BUNDLE_ARTIFACTS_KV.delete(
			packageAppAdmissionSnapshotKey({
				handle: fixture.orgSlug,
				slug: publicApp.slug,
				boundPackageId: publicApp.id,
			}),
		)
		const refused = await selfFetch(env)
		expect(refused.status).toBeGreaterThanOrEqual(400)
		expect(refused.status).toBeLessThan(500)
		expect(network).not.toHaveBeenCalled()
	} finally {
		network.mockRestore()
		await Promise.all(work)
		await db
			.prepare(
				"DELETE FROM package_app_custom_hostnames WHERE id = 'self-fetch-host'",
			)
			.run()
		fixture.invalidate()
	}
})

test('a bound admission record is keyed apart from the slug record and reused', async () => {
	const fixture = await seedAdmissionRefreshFixture()
	const { db, orgId, orgSlug, publicApp } = fixture
	await applyAdmissionMigration()
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		db,
		TEST_MIGRATIONS.filter(
			({ name }) =>
				name.endsWith('-package-app-admission-record.sql') ||
				name.endsWith('-package-app-credential-needs.sql'),
		),
	)
	const request = {
		db,
		handle: orgSlug,
		slug: publicApp.slug,
		boundPackageId: publicApp.id,
		preferAdmissionRecord: true,
	}
	const work: Array<Promise<unknown>> = []
	expect(
		await runWithDeferredWork(
			(promise) => work.push(promise),
			() => readPackageAppAdmission(request),
		),
	).toMatchObject({ approvedCommit: publicApp.approvedCommit })
	await Promise.all(work)

	const key = packageAppAdmissionRecordKey(
		orgSlug,
		publicApp.slug,
		publicApp.id,
	)
	expect(key).not.toBe(packageAppAdmissionRecordKey(orgSlug, publicApp.slug))
	expect(
		await db
			.prepare(
				'SELECT host_org_id, package_id FROM package_app_admission_cache_keys WHERE cache_key = ? AND admission_json IS NOT NULL',
			)
			.bind(key)
			.first(),
	).toEqual({ host_org_id: orgId, package_id: publicApp.id })

	const lookedUp: Array<unknown> = []
	expect(
		await readPackageAppAdmission({
			...request,
			db: interceptAdmission(db, (row) => {
				lookedUp.push(row?.['cached_admission'])
			}),
		}),
	).toMatchObject({
		approvedCommit: publicApp.approvedCommit,
		lookup: { savedPackage: { id: publicApp.id } },
	})
	expect(lookedUp).toEqual([expect.any(String)])
})

test('the primary admission record is owner scoped and falls back in one read after a revocation', async () => {
	const fixture = await seedAdmissionRefreshFixture()
	const { db, orgId, orgSlug, publicApp } = fixture
	await applyAdmissionMigration()
	const { TEST_MIGRATIONS } = env as Env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(
		db,
		TEST_MIGRATIONS.filter(
			({ name }) =>
				name.endsWith('-package-app-admission-record.sql') ||
				name.endsWith('-package-app-credential-needs.sql'),
		),
	)

	const counted = createCountingD1(db)
	const request = {
		db: counted.db,
		handle: orgSlug,
		slug: publicApp.slug,
		preferAdmissionRecord: true,
	}
	const work: Array<Promise<unknown>> = []
	const commit = publicApp.approvedCommit
	expect(
		await runWithDeferredWork(
			(promise) => work.push(promise),
			() => readPackageAppAdmission(request),
		),
	).toMatchObject({ approvedCommit: commit })
	expect(
		counted.statements.filter((query) => query.startsWith('WITH owner AS')),
	).toHaveLength(1)
	await Promise.all(work)

	const key = packageAppAdmissionRecordKey(orgSlug, publicApp.slug)
	const cached = await db
		.prepare(
			'SELECT host_org_id, package_org_id FROM package_app_admission_cache_keys WHERE cache_key = ? AND admission_json IS NOT NULL',
		)
		.bind(key)
		.first()
	expect(cached).toEqual({ host_org_id: orgId, package_org_id: orgId })

	const lookedUp: Array<unknown> = []
	const intercepted = interceptAdmission(db, (row) => {
		lookedUp.push(row?.['cached_admission'])
	})
	expect(
		await readPackageAppAdmission({ ...request, db: intercepted }),
	).toMatchObject({ approvedCommit: commit })
	expect(lookedUp).toEqual([expect.any(String)])

	await db
		.prepare(
			"UPDATE package_app_admission_cache_keys SET admission_json = json_set(admission_json, '$.owner_id', 'other-owner', '$.user_id', 'other-owner', '$.approved_commit', 'wrong-commit') WHERE cache_key = ?",
		)
		.bind(key)
		.run()
	expect(await readPackageAppAdmission(request)).toMatchObject({
		org: { userId: orgId },
		approvedCommit: commit,
	})
	await db
		.prepare('DELETE FROM package_capability_approvals WHERE package_id = ?')
		.bind(publicApp.id)
		.run()
	counted.reset()
	expect(await readPackageAppAdmission(request)).toMatchObject({
		approvedCommit: null,
	})
	expect(counted.roundTrips).toBe(1)
})

test('anonymous serving overlaps breaker and template reads with the manifest but denies before loading', async () => {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	const { orgId, orgSlug, publicApp } = accessFixture
	const sourceId = `src-${publicApp.id}`
	const publishedCommit = 'commit-overlapping-reads'
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			'UPDATE entity_sources SET published_commit = ?, serving_commit = ? WHERE id = ?',
		).bind(publishedCommit, publishedCommit, sourceId),
		env.APP_DB.prepare(
			"UPDATE package_capability_approvals SET published_commit = ? WHERE id = 'approval-cost-public'",
		).bind(publishedCommit),
	])
	const source = await getEntitySourceById(env.APP_DB, sourceId)
	if (!source) throw new Error('Missing fixture source')
	await writePublishedSourceSnapshot({
		env,
		source: { ...source, published_commit: publishedCommit },
		files: {
			'package.json': JSON.stringify({
				name: `@${orgSlug}/${publicApp.slug}`,
				kody: {
					description: 'Overlapping reads fixture',
					app: { entry: './app.ts' },
				},
			}),
		},
	})
	resetIsolateState()
	approvedCommitCache.delete(publicApp.id)
	invalidateInvokeContractFreshness({
		userId: orgId,
		packageIdOrKodyIds: [publicApp.id],
		packageAppSlugs: [publicApp.slug],
		sourceId,
	})
	const realKv = env.BUNDLE_ARTIFACTS_KV
	const realLoader = env.APP_LOADER
	const identity = { sourceId, publishedCommit }
	const manifestKey = buildPublishedSourceManifestSnapshotKvKey(identity)
	const templateKey = buildPackageAppWorkerTemplateKvKey(identity)
	const breakerKey = `package-app-usage-breaker:v1:${orgId}:-`
	const reads: Array<string> = []
	let readsBeforeManifestResolved: Array<string> | undefined
	const loader = { get: vi.fn(), load: vi.fn() }
	const template = Promise.withResolvers<null>()
	const now = Date.now()
	const mutableEnv = env as unknown as {
		BUNDLE_ARTIFACTS_KV: unknown
		APP_LOADER: unknown
	}
	mutableEnv.APP_LOADER = loader
	mutableEnv.BUNDLE_ARTIFACTS_KV = {
		async get(key: string, type: 'json') {
			reads.push(key)
			if (key === manifestKey) {
				const manifest = await realKv.get(key, type)
				readsBeforeManifestResolved = reads.slice()
				return manifest
			}
			if (key === templateKey) return template.promise
			if (key === breakerKey) {
				return {
					v: 1,
					openedAt: now,
					retryAt: now + 60_000,
					denial: {
						kind: 'compute',
						details: {
							resource: 'unique_worker_days',
							plan: 'pro',
							limit: 350,
							current: 351,
							creditsStatus: 'add_credits',
						},
					},
				}
			}
			return await realKv.get(key, type)
		},
	}
	try {
		const response = await workerFetch(
			`https://${publicApp.slug}--${orgSlug}.packages.isolated.test/`,
			{ headers: { Accept: 'application/json' } },
		)
		await response.body?.cancel()
		expect(readsBeforeManifestResolved).toEqual(
			expect.arrayContaining([breakerKey, templateKey, manifestKey]),
		)
		expect(response.status).toBe(429)
		expect(response.headers.get('Server-Timing')).toMatch(/\busageGate;dur=/)
		expect(response.headers.get('Server-Timing')).not.toMatch(
			/\bappLoader;dur=/,
		)
		expect(reads.filter((key) => key === breakerKey)).toHaveLength(1)
		expect(loader.get).not.toHaveBeenCalled()
		expect(loader.load).not.toHaveBeenCalled()
	} finally {
		template.resolve(null)
		mutableEnv.BUNDLE_ARTIFACTS_KV = realKv
		mutableEnv.APP_LOADER = realLoader
		resetIsolateState()
		approvedCommitCache.delete(publicApp.id)
		await env.APP_DB.prepare(
			"UPDATE package_capability_approvals SET published_commit = ? WHERE id = 'approval-cost-public'",
		)
			.bind(publicApp.approvedCommit)
			.run()
	}
})

test.each(['wildcard', 'custom'] as const)(
	'cold anonymous %s admission takes one primary D1 call and observes publication and approval changes',
	async (host) => {
		configureOrigins({
			packageAppBaseUrl: packageAppOrigin,
			runtime: 'production',
		})
		await seedPackageAppAccessFixture()
		const { orgId, orgSlug, publicApp } = accessFixture
		await env.APP_DB.batch([
			env.APP_DB.prepare(
				'UPDATE entity_sources SET published_commit = ?, serving_commit = ?, held_commit = NULL WHERE id = ?',
			).bind(
				publicApp.approvedCommit,
				publicApp.approvedCommit,
				`src-${publicApp.id}`,
			),
			env.APP_DB.prepare(
				"DELETE FROM package_capability_approvals WHERE package_id = ? AND id <> 'approval-cost-public'",
			).bind(publicApp.id),
		])
		const source = await getEntitySourceById(env.APP_DB, `src-${publicApp.id}`)
		if (!source) throw new Error('Missing fixture source')
		const customHostname = 'admission.customer-test.example'
		if (host === 'custom') {
			await env.APP_DB.prepare(
				`INSERT INTO package_app_custom_hostnames (
					id, hostname, binding_kind, package_id, hostname_status, ssl_status,
					created_at, updated_at
				) VALUES ('admission-host', ?, 'app', ?, 'active', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
				.bind(customHostname, publicApp.id)
				.run()
		}
		const rollbackCommit = 'commit-cost-public-rollback'
		const unapprovedCommit = 'commit-cost-public-unapproved'
		const asset = '/_assets/__version.json'
		for (const commit of [publicApp.approvedCommit, rollbackCommit]) {
			await writePublishedSourceSnapshot({
				env,
				source: { ...source, published_commit: commit },
				files: {
					'package.json': JSON.stringify({
						name: `@${orgSlug}/${publicApp.slug}`,
						kody: {
							description: 'Anonymous admission fixture',
							app: { entry: './app.ts' },
						},
					}),
				},
			})
		}
		const origin =
			host === 'custom'
				? `https://${customHostname}`
				: `https://${publicApp.slug}--${orgSlug}.packages.isolated.test`
		const realDb = env.APP_DB
		const counting = createCountingD1(realDb)
		const mutableEnv = env as unknown as { APP_DB: D1Database }
		const invalidate = () => {
			invalidateInvokeContractFreshness({
				userId: orgId,
				packageIdOrKodyIds: [publicApp.id],
				packageAppSlugs: [publicApp.slug],
				sourceId: source.id,
			})
			approvedCommitCache.delete(publicApp.id)
		}
		const setCommits = async (commit: string | null) => {
			await realDb
				.prepare(
					'UPDATE entity_sources SET published_commit = ?, serving_commit = ? WHERE id = ?',
				)
				.bind(commit, commit, source.id)
				.run()
			invalidate()
		}
		const assertServes = async (commit: string) => {
			const response = await workerFetch(origin + asset)
			expect(response.status).toBe(200)
			await expect(response.json()).resolves.toMatchObject({
				publishedCommit: commit,
			})
			return response
		}
		const assertDenied = async () => {
			const response = await workerFetch(origin + asset)
			expect(response.status).toBe(403)
			expect(response.headers.get('X-Kody-Handoff')).toBe('required')
		}
		invalidate()
		mutableEnv.APP_DB = counting.db
		try {
			const cold = await assertServes(publicApp.approvedCommit)
			expect(cold.headers.get('Server-Timing')).toMatch(/\badmission;dur=/)
			const hostnameReads = counting.statements.filter((sql) =>
				sql.includes('FROM package_app_custom_hostnames'),
			)
			expect(hostnameReads).toHaveLength(host === 'custom' ? 1 : 0)
			expect(counting.roundTrips - hostnameReads.length).toBe(1)
			expect(counting.statements).toContainEqual(
				expect.stringMatching(/^WITH owner AS /),
			)

			counting.reset()
			await assertServes(publicApp.approvedCommit)
			expect(counting.roundTrips).toBe(0)

			await setCommits(null)
			await assertDenied()
			await setCommits(publicApp.approvedCommit)
			await realDb
				.prepare(
					'UPDATE saved_packages SET is_internet_visible = 0 WHERE id = ?',
				)
				.bind(publicApp.id)
				.run()
			invalidate()
			await assertDenied()
			await realDb
				.prepare(
					'UPDATE saved_packages SET is_internet_visible = 1 WHERE id = ?',
				)
				.bind(publicApp.id)
				.run()
			invalidate()
			await assertServes(publicApp.approvedCommit)

			await realDb
				.prepare(
					`INSERT INTO package_capability_approvals (
					id, package_id, owner_user_id, published_commit, fingerprint,
					capability_set_json, approved_by_user_id, approved_at, created_at, served_at
				) VALUES ('approval-rollback', ?, ?, ?, 'rollback', '[]', ?, '2026-09-01', '2026-09-01', '2026-09-01')`,
				)
				.bind(publicApp.id, orgId, rollbackCommit, orgId)
				.run()
			await setCommits(unapprovedCommit)
			await assertServes(rollbackCommit)
			await setCommits(publicApp.approvedCommit)
			await assertServes(publicApp.approvedCommit)
			await setCommits(rollbackCommit)
			await assertServes(rollbackCommit)
			await realDb
				.prepare(
					'DELETE FROM package_capability_approvals WHERE package_id = ?',
				)
				.bind(publicApp.id)
				.run()
			approvedCommitCache.delete(publicApp.id)
			await assertDenied()
		} finally {
			mutableEnv.APP_DB = realDb
			invalidate()
		}
	},
)

async function seedAdmissionRefreshFixture() {
	configureOrigins({
		packageAppBaseUrl: packageAppOrigin,
		runtime: 'production',
	})
	await seedPackageAppAccessFixture()
	const { orgId, orgSlug, publicApp } = accessFixture
	const db = env.APP_DB
	const sourceId = `src-${publicApp.id}`
	await db.batch([
		db
			.prepare(
				'UPDATE entity_sources SET published_commit = ?, serving_commit = ?, held_commit = NULL WHERE id = ?',
			)
			.bind(publicApp.approvedCommit, publicApp.approvedCommit, sourceId),
		db
			.prepare(
				"DELETE FROM package_capability_approvals WHERE package_id = ? AND id <> 'approval-cost-public'",
			)
			.bind(publicApp.id),
	])
	const invalidate = () => {
		invalidateInvokeContractFreshness({
			userId: orgId,
			packageIdOrKodyIds: [publicApp.id],
			packageAppSlugs: [publicApp.slug],
			sourceId,
		})
		invalidateApprovedCommit(publicApp.id)
	}
	invalidate()
	return {
		db,
		orgId,
		orgSlug,
		publicApp,
		sourceId,
		invalidate,
		asset: '/_assets/__version.json',
		wildcard: `https://${publicApp.slug}--${orgSlug}.packages.isolated.test`,
	}
}

function interceptAdmission(
	db: D1Database,
	afterRead: (row: Record<string, unknown> | null) => Promise<void> | void,
) {
	const wrapped = createCountingD1(db)
	return {
		batch: wrapped.db.batch,
		exec: wrapped.db.exec,
		withSession: wrapped.db.withSession,
		dump: wrapped.db.dump,
		prepare(query: string) {
			const statement = wrapped.db.prepare(query)
			if (!query.startsWith('WITH owner AS')) return statement
			return {
				...statement,
				bind(...values: Array<unknown>) {
					const bound = statement.bind(...values)
					return {
						...bound,
						async first() {
							const row = await bound.first<Record<string, unknown>>()
							await afterRead(row)
							return row
						},
					}
				},
			} as D1PreparedStatement
		},
	}
}

test('an admission error starts neither app preparation nor the loader', async () => {
	const { db, wildcard, invalidate } = await seedAdmissionRefreshFixture()
	const error = new Error('admission read failed')
	const get = vi.fn()
	const load = vi.fn()
	const readArtifact = vi.fn()
	try {
		await expect(
			handlePackageAppOriginRequest(new Request(wildcard), {
				...env,
				APP_DB: interceptAdmission(db, () => {
					throw error
				}),
				BUNDLE_ARTIFACTS_KV: { get: readArtifact } as unknown as KVNamespace,
				APP_LOADER: { get, load } as unknown as Env['APP_LOADER'],
			}),
		).rejects.toThrow(error)
		expect(readArtifact).not.toHaveBeenCalled()
		expect(get).not.toHaveBeenCalled()
		expect(load).not.toHaveBeenCalled()
	} finally {
		invalidate()
	}
})

test('an admission snapshot read before approval invalidation cannot restore the revoked approval', async () => {
	const { db, publicApp, invalidate, asset, wildcard } =
		await seedAdmissionRefreshFixture()
	const mutableEnv = env as unknown as { APP_DB: D1Database }
	const prepare = db.prepare.bind(db)
	let invalidated = false
	mutableEnv.APP_DB = interceptAdmission(db, async () => {
		if (!invalidated) {
			invalidated = true
			await prepare(
				'DELETE FROM package_capability_approvals WHERE package_id = ?',
			)
				.bind(publicApp.id)
				.run()
			invalidateApprovedCommit(publicApp.id)
		}
	})
	try {
		expect((await workerFetch(wildcard + asset)).status).toBe(403)
		expect(invalidated).toBe(true)
		expect((await workerFetch(wildcard + asset)).status).toBe(403)
	} finally {
		mutableEnv.APP_DB = db
		invalidate()
	}
})

/**
 * Every statement fails with the production overload error for `durationMs`
 * from the first visit token read.
 */
function overloadedD1(db: D1Database, durationMs: number) {
	let endsAt: number | null = null
	let refused = 0
	const guard =
		<Args extends Array<unknown>, Result>(
			sql: string,
			call: (...args: Args) => Promise<Result>,
		) =>
		async (...args: Args) => {
			if (sql.includes('FROM api_tokens')) endsAt ??= Date.now() + durationMs
			if (endsAt !== null && Date.now() < endsAt) {
				refused++
				throw new Error(
					'D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.',
				)
			}
			return await call(...args)
		}
	const wrapStatement = (
		sql: string,
		statement: D1PreparedStatement,
	): D1PreparedStatement =>
		({
			...statement,
			bind: (...values: Array<unknown>) =>
				wrapStatement(sql, statement.bind(...values)),
			first: guard(sql, (column: string) => statement.first(column)),
			all: guard(sql, () => statement.all()),
			run: guard(sql, () => statement.run()),
		}) as D1PreparedStatement
	return {
		db: {
			...db,
			prepare: (sql: string) => wrapStatement(sql, db.prepare(sql)),
		} as D1Database,
		refused: () => refused,
	}
}

test('a burst of asset reads on an agent visit survives a short D1 overload with one access check, which never admits a revoked token', async () => {
	const fixture = await seedAdmissionRefreshFixture()
	const { orgSlug, publicApp, wildcard, asset, invalidate } = fixture
	const commit = await publishAdmissionRefreshFixture(fixture)
	const stableUserId = testStableUserIdFromEmail(
		accessFixture.people.owner.email,
	)
	const token = await seedAgentApiToken('owner')
	// Private, so a refused visit never falls back to the anonymous serve.
	const setInternetVisible = (visible: 0 | 1) =>
		env.APP_DB.prepare(
			'UPDATE saved_packages SET is_internet_visible = ? WHERE id = ?',
		)
			.bind(visible, publicApp.id)
			.run()
	await setInternetVisible(0)
	const [setCookie] = await createPackageAppSessionCookie({
		env,
		session: {
			stableUserId,
			username: orgSlug,
			credential: { kind: 'api-token', id: token.id, scopes: ['app:execute'] },
			host: new URL(wildcard).host,
		},
		slug: publicApp.slug,
		secure: true,
		expiresAt: Date.now() + 60 * 60 * 1000,
	})
	const Cookie = setCookie?.split(';')[0] ?? ''
	const counted = createCountingD1(env.APP_DB)
	const tokenReads = () =>
		counted.statements.filter((sql) => sql.includes('FROM api_tokens'))
	const accessChecks = () =>
		counted.statements.filter((sql) => sql.includes('SELECT access_epoch'))
	const overload = overloadedD1(counted.db, 400)
	const bindings = { ...env, APP_DB: overload.db }
	const fetchAsset = (requestEnv: Env) =>
		handlePackageAppOriginRequest(
			new Request(wildcard + asset, { headers: { Cookie } }),
			requestEnv,
		)
	try {
		invalidatePackageAppOwnerCache({ stableUserId })
		const burst = await Promise.all(
			Array.from({ length: 64 }, () => fetchAsset(bindings)),
		)
		expect(new Set(burst.map((response) => response?.status))).toEqual(
			new Set([200]),
		)
		await expect(burst[0]?.json()).resolves.toMatchObject({
			publishedCommit: commit,
		})
		expect(overload.refused()).toBeGreaterThan(0)
		expect(accessChecks()).toHaveLength(1)

		// A check that began while the token was live is still pending when the
		// token is revoked. It does not admit a read that arrives afterwards.
		counted.reset()
		const reached = Promise.withResolvers<void>()
		const release = Promise.withResolvers<void>()
		const paused = {
			...counted.db,
			prepare(sql: string) {
				const statement = counted.db.prepare(sql)
				if (!sql.includes('SELECT access_epoch')) return statement
				return {
					bind: (...values: Array<unknown>) => ({
						async first() {
							reached.resolve()
							await release.promise
							return await statement.bind(...values).first()
						},
					}),
				}
			},
		} as unknown as D1Database
		const pausedBindings = { ...env, APP_DB: paused }
		const before = fetchAsset(pausedBindings)
		await reached.promise
		await revokeApiToken({
			db: env.APP_DB,
			userId: stableUserId,
			tokenId: token.id,
		})
		const after = fetchAsset(pausedBindings)
		await vi.waitFor(() => expect(tokenReads()).toHaveLength(3))
		release.resolve()
		expect((await before)?.status).toBe(200)
		expect((await after)?.status).toBe(403)
		expect(accessChecks()).toHaveLength(1)
	} finally {
		await setInternetVisible(1)
		invalidate()
	}
})

test('an expired edge admission snapshot does not consume a D1 retry', async () => {
	const fixture = await seedAdmissionRefreshFixture()
	const { db, orgSlug, publicApp, wildcard, asset, invalidate } = fixture
	const commit = await publishAdmissionRefreshFixture(fixture)
	const key = packageAppAdmissionSnapshotKey({
		handle: orgSlug,
		slug: publicApp.slug,
	})
	const request = new Request(wildcard + asset)
	const fetchAsset = (bindings: Env, useEdgeAdmission: boolean) =>
		handlePackageAppOriginRequest(request, bindings, undefined, {
			useEdgeAdmission,
		})

	const kv = env.BUNDLE_ARTIFACTS_KV
	try {
		let snapshotRow: Record<string, unknown> | null = null
		const initial = await fetchAsset(
			{
				...env,
				APP_DB: interceptAdmission(db, (row) => {
					snapshotRow = row
				}),
			},
			false,
		)
		expect(initial?.status).toBe(200)
		expect(snapshotRow).not.toBeNull()
		invalidate()

		const now = Date.now()
		let offset = 0
		const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + offset)
		const get = vi.fn(
			async (lookupKey: string, options: KVNamespaceGetOptions<'json'>) => {
				if (lookupKey !== key) return kv.get(lookupKey, options)
				return {
					readStartedAt: Date.now() - packageAppAdmissionSnapshotMaxAgeMs + 1,
					get value() {
						offset = 1
						return { ...snapshotRow, cache_revision: 0 }
					},
				}
			},
		)
		const snapshotKv = new Proxy(kv, {
			get(target, property) {
				if (property === 'get') return get
				const value: unknown = Reflect.get(target, property, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		let reads = 0
		try {
			const response = await fetchAsset(
				{
					...env,
					BUNDLE_ARTIFACTS_KV: snapshotKv,
					APP_DB: interceptAdmission(db, () => {
						if (++reads === 1) invalidateApprovedCommit('unrelated-package')
					}),
				},
				true,
			)
			expect(response?.status).toBe(200)
			await expect(response?.json()).resolves.toMatchObject({
				publishedCommit: commit,
			})
			expect(reads).toBe(2)
			expect(
				get.mock.calls.filter(([lookupKey]) => lookupKey === key),
			).toHaveLength(1)
		} finally {
			clock.mockRestore()
		}
	} finally {
		invalidate()
	}
})

test('anonymous admission gives up without a cached denial during continual invalidation', async () => {
	const { db, publicApp, invalidate, asset, wildcard } =
		await seedAdmissionRefreshFixture()
	const mutableEnv = env as unknown as { APP_DB: D1Database }
	let reads = 0
	mutableEnv.APP_DB = interceptAdmission(db, () => {
		reads++
		invalidateApprovedCommit('unrelated-package')
	})
	try {
		const response = await workerFetch(wildcard + asset)
		expect(response.status).toBe(403)
		expect(reads).toBe(2)
		expect(approvedCommitCache.get(publicApp.id)).toBeNull()
	} finally {
		mutableEnv.APP_DB = db
		invalidate()
	}
})

async function publishAdmissionRefreshFixture(
	fixture: Awaited<ReturnType<typeof seedAdmissionRefreshFixture>>,
) {
	const { db, publicApp, orgSlug, orgId, sourceId } = fixture
	const source = await getEntitySourceById(db, sourceId)
	if (!source) throw new Error('Missing fixture source')
	const newCommit = 'commit-cost-public-refresh'
	for (const commit of [publicApp.approvedCommit, newCommit]) {
		await writePublishedSourceSnapshot({
			env,
			source: { ...source, published_commit: commit },
			files: {
				'package.json': JSON.stringify({
					name: `@${orgSlug}/${publicApp.slug}`,
					kody: {
						description: 'Admission refresh fixture',
						app: { entry: './app.ts' },
					},
				}),
			},
		})
	}
	await db.batch([
		db
			.prepare(
				'UPDATE entity_sources SET published_commit = ?, serving_commit = ? WHERE id = ?',
			)
			.bind(newCommit, newCommit, sourceId),
		db
			.prepare(
				`INSERT INTO package_capability_approvals (
				id, package_id, owner_user_id, published_commit, fingerprint,
				capability_set_json, approved_by_user_id, approved_at, created_at, served_at
			) VALUES ('approval-cost-refresh', ?, ?, ?, 'refresh', '[]', ?, '2026-10-01', '2026-10-01', '2026-10-01')`,
			)
			.bind(publicApp.id, orgId, newCommit, orgId),
	])
	return newCommit
}

test('an older admission read cannot overwrite an approval cached after it began', async () => {
	const fixture = await seedAdmissionRefreshFixture()
	const { db, orgId, publicApp, invalidate, asset, wildcard } = fixture
	const lookup = await resolveSavedPackageForPackageAppSlug({
		db,
		userId: orgId,
		slug: publicApp.slug,
	})
	const mutableEnv = env as unknown as { APP_DB: D1Database }
	let newerApproval: string | undefined
	let reads = 0
	mutableEnv.APP_DB = interceptAdmission(db, async () => {
		reads++
		if (reads !== 1) return
		newerApproval = await publishAdmissionRefreshFixture(fixture)
		await expect(
			resolveInternetVisibleApprovedCommit({
				env: { ...env, APP_DB: db },
				lookup,
			}),
		).resolves.toBe(newerApproval)
	})
	try {
		const response = await workerFetch(wildcard + asset)
		expect(response.status).toBe(200)
		expect(reads).toBe(2)
		await expect(response.json()).resolves.toMatchObject({
			publishedCommit: newerApproval,
		})
		await expect(approvedCommitCache.get(publicApp.id)).resolves.toBe(
			newerApproval,
		)
		const next = await workerFetch(wildcard + asset)
		expect(next.status).toBe(200)
		await expect(next.json()).resolves.toMatchObject({
			publishedCommit: newerApproval,
		})
		expect(reads).toBe(2)
	} finally {
		mutableEnv.APP_DB = db
		invalidate()
	}
})

test('a cold custom host refreshes an older cached approval for subsequent requests', async () => {
	const fixture = await seedAdmissionRefreshFixture()
	const { db, publicApp, invalidate, asset } = fixture
	const hostname = 'admission-refresh.customer-test.example'
	try {
		const newCommit = await publishAdmissionRefreshFixture(fixture)
		approvedCommitCache.set(
			publicApp.id,
			Promise.resolve(publicApp.approvedCommit),
		)
		await db
			.prepare(
				`INSERT INTO package_app_custom_hostnames (
					id, hostname, binding_kind, package_id, hostname_status, ssl_status,
					created_at, updated_at
				) VALUES ('admission-refresh-host', ?, 'app', ?, 'active', 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
			)
			.bind(hostname, publicApp.id)
			.run()

		const first = await workerFetch(`https://${hostname}${asset}`)
		expect(first.status).toBe(200)
		expect(first.headers.get('Server-Timing')).toMatch(/\badmission;dur=/)
		await expect(first.json()).resolves.toMatchObject({
			publishedCommit: newCommit,
		})
		const second = await workerFetch(`https://${hostname}${asset}`)
		expect(second.status).toBe(200)
		expect(second.headers.get('Server-Timing')).not.toMatch(/\badmission;dur=/)
		await expect(second.json()).resolves.toMatchObject({
			publishedCommit: newCommit,
		})
	} finally {
		invalidate()
	}
})

test.each(['republished', 'revoked'] as const)(
	'a cold manifest source rechecks a warm approval after it was %s',
	async (change) => {
		const fixture = await seedAdmissionRefreshFixture()
		const { db, orgId, publicApp, sourceId, invalidate, wildcard, asset } =
			fixture
		try {
			const commit = await publishAdmissionRefreshFixture(fixture)
			const warm = await workerFetch(wildcard + asset)
			expect(warm.status).toBe(200)
			await warm.body?.cancel()
			invalidateInvokeContractFreshness({
				userId: orgId,
				packageIdOrKodyIds: [publicApp.id],
				packageAppSlugs: [publicApp.slug],
				sourceId,
			})
			await resolveSavedPackageForPackageAppSlug({
				db,
				userId: orgId,
				slug: publicApp.slug,
			})
			await expect(approvedCommitCache.get(publicApp.id)).resolves.toBe(commit)
			if (change === 'revoked') {
				await db
					.prepare(
						'DELETE FROM package_capability_approvals WHERE package_id = ?',
					)
					.bind(publicApp.id)
					.run()
			} else {
				approvedCommitCache.set(
					publicApp.id,
					Promise.resolve(publicApp.approvedCommit),
				)
			}

			const response = await workerFetch(wildcard + asset)
			expect(response.headers.get('Server-Timing')).toMatch(/\badmission;dur=/)
			if (change === 'revoked') {
				expect(response.status).toBe(403)
				expect(response.headers.get('X-Kody-Handoff')).toBe('required')
				expect((await workerFetch(wildcard + asset)).status).toBe(403)
			} else {
				expect(response.status).toBe(200)
				await expect(response.json()).resolves.toMatchObject({
					publishedCommit: commit,
				})
			}
		} finally {
			invalidate()
		}
	},
)

test.each(['warm', 'cold'] as const)(
	'a slug reassigned to another package does not poison the old package’s %s approval',
	async (cache) => {
		const fixture = await seedAdmissionRefreshFixture()
		const { db, orgId, orgSlug, publicApp, invalidate, asset, wildcard } =
			fixture
		const { unapprovedPublicApp } = accessFixture
		try {
			await resolveSavedPackageForPackageAppSlug({
				db,
				userId: orgId,
				slug: publicApp.slug,
			})
			if (cache === 'warm') {
				approvedCommitCache.set(
					publicApp.id,
					Promise.resolve(publicApp.approvedCommit),
				)
			}
			await db.batch([
				db
					.prepare(
						'UPDATE saved_packages SET name = ?, kody_id = ? WHERE id = ?',
					)
					.bind(`@${orgSlug}/moved-site`, 'moved-site', publicApp.id),
				db
					.prepare(
						'UPDATE saved_packages SET name = ?, kody_id = ? WHERE id = ?',
					)
					.bind(
						`@${orgSlug}/${publicApp.slug}`,
						publicApp.slug,
						unapprovedPublicApp.id,
					),
			])

			expect((await workerFetch(wildcard + asset)).status).toBe(403)
			if (cache === 'warm') {
				await expect(approvedCommitCache.get(publicApp.id)).resolves.toBe(
					publicApp.approvedCommit,
				)
			} else {
				expect(approvedCommitCache.get(publicApp.id)).toBeNull()
			}
		} finally {
			invalidate()
		}
	},
)
