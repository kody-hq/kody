/**
 * The bridge checks a visit once, then builds the caller context from that
 * check. These tests hold every D1 call and runtime call open, so they count
 * what a caller waits for one after another, and they show that a visit that
 * is over still opens nothing.
 */
import { DatabaseSync } from 'node:sqlite'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type * as CloudflareWorkers from 'cloudflare:workers'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { upsertPackageAppOauthGrant } from '#app/package-app-oauth-grants.ts'
import type * as Entitlements from '#worker/entitlements/service.ts'
import type * as FetchGateway from '#mcp/fetch-gateway.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { credentialClientToolNames } from '#worker/mcp/execute-modules/credential-client-source.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { PackageAppRuntimeBridge } from './package-app-bridge.ts'
import { registerPackageAppSelfFetchHandler } from './package-app-self-fetch.ts'
import {
	endPackageAppVisit,
	mintPackageAppAnonymousVisitTicket,
	mintPackageAppVisitTicket,
	packageAppVisitTicketTtlMs,
} from './package-app-visit-ticket.ts'

const seen = vi.hoisted(() => ({
	gatewayRequests: [] as Array<unknown>,
	credentialRequests: [] as Array<unknown>,
}))

vi.mock('cloudflare:workers', async (importOriginal) => {
	const actual = await importOriginal<typeof CloudflareWorkers>()
	return {
		...actual,
		exports: { ...actual.exports, KodyFetchGateway: () => ({}) },
	}
})

vi.mock('#mcp/fetch-gateway.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof FetchGateway>()
	return {
		...actual,
		runKodyGatewayFetch: (
			input: Parameters<typeof actual.runKodyGatewayFetch>[0],
		) => {
			seen.gatewayRequests.push(input.props.request)
			return actual.runKodyGatewayFetch(input)
		},
	}
})

vi.mock('#worker/entitlements/service.ts', async (importOriginal) => ({
	...(await importOriginal<typeof Entitlements>()),
	consumeDailyEntitlement: async () => {},
}))

vi.mock('#worker/mcp/credential-client-tools.ts', () => ({
	createCredentialClientKodyTools: (input: {
		callerContext: { request: unknown }
	}) => {
		seen.credentialRequests.push(input.callerContext.request)
		return { credentialClientSign: async () => 'signed' }
	},
}))

const orgId = ownerIdFromStored('org-quill')
const memberId = personIdFromStored('person-bea')
const bindingToken = 'binding-token-for-test'
const site = { origin: 'https://site.example', appBasePath: '' }
const assetUrl = `${site.origin}/_assets/app.css`
const apiUrl = 'https://api.example.com/items'
const audience = {
	host: 'https://kody.example',
	packageId: 'pkg-app',
	kodyId: 'app',
	sourceId: 'source-app',
	publishedCommit: 'commit-1',
}
const owner = {
	userId: orgId,
	orgSlug: 'quill',
	email: 'owner@example.com',
	displayName: 'Quill',
}
const invalidVisit = {
	name: 'PackageAppVisitTicketError',
	message: 'Package app visit ticket is not valid.',
}
const memberRequired = 'Prod preview authority requires an organization member.'

const tableLabels = [
	['package_app_visits', 'visit'],
	['package_app_oauth_grants', 'grant'],
	['org_memberships', 'membership'],
	['FROM users', 'person'],
	['usage_rollups', 'usage'],
] as const

function labelFor(sql: string) {
	return tableLabels.find(([table]) => sql.includes(table))?.[1] ?? 'other'
}

/** Runs calls straight through until `open` is false, then holds each one. */
function createGate() {
	let open = true
	const held: Array<{ label: string; release: () => void }> = []
	const calls: Array<string> = []
	const pass = async (label: string) => {
		calls.push(label)
		if (open) return
		await new Promise<void>((release) => held.push({ label, release }))
	}
	/**
	 * Release held calls one group at a time. Each group is one wait: nothing
	 * in it could start before the group ahead of it finished.
	 */
	const waitsOf = async (run: () => Promise<unknown>) => {
		open = false
		calls.length = 0
		let done = false
		const result = run().finally(() => {
			done = true
		})
		void result.catch(() => {})
		const waits: Array<Array<string>> = []
		while (!done) {
			await vi.waitFor(() => expect(done || held.length > 0).toBe(true))
			// Give a call that overlaps this group time to arrive.
			await new Promise((resolve) => setTimeout(resolve, 5))
			const group = held.splice(0)
			if (group.length > 0) waits.push(group.map(({ label }) => label).sort())
			for (const { release } of group) release()
		}
		open = true
		return { waits, calls: [...calls], result }
	}
	return { pass, waitsOf }
}

function gatedD1(real: D1Database, pass: (label: string) => Promise<void>) {
	const sqlOf = new WeakMap<object, { sql: string; real: object }>()
	const wrap = (statement: D1PreparedStatement, sql: string) => {
		const run =
			(method: 'first' | 'all' | 'run') =>
			async (...args: Array<never>) => {
				await pass(labelFor(sql))
				return await (statement[method] as (...a: Array<never>) => unknown)(
					...args,
				)
			}
		const wrapped = {
			bind: (...values: Array<unknown>) => wrap(statement.bind(...values), sql),
			first: run('first'),
			all: run('all'),
			run: run('run'),
		} as unknown as D1PreparedStatement
		sqlOf.set(wrapped, { sql, real: statement })
		return wrapped
	}
	return {
		prepare: (sql: string) => wrap(real.prepare(sql), sql),
		batch: async (statements: Array<D1PreparedStatement>) => {
			await pass(labelFor(sqlOf.get(statements[0]!)!.sql))
			return await real.batch(
				statements.map(
					(statement) => sqlOf.get(statement)!.real as D1PreparedStatement,
				),
			)
		},
	} as unknown as D1Database
}

function setup(options: { prodPreview?: boolean } = {}) {
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const now = new Date().toISOString()
	sqlite
		.prepare(
			`INSERT INTO users (username, email, password_hash, email_verified_at, stable_user_id, personal_org_id, display_name)
			 VALUES ('bea', 'bea@example.com', 'x', ?, ?, ?, 'Bea Visitor')`,
		)
		.run(now, memberId, memberId)
	const gate = createGate()
	const db = gatedD1(createD1FromSqlite(sqlite), gate.pass)
	const capability = vi.fn(async (input: unknown) => {
		void input
		await gate.pass('capability')
		return {
			ok: true,
			value: { found: true, value: { org: { slug: 'quill' } } },
		}
	})
	const env = {
		APP_DB: db,
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		RUNTIME_WORKER: { invokePackageAppCapability: capability },
	} as unknown as Env
	const upstream = vi.fn(async () => new Response('from network'))
	vi.stubGlobal('fetch', upstream)
	const selfFetch = vi.fn(async () => new Response('from this app'))
	registerPackageAppSelfFetchHandler(selfFetch)

	const bridge = new PackageAppRuntimeBridge(
		{
			props: {
				baseUrl: audience.host,
				userId: orgId,
				orgSlug: 'quill',
				visitor: null,
				email: owner.email,
				displayName: owner.displayName,
				packageId: 'pkg-app',
				kodyId: 'app',
				sourceId: 'source-app',
				publishedCommit: 'commit-1',
				packageStorageGrantIds: ['pkg-app'],
				packageSecretRefKey: '',
				packageBindingToken: bindingToken,
				gatewayProps: {
					baseUrl: audience.host,
					userId: orgId,
					email: null,
					request: null,
					storageContext: null,
					visitAudience: audience,
					packageAppSelfFetch: site,
				},
				visitAudience: audience,
				...(options.prodPreview && { preview: { target: 'prod' } }),
			},
			waitUntil() {},
		} as never,
		env,
	)
	const actions = {
		fetch: (ticket: string) =>
			bridge.packageBoundFetch(
				bindingToken,
				'pkg-app',
				new Request(apiUrl),
				ticket,
			),
		'self-fetch': (ticket: string) =>
			bridge.packageBoundFetch(
				bindingToken,
				'pkg-app',
				new Request(assetUrl),
				ticket,
			),
		identity: (ticket: string) =>
			bridge.callCapability({
				name: 'metaGetCurrentUser',
				visitTicket: ticket,
			}) as Promise<Record<string, unknown>>,
		credentials: (ticket: string) =>
			bridge.credentialClientCall({
				name: credentialClientToolNames.sign,
				args: { handle: 'h' },
				visitTicket: ticket,
			}),
	}
	const mint = (
		overrides: Partial<Parameters<typeof mintPackageAppVisitTicket>[0]> = {},
	) =>
		mintPackageAppVisitTicket({
			env,
			visitor: { userId: memberId, username: 'bea', role: 'member' },
			owner,
			audience,
			credentialClientBinding: 'run:bea',
			...overrides,
		})
	const expectNothingRan = () => {
		expect(upstream).not.toHaveBeenCalled()
		expect(selfFetch).not.toHaveBeenCalled()
		expect(capability).not.toHaveBeenCalled()
		expect(seen.gatewayRequests).toEqual([])
		expect(seen.credentialRequests).toEqual([])
	}
	return {
		sqlite,
		db,
		env,
		gate,
		capability,
		upstream,
		selfFetch,
		actions,
		mint,
		expectNothingRan,
	}
}

const actionNames = ['fetch', 'self-fetch', 'identity', 'credentials'] as const

beforeEach(() => {
	resetIsolateState()
	seen.gatewayRequests.length = 0
	seen.credentialRequests.length = 0
	vi.stubGlobal('__KODY_APP_FRONT__', true)
})

afterEach(() => {
	vi.unstubAllGlobals()
	registerPackageAppSelfFetchHandler(null)
})

test.each([
	// The second check is the gateway's own. Usage is recorded after the fetch.
	['fetch', [['visit'], ['visit'], ['usage']]],
	['self-fetch', [['visit']]],
	['identity', [['visit'], ['capability', 'person'], ['grant']]],
	['credentials', [['visit']]],
] as const)('%s waits for one visit check', async (name, expected) => {
	const t = setup()
	const { ticket } = await t.mint()
	const { waits, calls, result } = await t.gate.waitsOf(() =>
		t.actions[name](ticket),
	)
	await result
	expect(waits).toEqual(expected)
	expect(calls).toHaveLength(expected.flat().length)
})

test.each(
	actionNames.flatMap((name) =>
		(['ended', 'expired', 'foreign'] as const).map(
			(state) => [name, state] as const,
		),
	),
)('%s refuses a visit (%s) before anything runs', async (name, state) => {
	const t = setup()
	const { ticket, nonce } = await t.mint(
		state === 'expired'
			? { now: Date.now() - 100 * packageAppVisitTicketTtlMs }
			: state === 'foreign'
				? { audience: { ...audience, packageId: 'pkg-other' } }
				: {},
	)
	if (state === 'ended') await endPackageAppVisit(t.db, nonce)
	await expect(t.actions[name](ticket)).rejects.toMatchObject(invalidVisit)
	t.expectNothingRan()
})

test('a visit that ends after the bridge check is still refused by the gateway', async () => {
	const t = setup()
	const { ticket, nonce } = await t.mint()
	const db = t.db
	const prepare = db.prepare.bind(db)
	let checks = 0
	// End the visit as the gateway starts its own check.
	db.prepare = (sql: string) => {
		if (sql.includes('SELECT 1 FROM package_app_visits') && ++checks === 2)
			t.sqlite
				.prepare('DELETE FROM package_app_visits WHERE nonce = ?')
				.run(nonce)
		return prepare(sql)
	}
	const response = await t.actions.fetch(ticket)
	expect(checks).toBe(2)
	expect(await response.json()).toMatchObject({ message: invalidVisit.message })
	expect(t.upstream).not.toHaveBeenCalled()
})

test('an acting visitor is named and an executor-only visitor is not', async () => {
	const t = setup()
	await provisionPersonalOrg(t.db, {
		stableUserId: memberId,
		username: 'bea',
		createdAt: new Date().toISOString(),
	})
	const acting = (await t.mint()).ticket
	const executorOnly = (
		await t.mint({
			visitor: { userId: memberId, username: 'bea', role: null },
			credentialClientBinding: 'run:outsider',
			executorOnly: true,
		})
	).ticket

	for (const ticket of [acting, executorOnly]) {
		await t.actions.fetch(ticket)
		await t.actions.credentials(ticket)
	}
	const named = {
		org: { id: orgId, slug: 'quill' },
		actor: { userId: memberId, username: 'bea' },
		membership: { role: 'member' },
	}
	expect(seen.gatewayRequests).toEqual([expect.objectContaining(named), null])
	expect(seen.credentialRequests).toEqual([
		expect.objectContaining(named),
		null,
	])

	await expect(t.actions.identity(acting)).resolves.toMatchObject({
		user_id: memberId,
		role: 'member',
	})
	expect(t.capability).toHaveBeenCalledTimes(1)
	expect(
		(
			t.capability.mock.calls[0]![0] as {
				callerContext: { request: RequestContext }
			}
		).callerContext.request,
	).toMatchObject(named)
	const answer = await t.actions.identity(executorOnly)
	expect(answer).toMatchObject({ user_id: memberId, email: '' })
	expect(answer).not.toHaveProperty('role')
	expect(t.capability).toHaveBeenCalledTimes(1)
})

test('a lazy ticket is stored once, by the credential client only', async () => {
	const t = setup()
	const { ticket, nonce, exp } = await mintPackageAppAnonymousVisitTicket({
		env: t.env,
		audience,
		credentialClientBinding: 'run:anonymous',
		deferPersistence: true,
	})
	const rows = () =>
		t.sqlite
			.prepare('SELECT live_until FROM package_app_visits WHERE nonce = ?')
			.all(nonce)
	await t.actions.fetch(ticket)
	expect(rows()).toEqual([])

	const first = await t.gate.waitsOf(() => t.actions.credentials(ticket))
	await first.result
	expect(first.waits).toEqual([['visit']])
	expect(rows()).toEqual([{ live_until: exp }])
	await t.actions.credentials(ticket)
	expect(rows()).toEqual([{ live_until: exp }])
	expect(seen.gatewayRequests).toEqual([null])
	expect(seen.credentialRequests).toEqual([null])

	await endPackageAppVisit(t.db, nonce, { lazy: true, exp })
	await expect(t.actions.credentials(ticket)).rejects.toMatchObject(
		invalidVisit,
	)
})

test.each(actionNames)(
	'a prod preview %s needs a live member',
	async (name) => {
		const t = setup({ prodPreview: true })
		const { ticket } = await t.mint()
		await expect(t.actions[name](ticket)).rejects.toThrow(memberRequired)
		t.expectNothingRan()

		t.sqlite
			.prepare(
				`INSERT INTO org_memberships (org_id, user_id, role, created_at)
				 VALUES (?, ?, 'member', ?)`,
			)
			.run(orgId, memberId, new Date().toISOString())
		await expect(t.actions[name](ticket)).resolves.toBeDefined()
	},
)

test('an email consent revoked while the capability runs is not used', async () => {
	const t = setup()
	await upsertPackageAppOauthGrant({
		db: t.db,
		personId: memberId,
		orgUsername: 'quill',
		kodyId: 'app',
		scopes: ['profile', 'email'],
	})
	const { ticket } = await t.mint()
	await expect(t.actions.identity(ticket)).resolves.toMatchObject({
		email: 'bea@example.com',
	})
	t.capability.mockImplementationOnce(async () => {
		// Long enough for every read that does not wait for this call.
		await new Promise((resolve) => setTimeout(resolve, 20))
		t.sqlite
			.prepare(`UPDATE package_app_oauth_grants SET revoked_at = 'now'`)
			.run()
		return {
			ok: true,
			value: { found: true, value: { org: { slug: 'quill' } } },
		}
	})
	await expect(t.actions.identity(ticket)).resolves.toMatchObject({
		email: '',
	})
})

test('a refused identity capability is the error the caller sees', async () => {
	const t = setup()
	const { ticket } = await t.mint()
	t.sqlite.exec('ALTER TABLE users RENAME TO users_unreadable')
	await expect(t.actions.identity(ticket)).rejects.toThrow(/no such table/)
	t.capability.mockImplementationOnce(async () => {
		await new Promise((resolve) => setTimeout(resolve, 20))
		throw new Error('Identity was refused.')
	})
	await expect(t.actions.identity(ticket)).rejects.toThrow(
		'Identity was refused.',
	)
})
