import {
	mintPersonId,
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { resolveHostedPackageAppLocation } from '@kody-internal/shared/public-urls.ts'
import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { http, HttpResponse } from 'msw'
import { beforeAll, expect, test } from 'vitest'
import { createPackageAppSessionCookie } from '#app/package-app-session.ts'
import { saveSecret } from '#worker/secrets/service.ts'
import { ensurePersonalOrg } from '#worker/orgs/provision.ts'
import {
	forgetPackageAppRunsAs,
	recordPackageAppPublisher,
	recordPackageAppPublisherUnknown,
} from '#worker/package-runtime/package-app-authority.ts'
import { insertPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import { createMswWorkerServer } from '#worker/test-support/msw-worker-server.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import {
	credentialGrant,
	grantPackageAppProfile,
} from '#worker/test-support/package-app-publisher-profile.ts'
import { setupServedPackageApp } from '#worker/test-support/served-package-app.ts'
import { fetchRuntimeWorkerRequest } from '#worker/package-app-http.ts'
import {
	createPackageAppPrewarmHeader,
	packageAppPrewarmHeader,
	packageAppPrewarmMountParam,
	packageAppPrewarmPath,
} from './package-app-prewarm-protocol.ts'

/**
 * A signed-in person outside the publishing team org opens an approved
 * internet-visible app through the real package-app origin. The app's
 * publisher-supplied credential reaches a stub upstream through the fetch
 * gateway; the visitor never sees the value and gains no membership or role.
 */

const testEnv = env as Env & {
	TEST_MIGRATIONS: Array<D1Migration>
	TEST_AUDIT_MIGRATIONS: Array<D1Migration>
}

beforeAll(async () => {
	await applyD1Migrations(testEnv.APP_DB, testEnv.TEST_MIGRATIONS)
	await applyD1Migrations(testEnv.AUDIT_DB, testEnv.TEST_AUDIT_MIGRATIONS)
	const mutableEnv = env as unknown as Record<string, string | undefined>
	mutableEnv.APP_BASE_URL = 'https://app.kody.test:8788'
	mutableEnv.PACKAGE_APP_BASE_URL = 'https://packages.isolated.test'
	mutableEnv.SENTRY_ENVIRONMENT = 'production'
})

const stubHost = 'publisher-stub.example.test'

test.each([
	['visitor-app', false],
	['a'.repeat(55), true],
] as const)(
	'a signed prewarm for %s starts the real Loader isolate, not the authored fetch handler',
	async (kodyId, pathMounted) => {
		const t = await setupServedPackageApp({
			prewarm: true,
			kodyId,
			appSource:
				'export default { fetch() { return new Response(null, { status: 418 }) } }',
		})
		const commit = t.savedPackage.publishedCommit
		const now = new Date().toISOString()
		await env.APP_DB.prepare(
			'UPDATE entity_sources SET serving_commit = ? WHERE id = ?',
		)
			.bind(commit, t.savedPackage.sourceId)
			.run()
		const approve = () =>
			insertPackageCapabilityApproval(env.APP_DB, {
				id: `approval-${t.packageId}`,
				package_id: t.packageId,
				owner_user_id: t.appOwnerId,
				published_commit: commit,
				fingerprint: `fingerprint-${t.packageId}`,
				capability_set_json: '[]',
				dependency_snapshot_json: '{}',
				approved_by_user_id: t.ownerId,
				approved_at: now,
			})
		const { hostedUrl, appBasePath } = resolveHostedPackageAppLocation({
			packageAppBaseUrl: 'https://packages.isolated.test',
			appBaseUrl: 'https://app.kody.test:8788',
			username: t.appSlug,
			kodyId,
		})
		expect(appBasePath).toBe(pathMounted ? `/${kodyId}` : '')
		const endpoint = new URL(packageAppPrewarmPath, hostedUrl)
		if (appBasePath)
			endpoint.searchParams.set(packageAppPrewarmMountParam, appBasePath)
		const url = endpoint.href
		const header = await createPackageAppPrewarmHeader({
			secret: env.COOKIE_SECRET,
			url,
			packageId: t.packageId,
			commit,
		})
		const call = (url: string, headers?: HeadersInit) =>
			fetchRuntimeWorkerRequest(
				new Request(url, { method: 'HEAD', headers }),
				env,
				{ waitUntil: (work) => void work },
			)
		expect(
			(await call(url, { [packageAppPrewarmHeader]: 'forged' })).status,
		).toBe(404)
		expect(
			(await call(url, { [packageAppPrewarmHeader]: header })).status,
		).toBe(404)
		await approve()
		expect(
			(await call(url, { [packageAppPrewarmHeader]: header })).status,
		).toBe(204)
		expect((await call(hostedUrl)).status).toBe(418)
	},
)

const publisherSecretPrefix = 'synthetic-publisher-token-value'
const visitorSecret = 'synthetic-visitor-token-value'

const appSource = `import { credential, packageStorage } from 'kody:runtime'
export default {
	async fetch(request, env, ctx) {
		switch (new URL(request.url).searchParams.get('mode')) {
			case 'unused':
				await packageStorage().get('missing')
				return new Response('unused')
			case 'wait':
				ctx.waitUntil(new Promise((resolve) => setTimeout(resolve, 1500)))
				return new Response(null, { status: 204 })
		}
		const msg = (e) => String(e?.body?.code ?? e?.code ?? '') + ' ' + String(e?.message ?? e).slice(0, 300)
		const out = {}
		try {
			const shared = await credential('shared')
			out.handle = { name: shared.name, scope: shared.scope, keys: Object.keys(shared).sort() }
			const res = await shared.fetch('https://${stubHost}/check')
			out.status = res.status
			out.upstream = await res.json()
		} catch (e) { out.error = msg(e) }
		try {
			await credential.visitor('shared')
			out.visitorOpened = true
		} catch (e) { out.visitorError = msg(e) }
		return Response.json(out)
	},
}`

const publisherNeed = {
	shared: {
		description: 'Shared stub credential.',
		provider: 'publisher-stub',
		supplier: 'publisher',
	},
}

async function storeStubCredential(input: {
	ownerId: string
	name: string
	value: string
}) {
	await saveSecret({
		env,
		userId: input.ownerId,
		scope: 'user',
		name: input.name,
		value: input.value,
		audit: null,
	} as never)
	await env.APP_DB.prepare(
		`UPDATE secret_entries
		 SET kind = 'secret', provider = 'publisher-stub', allowed_hosts = ?, inject_json = ?
		 WHERE name = ?`,
	)
		.bind(
			JSON.stringify([stubHost]),
			JSON.stringify({
				kind: 'header',
				name: 'Authorization',
				format: 'Bearer {value}',
			}),
			input.name,
		)
		.run()
}

async function setup(input: {
	credentials: Record<string, unknown>
	approved?: boolean
	publisherCredential?: boolean
	visitorCredential?: boolean
}) {
	const t = await setupServedPackageApp({
		appSource,
		teamOrg: true,
		credentials: input.credentials,
	})
	const publisherSecret = `${publisherSecretPrefix}-${t.packageId}`
	const scope = {
		orgId: ownerIdFromStored(t.appOwnerId),
		packageId: t.packageId,
	}
	await recordPackageAppPublisher({
		db: env.APP_DB,
		scope,
		personId: personIdFromStored(t.ownerId),
	})
	forgetPackageAppRunsAs(scope)
	if (input.approved !== false) {
		const now = new Date().toISOString()
		await insertPackageCapabilityApproval(env.APP_DB, {
			id: `approval-${t.packageId}`,
			package_id: t.packageId,
			owner_user_id: t.appOwnerId,
			published_commit: t.savedPackage.publishedCommit,
			fingerprint: `fingerprint-${t.packageId}`,
			capability_set_json: '[]',
			dependency_snapshot_json: '{}',
			approved_by_user_id: t.ownerId,
			approved_at: now,
		})
	}
	if (input.publisherCredential !== false) {
		await storeStubCredential({
			ownerId: t.appOwnerId,
			name: `publisher-stub-${t.packageId}`,
			value: publisherSecret,
		})
		const grant = await credentialGrant(
			env.APP_DB,
			`publisher-stub-${t.packageId}`,
		)
		if (grant) {
			await grantPackageAppProfile({
				db: env.APP_DB,
				orgId: t.appOwnerId,
				packageId: t.packageId,
				publisherId: t.ownerId,
				grants: [grant],
			})
		}
	}
	const outsiderId = mintPersonId() as string
	const outsiderName = `out-${outsiderId.slice(-10)}`
	await env.APP_DB.prepare(
		`INSERT INTO users (username, email, password_hash, stable_user_id)
		 VALUES (?, ?, 'hash', ?)`,
	)
		.bind(outsiderName, `${outsiderName}@example.com`, outsiderId)
		.run()
	await ensurePersonalOrg(env.APP_DB, {
		stableUserId: outsiderId,
		username: outsiderName,
	})
	if (input.visitorCredential) {
		await storeStubCredential({
			ownerId: outsiderId,
			name: `visitor-stub-${t.packageId}`,
			value: visitorSecret,
		})
	}
	const [sessionCookie] = await createPackageAppSessionCookie({
		env,
		session: { stableUserId: outsiderId, username: t.appSlug },
		slug: t.savedPackage.kodyId,
		secure: true,
		expiresAt: Date.now() + 60 * 60 * 1000,
	})
	const cookie = sessionCookie?.split(';')[0] ?? ''
	const grantSignIn = async (scopes: string) => {
		await env.APP_DB.prepare(
			`INSERT INTO package_app_oauth_grants (
				id, person_id, org_username, kody_id, scopes, created_at
			) VALUES (?, ?, ?, ?, ?, ?)`,
		)
			.bind(
				`grant-${t.packageId}`,
				outsiderId,
				t.appSlug,
				t.savedPackage.kodyId,
				scopes,
				new Date().toISOString(),
			)
			.run()
	}
	const seen: Array<string | null> = []
	const open = async (options?: {
		anonymous?: boolean
		mode?: 'unused' | 'wait'
	}) => {
		using _server = createMswWorkerServer(
			[
				http.get(`https://${stubHost}/check`, ({ request }) => {
					const auth = request.headers.get('Authorization')
					seen.push(
						auth === `Bearer ${publisherSecret}`
							? 'publisher'
							: auth === `Bearer ${visitorSecret}`
								? 'visitor'
								: 'none',
					)
					return HttpResponse.json({
						authenticated: auth === `Bearer ${publisherSecret}`,
					})
				}),
			],
			{ onUnhandledFrame: 'bypass' } as never,
		)
		const response = await exports.default.fetch(
			new Request(
				`https://${t.appSlug}.packages.isolated.test/packages/${t.savedPackage.kodyId}${options?.mode ? `?mode=${options.mode}` : ''}`,
				{
					redirect: 'manual',
					headers: {
						...(!options?.anonymous && { Cookie: cookie }),
						Accept: 'application/json',
					},
				},
			),
		)
		const text = await response.text()
		return { response, text }
	}
	const membershipRows = async () =>
		(
			await env.APP_DB.prepare(
				`SELECT org_id, role FROM org_memberships WHERE user_id = ?`,
			)
				.bind(outsiderId)
				.all()
		).results
	return { t, outsiderId, grantSignIn, open, seen, membershipRows }
}

const executorNeed = (required: boolean) => ({
	github: {
		description: 'Visitor stub credential.',
		provider: 'github',
		supplier: 'executor',
		required,
	},
})

test('anonymous native fetch does not activate an unused credential visit and activates a used one', async () => {
	const s = await setup({ credentials: publisherNeed })
	await env.APP_DB.batch([
		env.APP_DB.prepare(
			'CREATE TABLE visit_inserts (nonce TEXT, response_done INTEGER, pending_at_response_end INTEGER)',
		),
		env.APP_DB
			.prepare(`CREATE TRIGGER record_visit_inserts AFTER INSERT ON package_app_visits
			BEGIN INSERT INTO visit_inserts VALUES (NEW.nonce, NEW.response_done, NULL); END`),
		env.APP_DB
			.prepare(`CREATE TRIGGER record_visit_end AFTER UPDATE OF response_done ON package_app_visits
			WHEN OLD.response_done = 0 AND NEW.response_done = 1
			BEGIN UPDATE visit_inserts SET pending_at_response_end = NEW.work_pending WHERE nonce = NEW.nonce; END`),
	])
	const inserts = async () =>
		(
			await env.APP_DB.prepare(
				'SELECT response_done FROM visit_inserts ORDER BY rowid',
			).all()
		).results
	const completedVisits = () =>
		env.APP_DB.prepare(
			`
		SELECT COUNT(*) AS count FROM package_app_visits
		WHERE nonce IN (SELECT nonce FROM visit_inserts) AND response_done = 1 AND work_pending = 0
	`,
		).first<number>('count')
	try {
		const unused = await s.open({ anonymous: true, mode: 'unused' })
		expect(unused.response.status).toBe(200)
		expect(unused.text).toBe('unused')
		await expect.poll(inserts).toEqual([{ response_done: 1 }])
		const used = await s.open({ anonymous: true })
		expect(used.response.status).toBe(200)
		expect(JSON.parse(used.text)).toMatchObject({
			status: 200,
			upstream: { authenticated: true },
		})
		expect(s.seen).toEqual(['publisher'])
		expect(await inserts()).toEqual([
			{ response_done: 1 },
			{ response_done: 0 },
		])
		await expect.poll(completedVisits).toBe(2)
		const wait = await s.open({ anonymous: true, mode: 'wait' })
		expect(wait.response.status).toBe(204)
		expect(await inserts()).toEqual([
			{ response_done: 1 },
			{ response_done: 0 },
			{ response_done: 0 },
		])
		const trackedVisit = () =>
			env.APP_DB.prepare(
				`
				SELECT i.pending_at_response_end, v.work_pending
				FROM package_app_visits v JOIN visit_inserts i USING (nonce)
				ORDER BY i.rowid DESC LIMIT 1
			`,
			).first()
		await expect
			.poll(trackedVisit, { timeout: 5000 })
			.toEqual({ pending_at_response_end: 1, work_pending: 0 })
		expect(await completedVisits()).toBe(3)
	} finally {
		await env.APP_DB.batch([
			env.APP_DB.prepare('DROP TRIGGER record_visit_end'),
			env.APP_DB.prepare('DROP TRIGGER record_visit_inserts'),
			env.APP_DB.prepare('DROP TABLE visit_inserts'),
		])
	}
})

function expectNoSecretIn(text: string) {
	expect(text).not.toContain(publisherSecretPrefix)
	expect(text).not.toContain(visitorSecret)
}

async function expectNoNewMembership(s: Awaited<ReturnType<typeof setup>>) {
	expect(await s.membershipRows()).toEqual([
		{ org_id: s.outsiderId, role: 'owner' },
	])
	const { results } = await env.APP_DB.prepare(
		`SELECT id FROM grants WHERE subject_id = ?`,
	)
		.bind(s.outsiderId)
		.all()
	expect(results).toEqual([])
}

test(
	'a signed-in outsider uses the approved app publisher credential through origin, runtime and gateway without seeing it or joining the org',
	{ timeout: 120_000 },
	async () => {
		const s = await setup({ credentials: publisherNeed })
		await s.grantSignIn('profile')
		const originalDb = env.APP_DB
		const mutableEnv = env as unknown as { APP_DB: D1Database }
		const counting = createCountingD1(originalDb)
		mutableEnv.APP_DB = counting.db
		const { response, text } = await s.open().finally(() => {
			mutableEnv.APP_DB = originalDb
		})
		expect(response.status).toBe(200)
		expect(
			counting.statements.filter((sql) =>
				sql.includes('LEFT JOIN feature_flags global_flag'),
			),
		).toEqual([])
		expect(JSON.parse(text)).toMatchObject({
			handle: {
				scope: 'org',
				keys: ['fetch', 'hosts', 'kind', 'name', 'scope', 'sign'],
			},
			status: 200,
			upstream: { authenticated: true },
		})
		expect(s.seen).toEqual(['publisher'])
		expectNoSecretIn(text)
		await expectNoNewMembership(s)
	},
)

test(
	'optional-only executor needs still send a signed-in outsider to consent once, then serve the publisher credential',
	{ timeout: 120_000 },
	async () => {
		const s = await setup({
			credentials: { ...publisherNeed, ...executorNeed(false) },
		})
		const first = await s.open()
		expect(first.response.status).toBe(302)
		const location = new URL(String(first.response.headers.get('Location')))
		expect(location.searchParams.get('prompt')).toBe('consent')
		expect(location.searchParams.get('scope')?.split(' ')).toEqual([
			'profile',
			'need:github',
		])
		expect(s.seen).toEqual([])
		// Consent that declines the optional need still serves the app.
		await s.grantSignIn('profile')
		const second = await s.open()
		expect(second.response.status).toBe(200)
		expect(JSON.parse(second.text)).toMatchObject({
			status: 200,
			upstream: { authenticated: true },
		})
		expect(s.seen).toEqual(['publisher'])
		expectNoSecretIn(second.text)
		await expectNoNewMembership(s)
	},
)

test(
	'a required executor need sends a signed-in outsider to consent before the publisher credential runs',
	{ timeout: 120_000 },
	async () => {
		const s = await setup({
			credentials: { ...publisherNeed, ...executorNeed(true) },
		})
		await s.grantSignIn('profile')
		const { response } = await s.open()
		expect(response.status).toBe(302)
		const location = new URL(String(response.headers.get('Location')))
		expect(location.searchParams.get('scope')?.split(' ')).toEqual([
			'profile',
			'need:github',
		])
		expect(s.seen).toEqual([])
		await expectNoNewMembership(s)
	},
)

test(
	'an app without owner approval never runs the publisher credential for a signed-in outsider',
	{ timeout: 120_000 },
	async () => {
		const s = await setup({ credentials: publisherNeed, approved: false })
		await s.grantSignIn('profile')
		const { response, text } = await s.open()
		expect(response.status).not.toBe(200)
		expect(s.seen).toEqual([])
		expectNoSecretIn(text)
		await expectNoNewMembership(s)
	},
)

test(
	'a publisher need with no publisher credential fails closed instead of using the visitor own credential',
	{ timeout: 120_000 },
	async () => {
		const s = await setup({
			credentials: publisherNeed,
			publisherCredential: false,
			visitorCredential: true,
		})
		await s.grantSignIn('profile')
		const { response, text } = await s.open()
		expect(response.status).toBe(200)
		const body = JSON.parse(text)
		expect(body.handle).toBeUndefined()
		expect(body.error).toMatch(/^credential_unbound /)
		expect(s.seen).toEqual([])
		expectNoSecretIn(text)
	},
)

test(
	'with both a publisher and a visitor credential the publisher one is placed and credential.visitor is refused',
	{ timeout: 120_000 },
	async () => {
		const s = await setup({
			credentials: publisherNeed,
			visitorCredential: true,
		})
		await s.grantSignIn('profile')
		const { response, text } = await s.open()
		expect(response.status).toBe(200)
		const body = JSON.parse(text)
		expect(body.upstream).toEqual({ authenticated: true })
		expect(body.visitorOpened).toBeUndefined()
		expect(body.visitorError).toMatch(
			/Credential need "shared" is supplied by the publisher; use credential\("shared"\)/,
		)
		expect(s.seen).toEqual(['publisher'])
		expectNoSecretIn(text)
		await expectNoNewMembership(s)
	},
)

test(
	'warm cross-org app calls honor profile narrowing and publisher removal without affecting another team',
	{ timeout: 120_000 },
	async () => {
		const first = await setup({
			credentials: publisherNeed,
			visitorCredential: true,
		})
		const control = await setup({ credentials: publisherNeed })
		for (const app of [first, control]) {
			await app.grantSignIn('profile')
			const { text } = await app.open()
			expect(JSON.parse(text).upstream).toEqual({ authenticated: true })
			expectNoSecretIn(text)
			expect(app.seen).toEqual(['publisher'])
		}
		expect(first.t.appOwnerId).not.toBe(control.t.appOwnerId)
		expect(first.t.packageId).not.toBe(control.t.packageId)
		const { t } = first
		const profile = {
			db: env.APP_DB,
			orgId: t.appOwnerId,
			packageId: t.packageId,
			publisherId: t.ownerId,
		}
		const grant = await credentialGrant(
			env.APP_DB,
			`publisher-stub-${t.packageId}`,
		)
		if (!grant) throw new Error('Missing fixture credential')
		// Reuse the visitor cookie. Leave cache invalidation to the real writers.
		await grantPackageAppProfile({ ...profile, grants: [] })
		const narrowed = await first.open()
		expect(JSON.parse(narrowed.text).error).toMatch(/^credential_denied /)
		expectNoSecretIn(narrowed.text)
		expect(first.seen).toEqual(['publisher'])
		await grantPackageAppProfile({ ...profile, grants: [grant] })
		const restored = await first.open()
		expectNoSecretIn(restored.text)
		expect(JSON.parse(restored.text).upstream).toEqual({
			authenticated: true,
		})
		expect(first.seen).toEqual(['publisher', 'publisher'])

		expect(
			await recordPackageAppPublisherUnknown({
				db: env.APP_DB,
				scope: {
					orgId: ownerIdFromStored(t.appOwnerId),
					packageId: t.packageId,
				},
			}),
		).toBe(true)
		const revoked = await first.open()
		expect(first.seen).toEqual(['publisher', 'publisher'])
		// The app catches credential errors and answers HTTP 200.
		const refused = JSON.parse(revoked.text)
		expect(refused.error).toEqual(expect.any(String))
		expect(refused.upstream).toBeUndefined()
		expect(refused.visitorOpened).toBeUndefined()
		expectNoSecretIn(revoked.text)
		const unchanged = await control.open()
		expectNoSecretIn(unchanged.text)
		expect(JSON.parse(unchanged.text).upstream).toEqual({
			authenticated: true,
		})
		expect(control.seen).toEqual(['publisher', 'publisher'])
		await expectNoNewMembership(first)
		await expectNoNewMembership(control)
	},
)
