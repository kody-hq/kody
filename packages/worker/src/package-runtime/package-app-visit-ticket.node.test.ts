import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { DatabaseSync } from 'node:sqlite'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import {
	createPackageAppRequestVisit,
	endPackageAppVisit,
	endPackageAppVisits,
	endPackageAppVisitWithResponse,
	settlePackageAppVisitWork,
	mintPackageAppAnonymousVisitTicket,
	mintPackageAppVisitTicket,
	packageAppAnonymousVisitTicketPrefix,
	packageAppVisitTicketPrefix,
	packageAppVisitTicketTtlMs,
	PackageAppVisitTicketError,
	requestContextFromVisitClaims,
	readPackageAppCpuAttribution,
	verifyPackageAppVisitTicket,
	verifyPackageAppVisitTicketFromRequest,
	withPackageAppVisitTicket,
	type PackageAppVisitAudience,
} from './package-app-visit-ticket.ts'
import { packageAppVisitorHeaderName } from './package-app-visitor-header.ts'

const sqlite = new DatabaseSync(':memory:')
applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
const secretEnv = {
	APP_DB: createD1FromSqlite(sqlite),
	SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
}

const audience: PackageAppVisitAudience = {
	host: 'https://apps.example',
	packageId: 'pkg-1',
	kodyId: 'demo',
	sourceId: 'src-1',
	publishedCommit: 'commit-1',
}

const visitorA: RuntimePackageAppVisitor = {
	userId: personIdFromStored('person-a'),
	username: 'alpha',
	role: 'owner',
}
const visitorB: RuntimePackageAppVisitor = {
	userId: personIdFromStored('person-b'),
	username: 'beta',
	role: 'member',
}
const owner = {
	userId: ownerIdFromStored('org-1'),
	orgSlug: 'acme',
	email: 'owner@example.com',
	displayName: 'Acme',
}

async function lazyVisitFixture() {
	const db = createCountingD1(secretEnv.APP_DB)
	const env = { ...secretEnv, APP_DB: db.db }
	const now = Date.now()
	const visit = await createPackageAppRequestVisit({
		env,
		visitor: null,
		owner,
		audience,
		request: null,
		requireAnonymousTicket: true,
		deferAnonymousTicket: true,
		now,
	})
	expect(visit.ticket).toMatch(/^kva1\.l\./)
	expect(visit).toMatchObject({ lazy: true, exp: now + 300_000 })
	const row = () =>
		sqlite
			.prepare(
				'SELECT live_until, work_pending, response_done FROM package_app_visits WHERE nonce = ?',
			)
			.get(visit.nonce)
	const verify = (
		options?: Partial<Parameters<typeof verifyPackageAppVisitTicket>[0]>,
	) =>
		verifyPackageAppVisitTicket({
			env,
			ticket: visit.ticket!,
			audience,
			now,
			...options,
		})
	const end = () => endPackageAppVisit(env.APP_DB, visit.nonce, visit)
	return { db, env, now, visit, row, verify, end }
}

test('lazy visits check liveness without a write until a credential opens', async () => {
	const { db, verify, row, end, now, visit } = await lazyVisitFixture()
	expect(db.roundTrips).toBe(0)
	expect(row()).toBeUndefined()
	await expect(verify()).resolves.toMatchObject({
		visitor: null,
		lazy: true,
		credentialClientBinding: visit.credentialClientBinding,
	})
	expect(db.statements).toEqual([expect.stringMatching(/^SELECT /)])
	expect(row()).toBeUndefined()
	await expect(verify({ activate: true })).resolves.toMatchObject({
		nonce: visit.nonce,
	})
	await expect(verify({ activate: true })).resolves.toMatchObject({
		nonce: visit.nonce,
	})
	expect(row()).toEqual({
		live_until: now + 300_000,
		work_pending: 0,
		response_done: 0,
	})
	await end()
	expect(row()).toEqual({
		live_until: now + 300_000,
		work_pending: 0,
		response_done: 1,
	})
	await expect(verify({ activate: true })).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
})

test('ending an unused visit refuses reads, activation and new waitUntil work', async () => {
	const { db, verify, row, end, now, visit } = await lazyVisitFixture()
	const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
	try {
		await end()
	} finally {
		random.mockRestore()
	}
	expect(db.statements).toEqual([
		expect.stringMatching(/^INSERT INTO package_app_visits /),
	])
	expect(row()).toEqual({
		live_until: now + 300_000,
		response_done: 1,
		work_pending: 0,
	})
	for (const options of [{}, { activate: true }, { startWork: true }]) {
		await expect(verify(options)).rejects.toBeInstanceOf(
			PackageAppVisitTicketError,
		)
	}
	// Stripping the new format marker must not turn a tombstone into a live
	// eager ticket, including for an older verifier during deploy.
	await expect(
		verify({ ticket: visit.ticket!.replace('kva1.l.', 'kva1.') }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('lazy waitUntil retains liveness through response end but settlement blocks replay', async () => {
	const { env, now, visit, row, verify, end } = await lazyVisitFixture()
	await expect(verify({ startWork: true })).resolves.toMatchObject({
		nonce: visit.nonce,
	})
	await end()
	expect(row()).toMatchObject({ work_pending: 1, response_done: 1 })
	await expect(verify({ now: now + 60_001 })).resolves.toMatchObject({
		nonce: visit.nonce,
	})
	await expect(verify({ startWork: true })).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
	await settlePackageAppVisitWork({ env, ticket: visit.ticket!, audience })
	expect(row()).toMatchObject({ work_pending: 0, response_done: 1 })
	await expect(verify({ activate: true })).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
})

test('lazy settlement checks a missing nonce and a finished visit without reviving either', async () => {
	const { db, env, now, visit, row, verify, end } = await lazyVisitFixture()
	const settle = (at: number) =>
		settlePackageAppVisitWork({ env, ticket: visit.ticket!, audience, now: at })
	await settle(now)
	expect(db.roundTrips).toBe(1)
	expect(row()).toBeUndefined()
	await verify({ startWork: true })
	await end()
	await expect(settle(now + 300_000)).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
	expect(row()).toMatchObject({ work_pending: 1, response_done: 1 })
	db.reset()
	await settle(now)
	expect(db.roundTrips).toBe(1)
	expect(row()).toMatchObject({ work_pending: 0, response_done: 1 })
	await expect(settle(now)).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(verify()).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('first lazy use can be late in a stream, but cannot extend or restart the original visit lifetime', async () => {
	const { now, row, visit, verify } = await lazyVisitFixture()
	await expect(
		verify({ activate: true, now: now + 300_000 }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verify({ startWork: true, now: now + 300_000 }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	expect(row()).toBeUndefined()
	await expect(
		verify({ activate: true, now: now + 299_999 }),
	).resolves.toMatchObject({ nonce: visit.nonce })
	expect(row()).toMatchObject({ live_until: now + 300_000 })
	await expect(
		verify({ activate: true, now: now + 300_000 }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

function mintFor(
	visitor: RuntimePackageAppVisitor,
	extra: Partial<Parameters<typeof mintPackageAppVisitTicket>[0]> = {},
) {
	return mintPackageAppVisitTicket({
		env: secretEnv,
		visitor,
		owner,
		audience,
		credentialClientBinding: `run:${visitor.userId}`,
		...extra,
	})
}

test('a visit ticket names only its visitor and refuses another visitor, app, commit, or host', async () => {
	resetIsolateState()
	const a = await mintFor(visitorA)
	const b = await mintFor(visitorB)
	const claimsA = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: a.ticket,
		audience,
	})
	const claimsB = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: b.ticket,
		audience,
	})
	expect(claimsA.visitor).toEqual(visitorA)
	expect(claimsA.credentialClientBinding).toBe('run:person-a')
	expect(claimsB.visitor).toEqual(visitorB)
	expect(claimsB.credentialClientBinding).toBe('run:person-b')
	expect(claimsA.visitor?.userId).not.toBe(claimsB.visitor?.userId)
	expect(claimsA.nonce).not.toBe(claimsB.nonce)

	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: a.ticket,
			audience: { ...audience, packageId: 'pkg-other' },
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: a.ticket,
			audience: { ...audience, publishedCommit: 'commit-other' },
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: a.ticket,
			audience: { ...audience, host: 'https://other.example' },
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('a package app visit ticket binds the live consent grant scopes', async () => {
	resetIsolateState()
	const minted = await mintFor(visitorA, {
		grantId: 'grant-live',
		scopes: ['profile', 'email', 'need:calendar'],
	})
	const claims = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: minted.ticket,
		audience,
	})
	expect(claims).toMatchObject({
		grantId: 'grant-live',
		scopes: ['profile', 'email', 'need:calendar'],
	})
})

test('a replayed, expired, or forged visit ticket is refused', async () => {
	resetIsolateState()
	const now = 1_700_000_000_000
	const minted = await mintFor(visitorA, { now })
	await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: minted.ticket,
		audience,
		now,
	})

	await endPackageAppVisit(secretEnv.APP_DB, minted.nonce)
	resetIsolateState()
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: minted.ticket,
			audience,
			now,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)

	resetIsolateState()
	const otherIsolate = await mintFor(visitorA, { now })
	resetIsolateState()
	await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: otherIsolate.ticket,
		audience,
		now,
	})
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: otherIsolate.ticket,
			audience,
			now: now + 5 * 60_000,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)

	resetIsolateState()
	const live = await mintFor(visitorA, { now })
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: live.ticket,
			audience,
			now: now + packageAppVisitTicketTtlMs + 1,
		}),
	).resolves.toMatchObject({ nonce: live.nonce })

	const [prefix, payload, signature] = [
		packageAppVisitTicketPrefix,
		...live.ticket.slice(packageAppVisitTicketPrefix.length).split('.'),
	]
	expect(payload && signature).toBeTruthy()
	const forgedSig = `${prefix}${payload}.${String(signature)}x`
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: forgedSig,
			audience,
			now,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: `${prefix}not-json.sig`,
			audience,
			now,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verifyPackageAppVisitTicket({
			env: {
				...secretEnv,
				SECRET_STORE_KEY: 'a-different-secret-store-key-32chars',
			},
			ticket: live.ticket,
			audience,
			now,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('the visit ticket header is platform-set and verify reads only that header', async () => {
	resetIsolateState()
	const minted = await mintFor(visitorA)
	const request = withPackageAppVisitTicket(
		new Request('https://apps.example/app', {
			headers: { [packageAppVisitorHeaderName]: '{"userId":"forged"}' },
		}),
		minted.ticket,
	)
	const claims = await verifyPackageAppVisitTicketFromRequest({
		env: secretEnv,
		request,
		audience,
	})
	expect(claims?.visitor).toEqual(visitorA)
	expect(
		await verifyPackageAppVisitTicketFromRequest({
			env: secretEnv,
			request: new Request('https://apps.example/app'),
			audience,
		}),
	).toBeNull()
})

test('createPackageAppRequestVisit mints a ticket only when the visitor is the actor', async () => {
	resetIsolateState()
	const request = {
		org: { id: owner.userId, slug: owner.orgSlug },
		actor: { userId: visitorA.userId, username: visitorA.username },
		attribution: { kind: 'user' as const, userId: visitorA.userId },
		credential: {
			kind: 'package-app' as const,
			id: null,
			orgId: owner.userId,
			scopes: null,
		},
		membership: { role: 'owner' as const },
	}
	const acting = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: visitorA,
		owner,
		audience,
		request,
	})
	expect(acting.ticket).toMatch(/^kvt1\./)
	expect(acting.visitor).toEqual(visitorA)
	expect(acting.credentialClientBinding).toMatch(/^run:/)
	const claims = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: acting.ticket!,
		audience,
	})
	expect(claims.visitor).toEqual(visitorA)
	expect(claims.credentialClientBinding).toBe(acting.credentialClientBinding)

	const anonymous = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: null,
		owner,
		audience,
		request: null,
		requireAnonymousTicket: true,
	})
	expect(anonymous.ticket).toMatch(/^kva1\./)
	expect(anonymous.nonce).toBeTruthy()
	expect(anonymous.visitor).toBeNull()
	expect(anonymous.request).toBeNull()
	expect(anonymous.claims).toBeNull()
	expect(anonymous.credentialClientBinding).toMatch(/^run:/)
	expect(anonymous.credentialClientBinding).not.toBe(
		acting.credentialClientBinding,
	)
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: anonymous.ticket!,
			audience,
		}),
	).resolves.toEqual({
		visitor: null,
		audience,
		nonce: anonymous.nonce,
		credentialClientBinding: anonymous.credentialClientBinding,
		exp: expect.any(Number),
	})
})

test('a visitorless request without opened credentials needs no visit or database', async () => {
	const prepare = vi.fn(() => {
		throw new Error('unexpected visit query')
	})
	const result = await createPackageAppRequestVisit({
		env: { ...secretEnv, APP_DB: { prepare } as unknown as D1Database },
		visitor: null,
		owner,
		audience,
		request: null,
	})
	expect(result).toEqual({
		ticket: null,
		nonce: null,
		visitor: null,
		request: null,
		credentialClientBinding: '',
		email: owner.email,
		displayName: owner.displayName,
		claims: null,
	})
	expect(prepare).not.toHaveBeenCalled()
})

test('an anonymous ticket names nobody, binds one request, and follows the ticket rules', async () => {
	resetIsolateState()
	const first = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: null,
		owner,
		audience,
		request: null,
		requireAnonymousTicket: true,
	})
	const second = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: null,
		owner,
		audience,
		request: null,
		requireAnonymousTicket: true,
	})
	expect(first.credentialClientBinding).not.toBe(second.credentialClientBinding)
	expect(first.nonce).not.toBe(second.nonce)
	const verify = (ticket: string, against = audience) =>
		verifyPackageAppVisitTicket({ env: secretEnv, ticket, audience: against })
	const firstClaims = await verify(first.ticket!)
	await expect(
		readPackageAppCpuAttribution({
			env: secretEnv,
			ticket: first.ticket!,
			ownerId: owner.userId,
			packageId: audience.packageId,
		}),
	).resolves.toStrictEqual({ billingOrgId: owner.userId })
	expect(firstClaims.visitor).toBeNull()
	expect(firstClaims).not.toHaveProperty('owner')
	expect(firstClaims.credentialClientBinding).toBe(
		first.credentialClientBinding,
	)
	expect(JSON.stringify(firstClaims)).not.toContain(owner.email)

	// Another app or commit, a forged signature, or a prefix swap is refused.
	await expect(
		verify(first.ticket!, { ...audience, packageId: 'pkg-other' }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verify(first.ticket!, { ...audience, publishedCommit: 'commit-other' }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verify(withFlippedSignatureChar(first.ticket!)),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		verify(
			first.ticket!.replace(
				packageAppAnonymousVisitTicketPrefix,
				packageAppVisitTicketPrefix,
			),
		),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	const acting = await mintFor(visitorA)
	await expect(
		verify(
			acting.ticket.replace(
				packageAppVisitTicketPrefix,
				packageAppAnonymousVisitTicketPrefix,
			),
		),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)

	// The request's end burns it; the other request is unaffected.
	await endPackageAppVisit(secretEnv.APP_DB, first.nonce)
	await expect(verify(first.ticket!)).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
	await expect(verify(second.ticket!)).resolves.toMatchObject({
		visitor: null,
		credentialClientBinding: second.credentialClientBinding,
	})
})

test('a visit ticket is never minted without a credential client binding', async () => {
	resetIsolateState()
	await expect(
		mintPackageAppAnonymousVisitTicket({
			env: secretEnv,
			audience,
			credentialClientBinding: ' ',
		}),
	).rejects.toThrow('credential client binding')
	await expect(
		mintFor(visitorA, { credentialClientBinding: '' }),
	).rejects.toThrow('credential client binding')
})

test('visit cleanup failure does not replace successful HTTP responses', async () => {
	const failedCleanup = () => Promise.reject(new Error('D1 unavailable'))
	const empty = new Response(null, { status: 204 })
	await expect(
		endPackageAppVisitWithResponse(empty, failedCleanup),
	).resolves.toBe(empty)
	const streamed = await endPackageAppVisitWithResponse(
		new Response('chunk'),
		failedCleanup,
	)
	await expect(streamed.text()).resolves.toBe('chunk')
})

test.each([
	{ workPending: 0, responseDone: 0, changes: [0, 1], remains: false },
	{ workPending: 1, responseDone: 0, changes: [1, 0], remains: true },
	{ workPending: 1, responseDone: 1, changes: [0, 0], remains: true },
])(
	'ending an eager visit with work=$workPending and response=$responseDone',
	async ({ workPending, responseDone, changes, remains }) => {
		const nonce = crypto.randomUUID()
		sqlite
			.prepare('INSERT INTO package_app_visits VALUES (?, ?, ?, ?)')
			.run(nonce, Date.now() + 60_000, workPending, responseDone)
		const db = createD1FromSqlite(sqlite)
		const batch = vi.spyOn(db, 'batch')
		await endPackageAppVisit(db, nonce)
		expect(batch).toHaveBeenCalledTimes(1)
		const results: Array<D1Result> = await batch.mock.results[0]!.value
		expect(results.map((result) => Number(result.meta.changes))).toEqual(
			changes,
		)
		expect(
			sqlite
				.prepare(
					'SELECT work_pending, response_done FROM package_app_visits WHERE nonce = ?',
				)
				.get(nonce),
		).toEqual(remains ? { work_pending: 1, response_done: 1 } : undefined)
	},
)

test('ending mixed eager visits deduplicates nonces and chunks statements within one D1 batch', async () => {
	const db = createD1FromSqlite(sqlite, { maxBindings: 50 })
	const counted = createCountingD1(db)
	const nonces = Array.from({ length: 51 }, () => crypto.randomUUID())
	const ids = nonces.map(() => '?').join(', ')
	const insert = sqlite.prepare(
		'INSERT INTO package_app_visits VALUES (?, ?, ?, 0)',
	)
	for (const [index, nonce] of nonces.entries()) {
		insert.run(nonce, Date.now() + 60_000, index % 2)
	}
	await endPackageAppVisits(counted.db, [...nonces, '', nonces[0]!])
	expect(counted.roundTrips).toBe(1)
	expect(counted.statements).toHaveLength(4)
	const rows = sqlite
		.prepare(
			`SELECT nonce, work_pending, response_done FROM package_app_visits WHERE nonce IN (${ids}) ORDER BY nonce`,
		)
		.all(...nonces)
	expect(rows).toEqual(
		nonces
			.filter((_, index) => index % 2 === 1)
			.sort()
			.map((nonce) => ({
				nonce,
				work_pending: 1,
				response_done: 1,
			})),
	)
})

test('ending no eager visits skips D1', async () => {
	const counted = createCountingD1(secretEnv.APP_DB)
	await endPackageAppVisits(counted.db, [])
	await endPackageAppVisits(counted.db, [''])
	expect(counted.roundTrips).toBe(0)
})

test('an eager visit batch failure is reported without rejecting cleanup', async () => {
	const db = createD1FromSqlite(sqlite)
	vi.spyOn(db, 'batch').mockRejectedValueOnce(new Error('D1 unavailable'))
	const report = vi.spyOn(console, 'info').mockImplementation(() => {})
	try {
		await expect(
			endPackageAppVisits(db, ['test-nonce']),
		).resolves.toBeUndefined()
		expect(report).toHaveBeenCalledWith(
			expect.stringContaining('package-app-visit-delete'),
		)
	} finally {
		report.mockRestore()
	}
})

test.each(['response', 'work'] as const)(
	'visit stays live when %s finishes first, then revokes on the second signal',
	async (first) => {
		const { nonce, ticket } = await mintFor(visitorA)
		const db = secretEnv.APP_DB
		await verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket,
			audience,
			startWork: true,
		})
		const responseDone = () =>
			endPackageAppVisitWithResponse(new Response(null, { status: 204 }), () =>
				endPackageAppVisit(db, nonce),
			)
		const workDone = () =>
			settlePackageAppVisitWork({ env: secretEnv, ticket, audience })
		const verify = () =>
			verifyPackageAppVisitTicket({ env: secretEnv, ticket, audience })
		await (first === 'response' ? responseDone() : workDone())
		await expect(verify()).resolves.toMatchObject({ nonce })
		await (first === 'response' ? workDone() : responseDone())
		await expect(verify()).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	},
)

test('settlement validates the audience before D1 and releases only a live visit in one trip', async () => {
	const now = Date.now()
	const { nonce, ticket } = await mintFor(visitorA, { now })
	const counted = createCountingD1(secretEnv.APP_DB)
	const env = { ...secretEnv, APP_DB: counted.db }
	const input = { env, ticket, audience, now }
	await verifyPackageAppVisitTicket({ ...input, startWork: true })
	await endPackageAppVisit(env.APP_DB, nonce)
	counted.reset()
	await expect(
		settlePackageAppVisitWork({
			...input,
			audience: { ...audience, publishedCommit: 'other' },
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(
		settlePackageAppVisitWork({ ...input, ticket: ticket + '.bad' }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	expect(counted.roundTrips).toBe(0)
	await expect(
		settlePackageAppVisitWork({ ...input, now: now + 300_000 }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(verifyPackageAppVisitTicket(input)).resolves.toMatchObject({
		nonce,
	})
	counted.reset()
	await settlePackageAppVisitWork(input)
	expect(counted.roundTrips).toBe(1)
	expect(counted.statements).toHaveLength(2)
	await expect(settlePackageAppVisitWork(input)).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
	await expect(verifyPackageAppVisitTicket(input)).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
})

test('pending visit work cannot extend the existing expiry cap', async () => {
	const now = Date.now()
	const { nonce, ticket } = await mintFor(visitorA, { now })
	await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket,
		audience,
		startWork: true,
	})
	await endPackageAppVisit(secretEnv.APP_DB, nonce)
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket,
			audience,
			now: now + 5 * packageAppVisitTicketTtlMs,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('starting work verifies audience before a single conditional update and refuses ended or expired visits', async () => {
	const now = Date.now()
	const { nonce, ticket } = await mintFor(visitorA, { now })
	const prepare = vi.fn(secretEnv.APP_DB.prepare.bind(secretEnv.APP_DB))
	const env = { ...secretEnv, APP_DB: { prepare } as unknown as D1Database }
	const start = (
		overrides?: Partial<Parameters<typeof verifyPackageAppVisitTicket>[0]>,
	) =>
		verifyPackageAppVisitTicket({
			env,
			ticket,
			audience,
			now,
			startWork: true,
			...overrides,
		})
	await expect(
		start({ audience: { ...audience, packageId: 'different' } }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	expect(prepare).not.toHaveBeenCalled()
	await expect(start()).resolves.toMatchObject({ nonce })
	expect(prepare.mock.calls).toEqual([
		[
			'UPDATE package_app_visits SET work_pending = 1 WHERE nonce = ? AND live_until > ? AND response_done = 0',
		],
	])
	await expect(
		start({ now: now + 5 * packageAppVisitTicketTtlMs }),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await endPackageAppVisit(secretEnv.APP_DB, nonce)
	await expect(start()).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await settlePackageAppVisitWork({ env: secretEnv, ticket, audience })
	await expect(start()).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('visit insertion only deletes expired rows when sampled', async () => {
	const now = Date.now()
	const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
	try {
		const expired = await mintFor(visitorA, {
			now: now - 5 * packageAppVisitTicketTtlMs,
		})
		const row = () =>
			sqlite
				.prepare('SELECT nonce FROM package_app_visits WHERE nonce = ?')
				.get(expired.nonce)
		await mintFor(visitorA, { now })
		expect(row()).toMatchObject({ nonce: expired.nonce })
		random.mockReturnValue(0)
		const live = await mintFor(visitorA, { now })
		expect(row()).toBeUndefined()
		await expect(
			verifyPackageAppVisitTicket({
				env: secretEnv,
				audience,
				ticket: live.ticket,
				now,
			}),
		).resolves.toMatchObject({ nonce: live.nonce })
	} finally {
		random.mockRestore()
	}
})

test('a failed visit deletion does not override a completed invocation', async () => {
	const db = {
		prepare() {
			throw new Error('D1 unavailable')
		},
	} as unknown as D1Database
	const invoke = async () => {
		try {
			return ['hook action']
		} finally {
			await endPackageAppVisit(db, 'test-nonce')
		}
	}
	await expect(invoke()).resolves.toEqual(['hook action'])
})

test('endPackageAppVisitWithResponse keeps the ticket live until the body ends', async () => {
	resetIsolateState()
	const minted = await mintFor(visitorA)
	const { readable, writable } = new TransformStream()
	const response = await endPackageAppVisitWithResponse(
		new Response(readable),
		() => endPackageAppVisit(secretEnv.APP_DB, minted.nonce),
	)
	await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: minted.ticket,
		audience,
	})
	const writer = writable.getWriter()
	await writer.write(new TextEncoder().encode('chunk'))
	await writer.close()
	await expect(response.text()).resolves.toBe('chunk')
	await vi.waitFor(async () => {
		await expect(
			verifyPackageAppVisitTicket({
				env: secretEnv,
				ticket: minted.ticket,
				audience,
			}),
		).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	})
})

test('a HEAD response completes the visit without waiting for its unread body', async () => {
	resetIsolateState()
	const minted = await mintFor(visitorA)
	const { readable } = new TransformStream()
	await endPackageAppVisitWithResponse(
		new Response(readable),
		() => endPackageAppVisit(secretEnv.APP_DB, minted.nonce),
		'HEAD',
	)
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: minted.ticket,
			audience,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('endPackageAppVisitWithResponse burns the nonce when the client cancels', async () => {
	resetIsolateState()
	const minted = await mintFor(visitorA)
	const { readable } = new TransformStream()
	const response = await endPackageAppVisitWithResponse(
		new Response(readable),
		() => endPackageAppVisit(secretEnv.APP_DB, minted.nonce),
	)
	await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: minted.ticket,
		audience,
	})
	await response.body?.cancel()
	await vi.waitFor(async () => {
		await expect(
			verifyPackageAppVisitTicket({
				env: secretEnv,
				ticket: minted.ticket,
				audience,
			}),
		).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	})
})

test('an outside-org visitor gets an executor-only ticket that names them without a role', async () => {
	resetIsolateState()
	const outsider = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: null,
		owner,
		audience,
		request: null,
		grantId: 'grant-outsider',
		scopes: ['profile', 'need:github'],
		executorVisitor: visitorB,
	})
	expect(outsider.ticket).toMatch(/^kvt1\./)
	expect(outsider.visitor).toBeNull()
	expect(outsider.request).toBeNull()
	await expect(
		readPackageAppCpuAttribution({
			env: secretEnv,
			ticket: outsider.ticket!,
			ownerId: owner.userId,
			packageId: audience.packageId,
		}),
	).resolves.toStrictEqual({ billingOrgId: owner.userId })
	const claims = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: outsider.ticket!,
		audience,
	})
	expect(claims).toMatchObject({
		executorOnly: true,
		visitor: { userId: visitorB.userId, username: 'beta', role: null },
		grantId: 'grant-outsider',
		scopes: ['profile', 'need:github'],
	})
	const member = await mintFor(visitorA)
	expect(
		(
			await verifyPackageAppVisitTicket({
				env: secretEnv,
				ticket: member.ticket,
				audience,
			})
		).executorOnly,
	).toBeUndefined()
})

test('a narrowed visitor credential stays narrowed through the visit ticket', async () => {
	resetIsolateState()
	const request = {
		org: { id: owner.userId, slug: owner.orgSlug },
		actor: { userId: visitorB.userId, username: visitorB.username },
		attribution: { kind: 'user' as const, userId: visitorB.userId },
		credential: {
			kind: 'package-app' as const,
			id: null,
			orgId: owner.userId,
			scopes: ['package:execute' as const, 'secret:use' as const],
		},
		membership: { role: 'member' as const },
	}
	const visit = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: visitorB,
		owner,
		audience,
		request,
	})
	expect(visit.request?.credential).toMatchObject({
		scopes: ['package:execute', 'secret:use'],
	})
	const claims = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: visit.ticket!,
		audience,
	})
	if (!claims.visitor) throw new Error('expected a visitor ticket')
	expect(requestContextFromVisitClaims(claims).credential).toEqual({
		kind: 'package-app',
		id: null,
		orgId: owner.userId,
		scopes: ['package:execute', 'secret:use'],
	})

	const unscoped = await mintFor(visitorA)
	const unscopedClaims = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: unscoped.ticket,
		audience,
	})
	if (!unscopedClaims.visitor) throw new Error('expected a visitor ticket')
	expect(
		requestContextFromVisitClaims(unscopedClaims).credential,
	).toMatchObject({ scopes: null })
})

test('a profile visitor keeps its profile and chain through the visit ticket', async () => {
	resetIsolateState()
	const visit = await createPackageAppRequestVisit({
		env: secretEnv,
		visitor: visitorB,
		owner,
		audience,
		request: {
			org: { id: owner.userId, slug: owner.orgSlug },
			actor: { userId: visitorB.userId, username: visitorB.username },
			attribution: { kind: 'user' as const, userId: visitorB.userId },
			credential: {
				kind: 'package-app' as const,
				id: null,
				orgId: owner.userId,
				scopes: null,
				profileId: 'prf_child',
				profileChain: ['prf_root', 'prf_child'],
			},
			membership: { role: 'member' as const },
		},
	})
	const claims = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: visit.ticket!,
		audience,
	})
	if (!claims.visitor) throw new Error('expected a visitor ticket')
	expect(requestContextFromVisitClaims(claims).credential).toMatchObject({
		profileId: 'prf_child',
		profileChain: ['prf_root', 'prf_child'],
	})
})

test('a visit ticket carries the billed org of a cross-org visit into the rebuilt request', async () => {
	resetIsolateState()
	const outsider: RuntimePackageAppVisitor = {
		userId: personIdFromStored('person-outside'),
		username: 'outside',
		role: null,
	}
	const billing = { orgId: ownerIdFromStored('org-visitor') }
	const billed = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: (await mintFor(outsider, { billing })).ticket,
		audience,
	})
	expect(billed.visitor).not.toBeNull()
	if (!billed.visitor) throw new Error('expected a named visit')
	expect(billed.billing).toEqual(billing)
	const request = requestContextFromVisitClaims(billed)
	expect(request.org.id).toBe(owner.userId)
	expect(request.billing).toEqual(billing)

	const member = await verifyPackageAppVisitTicket({
		env: secretEnv,
		ticket: (await mintFor(visitorB)).ticket,
		audience,
	})
	if (!member.visitor) throw new Error('expected a named visit')
	expect(member.billing).toBeUndefined()
	expect(requestContextFromVisitClaims(member).billing).toBeUndefined()
})

/** Changes one full-6-bit base64url char near the end, so the signature bytes always differ. */
function withFlippedSignatureChar(ticket: string) {
	const index = ticket.length - 3
	const replacement = ticket[index] === 'A' ? 'B' : 'A'
	return `${ticket.slice(0, index)}${replacement}${ticket.slice(index + 1)}`
}

test('post-response CPU attribution verifies the ticket and the cached app identity without reviving the visit', async () => {
	resetIsolateState()
	const minted = await mintFor(visitorA, {
		billing: { orgId: ownerIdFromStored('visiting-org') },
	})
	await endPackageAppVisit(secretEnv.APP_DB, minted.nonce)
	const input = {
		env: secretEnv,
		ticket: minted.ticket,
		ownerId: owner.userId,
		packageId: audience.packageId,
	}
	await expect(readPackageAppCpuAttribution(input)).resolves.toMatchObject({
		visitorId: visitorA.userId,
		billingOrgId: 'visiting-org',
	})
	for (const override of [
		{ ticket: minted.ticket + 'X' },
		{ ownerId: 'wrong' },
		{ packageId: 'wrong' },
	]) {
		await expect(
			readPackageAppCpuAttribution({ ...input, ...override }),
		).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	}
	await expect(
		verifyPackageAppVisitTicket({
			env: secretEnv,
			ticket: minted.ticket,
			audience,
		}),
	).rejects.toBeInstanceOf(PackageAppVisitTicketError)
})

test('lazy work can settle before the response closes without allowing replay afterward', async () => {
	const { db, env, now, visit, row, verify, end } = await lazyVisitFixture()
	const settle = () =>
		settlePackageAppVisitWork({ env, now, ticket: visit.ticket!, audience })
	await verify({ startWork: true })
	db.reset()
	await settle()
	expect(db.roundTrips).toBe(1)
	expect(row()).toMatchObject({ work_pending: 0, response_done: 0 })
	await expect(verify()).resolves.toMatchObject({ nonce: visit.nonce })
	await end()
	expect(row()).toMatchObject({ work_pending: 0, response_done: 1 })
	await expect(settle()).rejects.toBeInstanceOf(PackageAppVisitTicketError)
	await expect(verify({ startWork: true })).rejects.toBeInstanceOf(
		PackageAppVisitTicketError,
	)
})
