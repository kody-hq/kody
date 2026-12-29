import {
	formatApiToken,
	parseApiToken,
} from '@kody-internal/shared/api-token-format.ts'
import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { afterEach, expect, test, vi } from 'vitest'
import * as gatewayFetchStream from '#worker/open-api/capability-proxy-gateway-fetch-stream.ts'
import * as apiContext from '#worker/open-api/context.ts'
import * as invokeModule from '#worker/open-api/invoke.ts'
import * as preflightModule from '#worker/open-api/api-token-preflight.ts'
import {
	apiTokenPreflightTeamSlug as teamSlug,
	createApiTokenPreflightWorld,
	type ApiTokenPreflightWorld,
} from '#worker/test-support/api-token-preflight.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'

afterEach(() => {
	vi.restoreAllMocks()
	withoutPreflight = null
	resetIsolateState()
})

type World = ApiTokenPreflightWorld
type Person = keyof World['people']

let withoutPreflight: { mockRestore: () => void } | null = null

/**
 * Start a new isolate, which remembers no statements. With `one by one` its
 * requests run their checks without this module, each reading the database
 * itself: what the batch is compared with.
 */
function startIsolate(checks: 'batch' | 'one by one') {
	withoutPreflight?.mockRestore()
	withoutPreflight = null
	resetIsolateState()
	if (checks === 'one by one') {
		withoutPreflight = vi
			.spyOn(preflightModule, 'beginApiTokenPreflight')
			.mockReturnValue(null)
	}
}

/**
 * Requests until the statements sent ahead are the ones every request asks
 * for. Returns whether all were allowed: then the isolate holds statements
 * for the token and workspace.
 */
async function warm(call: () => ReturnType<World['request']>) {
	// The first request remembers what its checks sent, and the second sends
	// that ahead. The first also compiles the person's access in the org, with
	// a read later requests do not make: that one is sent ahead until it has
	// gone unasked four times.
	let allowed = true
	for (let sent = 0; sent < 5; sent++) {
		allowed = (await call()).status === 200 && allowed
	}
	return allowed
}

/** What remembered statements are kept per: the bearer and `?org=`. */
function statementsKey(call: { token: string; path: string }) {
	return `${call.token} ${call.path.split('?')[1] ?? ''}`
}

/**
 * A read sent as a POST with a body: a read-only capability-proxy call. The
 * operation itself needs a package run, so it is replaced by a marker that
 * says it ran.
 */
const storageRead = {
	path: ['kody', 'packageStorageGet'],
	args: [{ key: 'a' }],
}
const storageReadPath = '/v1/capability-proxy/call'
const bodyScopes = [
	'org:execute',
	'team:read',
	'member:read',
	'memory:read',
	'memory:write',
	'memory:create',
]

function replaceProxyOperation() {
	const original = invokeModule.invokeApiOperation
	vi.spyOn(invokeModule, 'invokeApiOperation').mockImplementation((input) =>
		input.operationId === 'capabilityProxyCall'
			? Promise.resolve({ result: 'the operation ran' })
			: original(input),
	)
}

const now = '2026-06-01T00:00:00.000Z'

test('a team member read waits on the database twice instead of eight times', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () =>
		world.request('GET', `/v1/orgs/teams?org=${teamSlug}`, { token })

	startIsolate('one by one')
	await read()
	const before = await read()
	startIsolate('batch')
	await warm(read)
	const after = await read()

	expect(after.status).toBe(200)
	expect(after.body).toEqual(before.body)
	expect({ calls: before.trips.length, waits: before.waits }).toEqual({
		calls: 9,
		waits: 8,
	})
	expect({ calls: after.trips.length, waits: after.waits }).toEqual({
		calls: 2,
		waits: 2,
	})
	// One batch carries every read the checks made one by one, and nothing
	// else: the second round trip is the operation's own read.
	expect([...after.trips[0]!].sort()).toEqual(
		before.trips.slice(0, 8).flat().sort(),
	)
	expect(after.trips[1]).toEqual(before.trips[8])
})

test.each([
	['owner', '/v1/orgs/teams', 7, 6],
	['owner', `/v1/orgs/teams?org=${teamSlug}`, 7, 6],
	['member', `/v1/me?org=${teamSlug}`, 7, 6],
] as const)(
	'%s reading %s goes from %i calls and %i waits to two of each',
	async (person, path, calls, waits) => {
		const world = await createApiTokenPreflightWorld()
		const { token } = await world.mint(person)
		const read = () => world.request('GET', path, { token })

		startIsolate('one by one')
		await read()
		const before = await read()
		startIsolate('batch')
		await warm(read)
		const after = await read()

		expect(after.status).toBe(200)
		expect(after.body).toEqual(before.body)
		expect({ calls: before.trips.length, waits: before.waits }).toEqual({
			calls,
			waits,
		})
		expect({ calls: after.trips.length, waits: after.waits }).toEqual({
			calls: 2,
			waits: 2,
		})
	},
)

test('a write shares the sign-in batch and keeps its own account check in its write lease', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('owner')
	const write = () =>
		world.request('POST', '/v1/memories', {
			token,
			body: {
				subject: 'Preflight',
				summary: 'A write through the one-batch sign-in.',
				details: 'Stored by the test.',
				verified_by_agent: true,
			},
		})
	const accountCheck = (trips: Array<Array<string>>) =>
		trips.filter(
			(trip) =>
				trip.length === 1 &&
				/^SELECT deleting_at, (stable_user_id|deleted_at)/.test(trip[0]!),
		).length

	startIsolate('one by one')
	await write()
	const before = await write()
	startIsolate('batch')
	await warm(write)
	const after = await write()

	expect(before.status).toBe(200)
	expect(after.status).toBe(200)
	// The lease's own account reads are sent one by one on both paths.
	expect(accountCheck(before.trips)).toBe(2)
	expect(accountCheck(after.trips)).toBe(2)
	expect(after.trips[0]!.length).toBeGreaterThan(1)
	expect(
		after.trips[0]!.some((sql) => sql.startsWith('SELECT deleting_at')),
	).toBe(false)
	expect(after.waits).toBeLessThan(before.waits)
})

type Call = { label: string; method: string; path: string; body?: unknown }

const memoryBody = {
	subject: 'Preflight',
	summary: 'A write through the one-batch sign-in.',
	details: 'Stored by the test.',
	verified_by_agent: true,
}

/** Every token shape a person can hold, and the requests made with each. */
async function mintEverything(world: World) {
	const calls: Array<Call & { person: Person; token: string }> = []
	for (const person of ['owner', 'member', 'guest', 'stranger'] as const) {
		const user = await world.mint(person)
		const cli = await world.mint(person, { createdVia: 'cli-login' })
		const teamBound = await world.mint(person, { binding: 'org', org: 'team' })
		const personalBound = await world.mint(person, { binding: 'org' })
		const narrow = await world.mint(person, { scopes: ['memory:read'] })
		const shapes: Array<[string, string, string]> = [
			['person token, personal workspace', user.token, ''],
			['person token, team by slug', user.token, `?org=${teamSlug}`],
			['person token, team by id', user.token, `?org=${world.teamOrgId}`],
			['person token, unknown workspace', user.token, '?org=no-such-team'],
			['CLI token, team by slug', cli.token, `?org=${teamSlug}`],
			['token bound to the team', teamBound.token, ''],
			['token bound to the personal workspace', personalBound.token, ''],
			['narrow token, team by slug', narrow.token, `?org=${teamSlug}`],
		]
		for (const [shape, token, query] of shapes) {
			calls.push(
				{
					person,
					token,
					label: `${person}, ${shape}, identity`,
					method: 'GET',
					path: `/v1/me${query}`,
				},
				{
					person,
					token,
					label: `${person}, ${shape}, team list`,
					method: 'GET',
					path: `/v1/orgs/teams${query}`,
				},
			)
		}
		calls.push({
			person,
			token: user.token,
			label: `${person}, person token, team by slug, write`,
			method: 'POST',
			path: `/v1/memories?org=${teamSlug}`,
			body: memoryBody,
		})
	}
	return calls
}

function run(world: World, sql: string, ...values: Array<string | number>) {
	world.sqlite.prepare(sql).run(...values)
}

/** One state change per case, written the way the product writes it. */
const changes: Record<string, (world: World) => void> = {
	'nothing changes': () => {},
	'every token is revoked': (world) =>
		run(world, `UPDATE api_tokens SET revoked_at = ?`, now),
	'every token has expired': (world) =>
		run(world, `UPDATE api_tokens SET expires_at = '2020-01-01T00:00:00.000Z'`),
	'every token is deleted': (world) =>
		run(world, `UPDATE api_tokens SET deleted_at = ?`, now),
	'every token secret is rotated': (world) =>
		run(world, `UPDATE api_tokens SET token_hash = 'rotated'`),
	'every token loses a scope': (world) =>
		run(world, `UPDATE api_tokens SET scopes_json = '["memory:read"]'`),
	'the member is suspended': (world) =>
		run(
			world,
			`UPDATE users SET suspended_at = ? WHERE stable_user_id = ?`,
			now,
			world.people.member,
		),
	'the member loses email verification': (world) =>
		run(
			world,
			`UPDATE users SET email_verified_at = NULL WHERE stable_user_id = ?`,
			world.people.member,
		),
	'the member changes password after the tokens were made': (world) =>
		run(
			world,
			`UPDATE users SET password_changed_at = ? WHERE stable_user_id = ?`,
			new Date(Date.now() + 60_000).toISOString(),
			world.people.member,
		),
	'the member account is being deleted': (world) =>
		run(
			world,
			`UPDATE users SET deleting_at = ? WHERE stable_user_id = ?`,
			now,
			world.people.member,
		),
	'the member account is deleted': (world) =>
		run(
			world,
			`UPDATE users SET deleted_at = ? WHERE stable_user_id = ?`,
			now,
			world.people.member,
		),
	'the owner account is being deleted': (world) =>
		run(
			world,
			`UPDATE users SET deleting_at = ? WHERE stable_user_id = ?`,
			now,
			world.people.owner,
		),
	'the member is removed from the team': (world) => {
		run(
			world,
			`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?`,
			now,
			world.teamOrgId,
			world.people.member,
		)
		world.bumpAccessEpoch()
	},
	'the member becomes an admin': (world) => {
		run(
			world,
			`UPDATE org_memberships SET role = 'admin' WHERE org_id = ? AND user_id = ?`,
			world.teamOrgId,
			world.people.member,
		)
		world.bumpAccessEpoch()
	},
	'the member becomes a billing member': (world) => {
		run(
			world,
			`UPDATE org_memberships SET role = 'billing' WHERE org_id = ? AND user_id = ?`,
			world.teamOrgId,
			world.people.member,
		)
		world.bumpAccessEpoch()
	},
	'the owner is demoted to member': (world) => {
		run(
			world,
			`UPDATE org_memberships SET role = 'member' WHERE org_id = ? AND user_id = ?`,
			world.teamOrgId,
			world.people.owner,
		)
		world.bumpAccessEpoch()
	},
	'the stranger joins the team': (world) => {
		run(
			world,
			`INSERT INTO org_memberships (org_id, user_id, role, created_at) VALUES (?, ?, 'member', ?)`,
			world.teamOrgId,
			world.people.stranger,
			now,
		)
		world.bumpAccessEpoch()
	},
	'the guest loses the only grant': (world) => {
		run(
			world,
			`UPDATE grants SET deleted_at = ? WHERE org_id = ?`,
			now,
			world.teamOrgId,
		)
		world.bumpAccessEpoch()
	},
	'the guest grant has expired': (world) =>
		run(
			world,
			`UPDATE grants SET expires_at = '2020-01-01T00:00:00.000Z' WHERE org_id = ?`,
			world.teamOrgId,
		),
	'the guest is granted the team list': (world) =>
		world.grantOrgWide('guest', 'team:read'),
	'the stranger is granted a package': (world) => {
		world.grantPackage('stranger')
	},
	'the team is suspended': (world) =>
		run(
			world,
			`UPDATE orgs SET suspended_at = ? WHERE id = ?`,
			now,
			world.teamOrgId,
		),
	'the team is being deleted': (world) =>
		run(
			world,
			`UPDATE orgs SET deleting_at = ? WHERE id = ?`,
			now,
			world.teamOrgId,
		),
	'the team is deleted': (world) =>
		run(
			world,
			`UPDATE orgs SET deleted_at = ? WHERE id = ?`,
			now,
			world.teamOrgId,
		),
	'the team requires a dedicated connection': (world) =>
		run(
			world,
			`UPDATE orgs SET require_dedicated_connection = 1 WHERE id = ?`,
			world.teamOrgId,
		),
	'the team is renamed': (world) =>
		run(
			world,
			`UPDATE orgs SET slug = 'renamed-co' WHERE id = ?`,
			world.teamOrgId,
		),
	'the member personal workspace is being deleted': (world) =>
		run(
			world,
			`UPDATE orgs SET deleting_at = ? WHERE id = ?`,
			now,
			world.people.member,
		),
	'the member personal workspace is deleted': (world) =>
		run(
			world,
			`UPDATE orgs SET deleted_at = ? WHERE id = ?`,
			now,
			world.people.member,
		),
	'the member personal workspace is suspended': (world) =>
		run(
			world,
			`UPDATE orgs SET suspended_at = ? WHERE id = ?`,
			now,
			world.people.member,
		),
	'the access cache row is from another format': (world) =>
		run(world, `UPDATE access_cache SET compiled_json = '{"format":1}'`),
	'the access cache row grants everything': (world) =>
		run(
			world,
			`UPDATE access_cache SET epoch = epoch - 1, compiled_json = '{"format":8,"role":null,"isOwner":true,"orgPermissions":[],"resourcePermissions":{}}'`,
		),
}

type Observed = {
	status: number
	error: unknown
	wwwAuthenticate: string | null
	/** Response body of a read; a write's body carries a new id each time. */
	body: unknown
	identity: unknown
}

/** What the request resolved to: who, in which org, with which scopes. */
function observeIdentity() {
	const created: Array<unknown> = []
	const original = apiContext.createApiInvocationContext
	vi.spyOn(apiContext, 'createApiInvocationContext').mockImplementation(
		(input) => {
			const principal =
				input.principal.kind === 'token'
					? {
							...input.principal,
							// Slid forward by each request's own clock.
							token: {
								...input.principal.token,
								expires_at: null,
								last_used_at: null,
							},
						}
					: input.principal
			created.push(
				JSON.parse(
					JSON.stringify({ callerContext: input.callerContext, principal }),
				),
			)
			return original(input)
		},
	)
	return () => created.splice(0)
}

async function observe(
	world: World,
	call: Call & { token: string },
	takeIdentity: () => Array<unknown>,
): Promise<Observed & { batched: boolean }> {
	takeIdentity()
	const response = await world.request(call.method, call.path, call)
	const identity = takeIdentity()
	return {
		status: response.status,
		error: response.body.error ?? null,
		wwwAuthenticate: response.wwwAuthenticate,
		body: call.method === 'GET' ? response.body : null,
		identity: identity.at(-1) ?? null,
		batched: (response.trips[0]?.length ?? 0) > 1,
	}
}

test.each(Object.keys(changes))(
	'when %s, the batch decides every request exactly as the one-by-one checks do',
	async (change) => {
		const world = await createApiTokenPreflightWorld()
		const calls = await mintEverything(world)
		const takeIdentity = observeIdentity()
		startIsolate('batch')
		const keys = new Set(calls.map(statementsKey))
		// Bearers and workspaces whose every warm-up request was allowed.
		const remembered = new Set(keys)
		for (const call of calls) {
			if (!(await warm(() => world.request(call.method, call.path, call)))) {
				remembered.delete(statementsKey(call))
			}
		}

		changes[change]!(world)

		// The batch first: it asks what the state before the change taught it.
		const batched: Array<Awaited<ReturnType<typeof observe>>> = []
		for (const call of calls) {
			batched.push(await observe(world, call, takeIdentity))
		}
		startIsolate('one by one')
		const mismatches: Array<unknown> = []
		const seen = new Set<string>()
		for (const [index, call] of calls.entries()) {
			const oneByOne = await observe(world, call, takeIdentity)
			const { batched: usedBatch, ...withBatch } = batched[index]!
			const { batched: unexpectedBatch, ...withoutBatch } = oneByOne
			if (unexpectedBatch)
				mismatches.push({ call: call.label, batchedWithoutTheModule: true })
			// The comparison means something only if the batch path ran. The
			// first request after the change with a bearer and workspace the
			// isolate held statements for must have carried the batch. Later
			// ones need not: a refusal forgets the statements. With no change,
			// every one of them must.
			const key = statementsKey(call)
			const mustBatch =
				remembered.has(key) && (change === 'nothing changes' || !seen.has(key))
			seen.add(key)
			if (mustBatch && !usedBatch)
				mismatches.push({ call: call.label, sentNoBatch: true })
			try {
				expect(withBatch).toEqual(withoutBatch)
			} catch {
				mismatches.push({ call: call.label, withBatch, withoutBatch })
			}
		}
		expect(mismatches).toEqual([])
		// Half the bearers and workspaces are ones every call is allowed with.
		expect({ keys: keys.size, remembered: remembered.size }).toEqual({
			keys: 32,
			remembered: 16,
		})
	},
)

/** Reads and a write sent with a body, for every person. */
async function mintBodyCalls(world: World) {
	const calls: Array<Call & { person: Person; token: string }> = []
	for (const person of ['owner', 'member', 'guest', 'stranger'] as const) {
		const user = await world.mint(person, { scopes: bodyScopes })
		const teamBound = await world.mint(person, {
			binding: 'org',
			org: 'team',
			scopes: bodyScopes,
		})
		const reads: Array<[string, string, string]> = [
			['person token, personal workspace', user.token, ''],
			['person token, team by slug', user.token, `?org=${teamSlug}`],
			['token bound to the team', teamBound.token, ''],
		]
		for (const [shape, token, query] of reads) {
			calls.push({
				person,
				token,
				label: `${person}, ${shape}, read with a body`,
				method: 'POST',
				path: `${storageReadPath}${query}`,
				body: storageRead,
			})
		}
		calls.push({
			person,
			token: user.token,
			label: `${person}, person token, team by slug, write`,
			method: 'POST',
			path: `/v1/memories?org=${teamSlug}`,
			body: memoryBody,
		})
	}
	return calls
}

test.each(Object.keys(changes))(
	'when %s while request bodies are still arriving, the batch decides every request exactly as the one-by-one checks do',
	async (change) => {
		const world = await createApiTokenPreflightWorld()
		replaceProxyOperation()
		// A member may run code in the team only with a grant.
		world.grantOrgWide('member', 'org:execute')
		const calls = await mintBodyCalls(world)
		const takeIdentity = observeIdentity()

		/** Start every call and stop each where it waits for its body. */
		async function holdAll() {
			const held = []
			for (const call of calls) {
				takeIdentity()
				const request = await world.hold(call.method, call.path, {
					token: call.token,
					body: call.body,
				})
				held.push({
					request,
					identity: takeIdentity().at(-1) ?? null,
					batched: (request.trips[0]?.length ?? 0) > 1,
				})
			}
			return held
		}
		async function finish(
			call: Call,
			held: Awaited<ReturnType<typeof holdAll>>[number],
		) {
			const response = await held.request.finish()
			return {
				status: response.status,
				error: response.body.error ?? null,
				wwwAuthenticate: response.wwwAuthenticate,
				body: call.path.startsWith(storageReadPath) ? response.body : null,
				identity: held.identity,
				// What the request sent to D1 once its body had arrived, up to
				// its operation: the account check of a read.
				accountCheck:
					call.path.startsWith(storageReadPath) && !held.request.answered
						? response.trips
						: null,
			}
		}

		startIsolate('batch')
		const remembered = new Set(calls.map(statementsKey))
		for (const call of calls) {
			if (!(await warm(() => world.request(call.method, call.path, call)))) {
				remembered.delete(statementsKey(call))
			}
		}
		// Every request has passed or failed its sign-in and authorization and
		// is waiting for its body: first with the batch, then one by one.
		const withBatch = await holdAll()
		startIsolate('one by one')
		const oneByOne = await holdAll()

		changes[change]!(world)

		const mismatches: Array<unknown> = []
		for (const [index, call] of calls.entries()) {
			if (remembered.has(statementsKey(call)) && !withBatch[index]!.batched)
				mismatches.push({ call: call.label, sentNoBatch: true })
			if (oneByOne[index]!.batched)
				mismatches.push({ call: call.label, batchedWithoutTheModule: true })
			const batched = await finish(call, withBatch[index]!)
			const plain = await finish(call, oneByOne[index]!)
			try {
				expect(batched).toEqual(plain)
			} catch {
				mismatches.push({ call: call.label, batched, plain })
			}
		}
		expect(mismatches).toEqual([])
		// Eight of the twelve bearers and workspaces are allowed every call.
		expect(remembered.size).toBe(8)
	},
)

/** A request refused on the batch path, with the batch carrying the read. */
async function refusedAfter(input: {
	person: Person
	path: string
	change: (world: World, token: { id: string }) => void
}) {
	const world = await createApiTokenPreflightWorld()
	const token = await world.mint(input.person)
	const read = () => world.request('GET', input.path, { token: token.token })
	startIsolate('batch')
	await warm(read)
	const allowed = await read()
	expect(allowed.status).toBe(200)
	expect(allowed.waits).toBe(2)

	input.change(world, token)
	const refused = await read()
	// The refusal came from rows the batch read on this request.
	expect(refused.trips[0]!.length).toBeGreaterThan(1)
	// The refusal forgot the token's statements: sent again, the bearer gets
	// the same answer and no batch.
	const again = await read()
	expect(again.trips.every((trip) => trip.length === 1)).toBe(true)
	expect({ status: again.status, error: again.body.error }).toEqual({
		status: refused.status,
		error: refused.body.error,
	})
	return {
		status: refused.status,
		code: refused.body.error?.code,
		message: refused.body.error?.message,
	}
}

const teamList = `/v1/orgs/teams?org=${teamSlug}`

test('a revoked token is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world, token) =>
				run(
					world,
					`UPDATE api_tokens SET revoked_at = ? WHERE id = ?`,
					now,
					token.id,
				),
		}),
	).toEqual({
		status: 401,
		code: 'unauthorized',
		message: 'API token was revoked.',
	})
})

test('an expired token is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world, token) =>
				run(
					world,
					`UPDATE api_tokens SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`,
					token.id,
				),
		}),
	).toMatchObject({ status: 401, code: 'unauthorized' })
})

test('a rotated token secret is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world, token) =>
				run(
					world,
					`UPDATE api_tokens SET token_hash = 'rotated' WHERE id = ?`,
					token.id,
				),
		}),
	).toEqual({
		status: 401,
		code: 'unauthorized',
		message: 'Invalid API token.',
	})
})

test('a suspended person is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world) =>
				run(
					world,
					`UPDATE users SET suspended_at = ? WHERE stable_user_id = ?`,
					now,
					world.people.member,
				),
		}),
	).toMatchObject({ status: 403, code: 'account_suspended' })
})

test('a person whose account is being deleted is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world) =>
				run(
					world,
					`UPDATE users SET deleting_at = ? WHERE stable_user_id = ?`,
					now,
					world.people.member,
				),
		}),
	).toEqual({
		status: 401,
		code: 'unauthorized',
		message: 'Invalid API token.',
	})
})

test('a removed member is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world) => {
				run(
					world,
					`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?`,
					now,
					world.teamOrgId,
					world.people.member,
				)
				world.bumpAccessEpoch()
			},
		}),
	).toMatchObject({ status: 401, code: 'unauthorized' })
})

test('a member whose role no longer allows the call is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world) => {
				run(
					world,
					`UPDATE org_memberships SET role = 'billing' WHERE org_id = ? AND user_id = ?`,
					world.teamOrgId,
					world.people.member,
				)
				world.bumpAccessEpoch()
			},
		}),
	).toMatchObject({ status: 403, code: 'insufficient_scope' })
})

test('a guest whose grant is revoked is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'guest',
			path: `/v1/me?org=${teamSlug}`,
			change: (world) => {
				run(
					world,
					`UPDATE grants SET deleted_at = ? WHERE org_id = ?`,
					now,
					world.teamOrgId,
				)
				world.bumpAccessEpoch()
			},
		}),
	).toMatchObject({ status: 401, code: 'unauthorized' })
})

test('a guest whose org-wide grant is revoked loses what it allowed on the next request', async () => {
	const world = await createApiTokenPreflightWorld()
	const grantId = world.grantOrgWide('guest', 'team:read')
	const { token } = await world.mint('guest')
	const read = () => world.request('GET', teamList, { token })
	startIsolate('batch')
	await warm(read)
	expect(await read()).toMatchObject({ status: 200, waits: 2 })

	run(world, `UPDATE grants SET deleted_at = ? WHERE id = ?`, now, grantId)
	world.bumpAccessEpoch()
	const refused = await read()
	const again = await read()

	expect(refused.trips[0]!.length).toBeGreaterThan(1)
	expect(refused).toMatchObject({
		status: 403,
		body: { error: { code: 'insufficient_scope' } },
	})
	expect(again.trips.every((trip) => trip.length === 1)).toBe(true)
	expect(again.body).toEqual(refused.body)
})

test('a suspended team is refused on the next request', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world) =>
				run(
					world,
					`UPDATE orgs SET suspended_at = ? WHERE id = ?`,
					now,
					world.teamOrgId,
				),
		}),
	).toMatchObject({ status: 401, code: 'unauthorized' })
})

test('a read is refused on the next request once the personal workspace is being deleted', async () => {
	expect(
		await refusedAfter({
			person: 'member',
			path: teamList,
			change: (world) =>
				run(
					world,
					`UPDATE orgs SET deleting_at = ? WHERE id = ?`,
					now,
					world.people.member,
				),
		}),
	).toMatchObject({ status: 409 })
})

test('a deletion marker written after the batch read its rows is honoured by the next request', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () => world.request('GET', teamList, { token })
	startIsolate('batch')
	await warm(read)

	// The marker is committed as the batch's rows are on their way back.
	const traced = (world.env as { APP_DB: D1Database }).APP_DB
	;(world.env as { APP_DB: D1Database }).APP_DB = {
		prepare: traced.prepare.bind(traced),
		exec: traced.exec.bind(traced),
		async batch(statements: Array<D1PreparedStatement>) {
			const results = await traced.batch(statements)
			run(
				world,
				`UPDATE orgs SET deleting_at = ? WHERE id = ?`,
				now,
				world.people.member,
			)
			return results
		},
	} as D1Database
	const underWay = await read()
	const next = await read()

	// The request under way decided on the rows the batch read, as a request
	// that reached its account check just before the marker does without the
	// batch. No later request is allowed.
	expect(underWay.status).toBe(200)
	expect(underWay.trips.map((trip) => trip.length)).toEqual([8, 1])
	expect(next).toMatchObject({
		status: 409,
		body: { error: { code: 'account_deleting' } },
	})
})

test('a revoked bearer sent again sends exactly the statements it sends without the batch', async () => {
	const world = await createApiTokenPreflightWorld()
	const token = await world.mint('member')
	const read = () => world.request('GET', teamList, { token: token.token })
	startIsolate('batch')
	await warm(read)
	run(world, `UPDATE api_tokens SET revoked_at = ? WHERE id = ?`, now, token.id)

	const first = await read()
	const replays = [await read(), await read(), await read()]
	startIsolate('one by one')
	const oneByOne = await read()

	expect(first.trips.map((trip) => trip.length)).toEqual([8])
	expect(oneByOne.trips).toHaveLength(1)
	for (const replay of replays) {
		expect(replay.status).toBe(401)
		expect(replay.trips).toEqual(oneByOne.trips)
	}
})

test('a request refused for another secret does not make the real token forget its statements', async () => {
	const world = await createApiTokenPreflightWorld()
	const token = await world.mint('member')
	const read = () => world.request('GET', teamList, { token: token.token })
	startIsolate('batch')
	await warm(read)
	const forged = formatApiToken({
		tokenId: parseApiToken(token.token)!.tokenId,
		secret: 'A'.repeat(43),
	})

	const refused = await world.request('GET', teamList, { token: forged })
	const real = await read()

	expect(refused.status).toBe(401)
	expect(refused.trips.every((trip) => trip.length === 1)).toBe(true)
	expect(real).toMatchObject({ status: 200, waits: 2 })
})

const personalWorkspaceDeleting = (world: World, person: Person) =>
	run(
		world,
		`UPDATE orgs SET deleting_at = ? WHERE id = ?`,
		now,
		world.people[person],
	)

test("a write refused by the account check in its write lease forgets the token's statements", async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('owner')
	const write = () =>
		world.request('POST', '/v1/memories', { token, body: memoryBody })
	startIsolate('batch')
	await warm(write)
	expect((await write()).trips[0]!.length).toBeGreaterThan(1)

	personalWorkspaceDeleting(world, 'owner')
	const refused = await write()
	const again = await write()

	// Sign-in and authorization passed on the batch's rows; the lease refused.
	expect(refused.trips[0]!.length).toBeGreaterThan(1)
	expect(refused).toMatchObject({
		status: 409,
		body: { error: { code: 'account_deleting' } },
	})
	expect(again.status).toBe(409)
	expect(again.trips.every((trip) => trip.length === 1)).toBe(true)
})

test("a streamed gateway call refused by its own account check forgets the token's statements", async () => {
	const world = await createApiTokenPreflightWorld()
	world.grantOrgWide('member', 'org:execute')
	const { token } = await world.mint('member', { scopes: bodyScopes })
	vi.spyOn(
		gatewayFetchStream,
		'runCapabilityProxyGatewayFetchStream',
	).mockImplementation(async () => new Response('the operation ran'))
	const call = () =>
		world.request(
			'POST',
			`/v1/capability-proxy/gateway-fetch?org=${teamSlug}`,
			{
				token,
				body: {},
			},
		)
	startIsolate('batch')
	await call()
	const first = await call()
	const allowed = await call()
	expect({ first: first.status, allowed: allowed.status }).toEqual({
		first: 200,
		allowed: 200,
	})
	expect(allowed.trips[0]!.length).toBeGreaterThan(1)

	personalWorkspaceDeleting(world, 'member')
	const refused = await call()
	const again = await call()

	expect(refused.trips[0]!.length).toBeGreaterThan(1)
	expect(refused.status).toBe(409)
	expect(again.status).toBe(409)
	expect(again.trips.every((trip) => trip.length === 1)).toBe(true)
})

test("a request that passed every check keeps the token's statements when its operation then fails", async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('owner')
	const write = (body: unknown) =>
		world.request('POST', '/v1/memories', { token, body })
	startIsolate('batch')
	await warm(() => write(memoryBody))

	const failed = await write({ subject: 7 })
	const next = await write(memoryBody)

	expect(failed.status).toBe(400)
	expect(failed.trips[0]!.length).toBeGreaterThan(1)
	expect(next.status).toBe(200)
	expect(next.trips[0]).toEqual(failed.trips[0])
})

test("a request that also writes the token's last-used time takes every check from the batch", async () => {
	const world = await createApiTokenPreflightWorld()
	const token = await world.mint('member')
	const read = () => world.request('GET', teamList, { token: token.token })
	const lastUsed = () =>
		(
			world.sqlite
				.prepare(`SELECT last_used_at FROM api_tokens WHERE id = ?`)
				.get(token.id) as { last_used_at: string }
		).last_used_at
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		startIsolate('batch')
		await warm(read)
		// A minute and a half later the token's last-used time is due again.
		vi.setSystemTime(Date.now() + 90_000)
		const usedBefore = lastUsed()

		const after = await read()

		expect(after.status).toBe(200)
		expect({ calls: after.trips.length, waits: after.waits }).toEqual({
			calls: 2,
			waits: 2,
		})
		expect(world.tracing.deferred.flat()).toContainEqual(
			expect.stringMatching(/^UPDATE api_tokens SET expires_at/),
		)
		expect(Date.parse(lastUsed())).toBeGreaterThan(Date.parse(usedBefore))
	} finally {
		vi.useRealTimers()
	}
})

/** The headers every request of the CLI carries. */
const cliHeaders = {
	'user-agent': '@kodycodes/cli/1.2.3',
	'x-kody-client': 'cli',
	'x-kody-client-version': '1.2.3',
	'x-kody-client-platform': 'darwin/arm64/node24',
	'x-kody-client-built-at': '2026-01-01T00:00:00.000Z',
	'x-kody-client-install-id': '0b0e7a52-6c0f-4c7e-9d0a-3c5b8f1e2a44',
}

test.each([
	['a team member read', 9, 8, 'member', `/v1/orgs/teams?org=${teamSlug}`],
	['an owner read', 7, 6, 'owner', '/v1/orgs/teams'],
] as const)(
	'%s sent by the CLI goes from %i calls and %i waits to two of each, and records its client version once',
	async (_, calls, waits, person, path) => {
		const world = await createApiTokenPreflightWorld()
		const { token } = await world.mint(person)
		const read = () =>
			world.request('GET', path, { token, headers: cliHeaders })
		const versionWrites = (since: number) =>
			world.tracing.everything
				.slice(since)
				.filter((sql) => sql.includes('client_installs')).length

		startIsolate('one by one')
		await read()
		const before = await read()
		const writesOneByOne = versionWrites(0)
		startIsolate('batch')
		const sinceTheBatch = world.tracing.everything.length
		await warm(read)
		const after = [await read(), await read(), await read()]

		expect({ calls: before.trips.length, waits: before.waits }).toEqual({
			calls,
			waits,
		})
		for (const request of after) {
			expect(request.status).toBe(200)
			expect(request.body).toEqual(before.body)
			expect({
				calls: request.trips.length,
				waits: request.waits,
			}).toEqual({ calls: 2, waits: 2 })
			expect([...request.trips[0]!].sort()).toEqual(
				before.trips.slice(0, -1).flat().sort(),
			)
		}
		// The client version is recorded once a day per install, with or
		// without the batch: five requests with the batch add no write.
		expect(writesOneByOne).toBeGreaterThan(0)
		expect(versionWrites(sinceTheBatch)).toBe(0)
	},
)

/** State changes made while a read's body is on its way. */
const whileTheBodyArrives: Record<
	string,
	(world: World, token: { id: string }) => void
> = {
	'the personal workspace starts being deleted': (world) =>
		run(
			world,
			`UPDATE orgs SET deleting_at = ? WHERE id = ?`,
			now,
			world.people.member,
		),
	'the account starts being deleted': (world) =>
		run(
			world,
			`UPDATE users SET deleting_at = ? WHERE stable_user_id = ?`,
			now,
			world.people.member,
		),
	'the token is revoked': (world, token) =>
		run(
			world,
			`UPDATE api_tokens SET revoked_at = ? WHERE id = ?`,
			now,
			token.id,
		),
	'the member is removed from the team': (world) => {
		run(
			world,
			`UPDATE org_memberships SET deleted_at = ? WHERE org_id = ? AND user_id = ?`,
			now,
			world.teamOrgId,
			world.people.member,
		)
		world.bumpAccessEpoch()
	},
	'the team is suspended': (world) =>
		run(
			world,
			`UPDATE orgs SET suspended_at = ? WHERE id = ?`,
			now,
			world.teamOrgId,
		),
}

test.each(Object.keys(whileTheBodyArrives))(
	'when %s while a read sends its body slowly, the answer is the one the one-by-one checks give',
	async (change) => {
		replaceProxyOperation()
		async function slowBodyRead(checks: 'batch' | 'one by one') {
			const world = await createApiTokenPreflightWorld()
			world.grantOrgWide('member', 'org:execute')
			const token = await world.mint('member', { scopes: bodyScopes })
			const path = `${storageReadPath}?org=${teamSlug}`
			const options = { token: token.token, body: storageRead }
			startIsolate(checks)
			await warm(() => world.request('POST', path, options))
			// Sign-in and authorization have passed; the body has not arrived.
			const held = await world.hold('POST', path, options)
			whileTheBodyArrives[change]!(world, token)
			const response = await held.finish()
			return {
				beforeBody: held.trips,
				afterBody: response.trips,
				status: response.status,
				body: response.body,
			}
		}

		const batched = await slowBodyRead('batch')
		const oneByOne = await slowBodyRead('one by one')

		// The checks before the body came from the batch.
		expect(batched.beforeBody.map((trip) => trip.length)).toEqual([6])
		expect(oneByOne.beforeBody.every((trip) => trip.length === 1)).toBe(true)
		// The account check after the body is read from the database on both
		// paths, statement for statement, so it sees the change.
		expect(batched.afterBody).toEqual(oneByOne.afterBody)
		expect(batched.afterBody.flat()).toEqual([
			expect.stringMatching(/^SELECT deleting_at, stable_user_id/),
			expect.stringMatching(/^SELECT deleting_at, deleted_at FROM orgs/),
		])
		expect({ status: batched.status, body: batched.body }).toEqual({
			status: oneByOne.status,
			body: oneByOne.body,
		})
		if (change.includes('being deleted')) {
			expect(batched).toMatchObject({
				status: 409,
				body: { error: { code: 'account_deleting' } },
			})
		} else {
			expect(batched).toMatchObject({
				status: 200,
				body: { result: 'the operation ran' },
			})
		}
	},
)

test('a read with a body goes from seven waits to two: its sign-in and authorization from the batch, its account check from the database', async () => {
	const world = await createApiTokenPreflightWorld()
	replaceProxyOperation()
	world.grantOrgWide('member', 'org:execute')
	const { token } = await world.mint('member', { scopes: bodyScopes })
	const read = () =>
		world.request('POST', `${storageReadPath}?org=${teamSlug}`, {
			token,
			body: storageRead,
		})

	startIsolate('one by one')
	await read()
	const before = await read()
	startIsolate('batch')
	await warm(read)
	const after = await read()

	expect(after.body).toEqual(before.body)
	expect({ calls: before.trips.length, waits: before.waits }).toEqual({
		calls: 8,
		waits: 7,
	})
	// One batch of the six reads of sign-in and authorization, then the two
	// account reads side by side. The batch carries no account read.
	expect(after.trips.map((trip) => trip.length)).toEqual([6, 1, 1])
	expect(after.waits).toBe(2)
	expect([...after.trips[0]!].sort()).toEqual(
		before.trips.slice(0, 6).flat().sort(),
	)
	expect(after.trips.slice(1)).toEqual(before.trips.slice(6))
})

test('a batch that answers more than a quarter of a second after it was sent answers nothing, and none is sent for the next minute', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () => world.request('GET', teamList, { token })
	startIsolate('batch')
	await warm(read)
	const quick = await read()
	consoleWarn.mockImplementation(() => {})

	// The batch takes 300 ms to answer: too late for every check, the one
	// that asked as it was sent included.
	const traced = (world.env as { APP_DB: D1Database }).APP_DB
	;(world.env as { APP_DB: D1Database }).APP_DB = {
		prepare: traced.prepare.bind(traced),
		exec: traced.exec.bind(traced),
		async batch(statements: Array<D1PreparedStatement>) {
			const results = await traced.batch(statements)
			vi.setSystemTime(Date.now() + 300)
			return results
		},
	} as D1Database
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		const slow = await read()
		;(world.env as { APP_DB: D1Database }).APP_DB = traced
		const next = await read()
		vi.setSystemTime(Date.now() + 60_000)
		const afterAMinute = await read()

		for (const request of [slow, next, afterAMinute]) {
			expect(request.status).toBe(200)
			expect(request.body).toEqual(quick.body)
		}
		// The batch, then every check one by one, then the operation's read.
		expect(slow.trips.map((trip) => trip.length)).toEqual([
			8, 1, 1, 1, 1, 1, 1, 1, 1, 1,
		])
		expect(slow.trips.slice(1, -1).flat().sort()).toEqual(
			[...slow.trips[0]!].sort(),
		)
		// No batch: the statements the request sends without this module.
		expect(next.trips).toEqual(slow.trips.slice(1))
		// The statements stayed remembered, and the batch is sent again.
		expect(afterAMinute.trips).toEqual(quick.trips)
		expect(consoleWarn).toHaveBeenCalledWith(
			'api-token-preflight-batch-failed',
			'Error: batch answered after the answer window',
		)
	} finally {
		vi.useRealTimers()
	}
})

test('a batch that answers with something other than its results falls back to the one-by-one checks', async () => {
	const world = await createApiTokenPreflightWorld()
	startIsolate('batch')
	consoleWarn.mockImplementation(() => {})

	const traced = (world.env as { APP_DB: D1Database }).APP_DB
	// The last one has an entry per statement, none of them a result.
	const answers = [
		null,
		undefined,
		{ results: [] },
		[{}],
		'ok',
		(statements: Array<D1PreparedStatement>) => statements.map(() => ({})),
	]
	for (const answer of answers) {
		// A token each: after a failed batch none is sent for a while.
		const { token } = await world.mint('member')
		const read = () => world.request('GET', teamList, { token })
		;(world.env as { APP_DB: D1Database }).APP_DB = traced
		await warm(read)
		const batched = await read()
		;(world.env as { APP_DB: D1Database }).APP_DB = {
			prepare: traced.prepare.bind(traced),
			exec: traced.exec.bind(traced),
			async batch(statements: Array<D1PreparedStatement>) {
				await traced.batch(statements)
				return typeof answer === 'function' ? answer(statements) : answer
			},
		} as unknown as D1Database
		const fallback = await read()
		const warnings = consoleWarn.mock.calls.length
		const next = await read()

		expect(fallback.status).toBe(200)
		expect(fallback.body).toEqual(batched.body)
		expect(fallback.trips.map((trip) => trip.length)).toEqual([
			8, 1, 1, 1, 1, 1, 1, 1, 1, 1,
		])
		// Backed off: the next request sends no batch.
		expect(next.status).toBe(200)
		expect(next.trips).toEqual(fallback.trips.slice(1))
		expect(consoleWarn.mock.calls).toHaveLength(warnings)
	}
	expect(
		consoleWarn.mock.calls.filter(
			(call) =>
				call[0] === 'api-token-preflight-batch-failed' &&
				call[1] === 'Error: unexpected batch result',
		),
	).toHaveLength(answers.length)
})

test('a failed batch falls back to the one-by-one checks and still refuses a revoked token', async () => {
	const world = await createApiTokenPreflightWorld()
	const token = await world.mint('member')
	const read = () => world.request('GET', teamList, { token: token.token })
	startIsolate('batch')
	await warm(read)
	const batched = await read()
	consoleWarn.mockImplementation(() => {})

	world.tracing.failBatchesOfAtLeast = 2
	const fallback = await read()
	const next = await read()
	run(world, `UPDATE api_tokens SET revoked_at = ? WHERE id = ?`, now, token.id)
	const refused = await read()

	expect(fallback.status).toBe(200)
	expect(fallback.body).toEqual(batched.body)
	// The failed batch, then every statement on its own, as without the batch.
	expect(fallback.trips.map((trip) => trip.length)).toEqual([
		8, 1, 1, 1, 1, 1, 1, 1, 1, 1,
	])
	// The next request sends no batch.
	expect(next.status).toBe(200)
	expect(next.trips).toEqual(fallback.trips.slice(1))
	expect(refused).toMatchObject({
		status: 401,
		body: { error: { message: 'API token was revoked.' } },
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'api-token-preflight-batch-failed',
		'Error: D1_ERROR: injected batch failure',
	)
})

test('a new isolate sends the checks one by one until it has seen one allowed request', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () => world.request('GET', teamList, { token })
	startIsolate('batch')
	await warm(read)

	resetIsolateState()
	const waits = []
	for (let request = 0; request < 4; request++) waits.push((await read()).waits)

	// Statements remembered by the first request, then the batch.
	expect(waits).toEqual([8, 2, 2, 2])
})

test('twenty requests at once each send their own batch and all succeed', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () => world.request('GET', teamList, { token })
	startIsolate('batch')
	await warm(read)
	const single = await read()

	world.tracing.reset()
	const responses = await Promise.all(
		Array.from({ length: 20 }, () => world.call('GET', teamList, { token })),
	)

	expect(responses.map((response) => response.status)).toEqual(
		Array.from({ length: 20 }, () => 200),
	)
	expect(responses.map((response) => response.body)).toEqual(
		Array.from({ length: 20 }, () => single.body),
	)
	expect(world.tracing.trips.map((trip) => trip.length).sort()).toEqual(
		[
			...Array.from({ length: 20 }, () => 1),
			...Array.from({ length: 20 }, () => 8),
		].sort(),
	)
})
