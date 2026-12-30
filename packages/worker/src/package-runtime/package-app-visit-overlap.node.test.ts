import './package-app-worker/test-globals.ts'
import { DatabaseSync } from 'node:sqlite'
import type * as CloudflareWorkers from 'cloudflare:workers'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import * as packageAppPublicUrl from '#worker/package-app-public-url.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { silenceExpectedConsoleWarns } from '#worker/test-support/console-spies.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import {
	createPackageAppTestEnv,
	makeArtifact,
	makeBuildInput,
	type BuildInput,
} from './package-app-build.test.support.ts'
import { verifyPackageAppVisitTicket } from './package-app-visit-ticket.ts'
import { buildPackageAppWorker } from './package-app.ts'
import type * as PublishedBundleArtifacts from './published-bundle-artifacts.ts'

const loadTemplate = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', async (importOriginal) => {
	const actual = await importOriginal<typeof CloudflareWorkers>()
	return {
		...actual,
		exports: { ...actual.exports, PackageAppRuntimeBridge: vi.fn() },
	}
})

vi.mock('./published-bundle-artifacts.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PublishedBundleArtifacts>()),
	loadPublishedBundleArtifactByIdentity: loadTemplate,
}))

const grantScopes = ['profile', 'email']
let testNumber = 0

beforeEach(() => {
	loadTemplate.mockReset().mockResolvedValue(makeArtifact())
	// Never take the 1% path that sweeps expired rows with the insert.
	vi.spyOn(Math, 'random').mockReturnValue(0.5)
})

afterEach(() => {
	vi.restoreAllMocks()
})

/** An app visited by a person with a live grant, with both D1 calls held. */
function setup(overrides: Partial<BuildInput> = {}) {
	const key = `visit-overlap-${++testNumber}`
	const sqlite = new DatabaseSync(':memory:')
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	const insertGrant = (id: string, kodyId: string, scopes: Array<string>) =>
		sqlite
			.prepare(
				`INSERT INTO package_app_oauth_grants
				 (id, person_id, org_username, kody_id, scopes, created_at)
				 VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				`user-${key}`,
				key,
				kodyId,
				scopes.join(' '),
				'2026-01-01T00:00:00.000Z',
			)
	insertGrant('grant-this-app', `example-${key}`, grantScopes)
	insertGrant('grant-other-app', 'another-app', ['profile', 'need:other'])

	const hold = () => ({
		started: 0,
		release: Promise.withResolvers<void>(),
	})
	const grantRead = hold()
	const visitInsert = hold()
	const db = createD1FromSqlite(sqlite)
	const heldCall = (sql: string) =>
		/^\s*SELECT[\s\S]*FROM package_app_oauth_grants/.test(sql)
			? grantRead
			: /^\s*INSERT INTO package_app_visits/.test(sql)
				? visitInsert
				: null
	const { env, loader } = createPackageAppTestEnv()
	Object.assign(env, {
		SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
		APP_DB: {
			batch: db.batch.bind(db),
			prepare: (sql: string) => {
				const statement = db.prepare(sql)
				const held = heldCall(sql)
				if (!held) return statement
				const wait = async () => {
					held.started++
					await held.release.promise
				}
				return {
					bind: (...values: Array<unknown>) => {
						const bound = statement.bind(...values)
						return {
							first: () => wait().then(() => bound.first()),
							run: (): Promise<D1Result> => wait().then(() => bound.run()),
						}
					},
				}
			},
		},
	})
	const background: Array<Promise<unknown>> = []
	const input = makeBuildInput(env, key, {
		waitUntil: (promise) => {
			background.push(promise)
		},
		...overrides,
	})
	const visits = () =>
		sqlite
			.prepare('SELECT nonce, response_done FROM package_app_visits')
			.all() as Array<{ nonce: string; response_done: number }>
	const settle = async () => {
		for (const task of background) await task
	}
	const releaseAll = () => {
		grantRead.release.resolve()
		visitInsert.release.resolve()
	}
	return {
		env,
		loader,
		input,
		grantRead,
		visitInsert,
		visits,
		settle,
		releaseAll,
	}
}

async function readTicket(
	env: Env,
	{ visit }: Awaited<ReturnType<typeof buildPackageAppWorker>>,
) {
	return await verifyPackageAppVisitTicket({
		env,
		ticket: visit.ticket!,
		audience: visit.claims!.audience,
	})
}

test.each(['grant', 'insert'] as const)(
	'a signed-in request stores its visit, reads its grant and loads its template together (%s answers first)',
	async (first) => {
		const s = setup()
		const built = buildPackageAppWorker(s.input)
		try {
			await vi.waitFor(() => {
				expect(s.grantRead.started).toBe(1)
				expect(s.visitInsert.started).toBe(1)
				expect(loadTemplate).toHaveBeenCalledTimes(1)
			})
			const [early, late] =
				first === 'grant'
					? [s.grantRead, s.visitInsert]
					: [s.visitInsert, s.grantRead]
			early.release.resolve()
			// Neither answer alone lets the app start.
			await new Promise((resolve) => setTimeout(resolve, 20))
			expect(s.loader.get).not.toHaveBeenCalled()
			late.release.resolve()
			const worker = await built
			expect(await readTicket(s.env, worker)).toMatchObject({
				nonce: worker.visit.nonce,
				grantId: 'grant-this-app',
				scopes: grantScopes,
				visitor: { userId: s.input.runtime.callerContext.user?.userId },
			})
			expect(worker.visit.claims).toMatchObject({
				grantId: 'grant-this-app',
				scopes: grantScopes,
			})
		} finally {
			s.releaseAll()
			await built
			await s.settle()
		}
		expect(s.visits()).toEqual([
			{ nonce: (await built).visit.nonce, response_done: 0 },
		])
		expect(s.grantRead.started).toBe(1)
		expect(s.visitInsert.started).toBe(1)
	},
)

test('a failed grant read still serves a live visit with only the profile scope', async () => {
	silenceExpectedConsoleWarns(['package-app-visitor-grant-lookup-failed'])
	const s = setup()
	const built = buildPackageAppWorker(s.input)
	await vi.waitFor(() => expect(s.grantRead.started).toBe(1))
	s.grantRead.release.reject(new Error('grant read failed'))
	s.visitInsert.release.resolve()
	const worker = await built
	expect(await readTicket(s.env, worker)).toMatchObject({
		grantId: null,
		scopes: ['profile'],
	})
	expect(s.visits()).toHaveLength(1)
})

test.each(['grant', 'insert'] as const)(
	'a failed template ends the visit even when the %s answers last',
	async (last) => {
		const s = setup()
		const template = Promise.withResolvers<never>()
		loadTemplate.mockReturnValue(template.promise)
		const built = buildPackageAppWorker(s.input)
		const failed = built.catch((error: unknown) => error)
		await vi.waitFor(() => expect(s.visitInsert.started).toBe(1))
		;(last === 'grant' ? s.visitInsert : s.grantRead).release.resolve()
		template.reject(new Error('template failed'))
		expect(String(await failed)).toMatch('template failed')
		s.releaseAll()
		await s.settle()
		expect(s.visitInsert.started).toBe(1)
		expect(s.visits()).toEqual([])
	},
)

test.each(['signing', 'insert'] as const)(
	'a visit whose ticket fails before the row is stored leaves no row (%s answers last)',
	async (last) => {
		const s = setup()
		// The template never answers, so only the ticket can fail the request.
		loadTemplate.mockReturnValue(new Promise(() => {}))
		vi.spyOn(crypto.subtle, 'sign').mockRejectedValue(
			new Error('signing failed'),
		)
		const built = buildPackageAppWorker(s.input)
		const failed = built.catch((error: unknown) => error)
		await vi.waitFor(() => expect(s.visitInsert.started).toBe(1))
		if (last === 'signing') {
			s.visitInsert.release.resolve()
			await vi.waitFor(() => expect(s.visits()).toHaveLength(1))
			s.grantRead.release.resolve()
			expect(String(await failed)).toMatch('signing failed')
		} else {
			s.grantRead.release.resolve()
			expect(String(await failed)).toMatch('signing failed')
			expect(s.visits()).toEqual([])
			s.visitInsert.release.resolve()
		}
		await s.settle()
		expect(s.visitInsert.started).toBe(1)
		expect(s.visits()).toEqual([])
	},
)

test('a failed insert refuses the request, even when it fails before the grant is known', async () => {
	const s = setup()
	const built = buildPackageAppWorker(s.input)
	const failed = built.catch((error: unknown) => error)
	await vi.waitFor(() => expect(s.visitInsert.started).toBe(1))
	s.visitInsert.release.reject(new Error('insert failed'))
	// Long enough for Node to report the rejection if nothing handled it.
	await new Promise((resolve) => setTimeout(resolve, 20))
	s.grantRead.release.resolve()
	expect(String(await failed)).toMatch('insert failed')
	await s.settle()
	expect(s.loader.get).not.toHaveBeenCalled()
	expect(s.visits()).toEqual([])
})

test('a request refused before its public address is known stores no visit', async () => {
	const s = setup()
	s.releaseAll()
	vi.spyOn(
		packageAppPublicUrl,
		'resolveCanonicalPackageAppLocation',
	).mockRejectedValueOnce(new Error('no address'))
	await expect(buildPackageAppWorker(s.input)).rejects.toThrow('no address')
	expect(s.visitInsert.started).toBe(0)
})

const signedOut = { user: null, request: null }

test.each([
	['no ticket', {}, 0, null],
	[
		'a lazy anonymous ticket',
		{ needsAnonymousCredentialVisit: true, deferAnonymousTicket: true },
		0,
		/^kva1\.l\./,
	],
	[
		'an eager anonymous ticket',
		{ needsAnonymousCredentialVisit: true },
		1,
		/^kva1\.(?!l\.)/,
	],
	[
		'an executor-only ticket',
		{
			executorVisit: {
				visitor: {
					userId: personIdFromStored('outsider'),
					username: 'outsider',
					role: null,
				},
				grantId: 'grant-executor',
				scopes: ['need:key'],
			},
		},
		1,
		/^kvt1\./,
	],
])(
	'a request with no acting visitor keeps %s and its insert count',
	async (_name, runtime, inserts, ticket) => {
		const s = setup({
			runtime: { callerContext: signedOut, ...runtime } as never,
		})
		s.releaseAll()
		const worker = await buildPackageAppWorker(s.input)
		expect(s.grantRead.started).toBe(0)
		expect(s.visitInsert.started).toBe(inserts)
		if (ticket) expect(worker.visit.ticket).toMatch(ticket)
		else expect(worker.visit.ticket).toBeNull()
		if ('executorVisit' in runtime)
			expect(await readTicket(s.env, worker)).toMatchObject({
				executorOnly: true,
				grantId: 'grant-executor',
				scopes: ['need:key'],
			})
	},
)

test('a deferred realtime visit waits for its grant and stores nothing until it is asked for', async () => {
	const s = setup({ deferVisit: true, surface: 'app_realtime' })
	const built = buildPackageAppWorker(s.input)
	await vi.waitFor(() => expect(s.grantRead.started).toBe(1))
	await new Promise((resolve) => setTimeout(resolve, 20))
	expect(loadTemplate).not.toHaveBeenCalled()
	s.releaseAll()
	const worker = await built
	expect(s.visitInsert.started).toBe(0)
	const visit = await worker.deferredVisit!()
	expect(visit.claims).toMatchObject({
		grantId: 'grant-this-app',
		scopes: grantScopes,
	})
	expect(s.visits()).toEqual([{ nonce: visit.nonce, response_done: 0 }])
})
