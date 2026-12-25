import { resetIsolateState } from '@kody-internal/shared/isolate-state-test-support.ts'
import { afterEach, expect, test, vi } from 'vitest'
import { apiTokenOneBatchSigninFlagKey } from '#universal/feature-flags/registry.ts'
import * as apiContext from '#worker/open-api/context.ts'
import * as preflightModule from '#worker/open-api/api-token-preflight.ts'
import {
	apiTokenPreflightTeamSlug as teamSlug,
	createApiTokenPreflightWorld,
	type ApiTokenPreflightWorld,
} from '#worker/test-support/api-token-preflight.ts'
import { consoleWarn } from '#worker/test-support/console-spies.ts'

afterEach(() => {
	vi.restoreAllMocks()
	resetIsolateState()
})

type World = ApiTokenPreflightWorld
type Person = keyof World['people']

/**
 * Set the flag's global row and start a new isolate: the flag and every
 * remembered statement are forgotten, then one request loads the flag.
 */
async function startIsolate(world: World, flag: 'on' | 'off' | 'absent') {
	world.sqlite
		.prepare(`DELETE FROM feature_flags WHERE key = ?`)
		.run(apiTokenOneBatchSigninFlagKey)
	if (flag !== 'absent') {
		world.sqlite
			.prepare(`INSERT INTO feature_flags (key, enabled) VALUES (?, ?)`)
			.run(apiTokenOneBatchSigninFlagKey, flag === 'on' ? 1 : 0)
	}
	resetIsolateState()
	// The first request of an isolate only starts the flag read.
	const primer = (world.primer ??= (await world.mint('stranger')).token)
	await world.request('GET', '/v1/me', { token: primer })
}

/** Requests until the checks' statements are remembered and sent ahead. */
async function warm(call: () => ReturnType<World['request']>) {
	// First use of a token writes its last-used time during sign-in, so that
	// request remembers sign-in only; the second remembers the rest.
	await call()
	await call()
}

const now = '2026-06-01T00:00:00.000Z'

test('a team member read waits on the database twice instead of eight times', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () =>
		world.request('GET', `/v1/orgs/teams?org=${teamSlug}`, { token })

	await startIsolate(world, 'absent')
	await read()
	const before = await read()
	await startIsolate(world, 'on')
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

		await startIsolate(world, 'absent')
		await read()
		const before = await read()
		await startIsolate(world, 'on')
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

	await startIsolate(world, 'absent')
	await write()
	const before = await write()
	await startIsolate(world, 'on')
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

test('with the flag off or absent the request sends exactly the statements it sends without this module', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () =>
		world.request('GET', `/v1/orgs/teams?org=${teamSlug}`, { token })

	const begin = vi.spyOn(preflightModule, 'beginApiTokenPreflight')
	begin.mockReturnValue(null)
	await startIsolate(world, 'absent')
	await read()
	const without = await read()
	begin.mockRestore()

	for (const flag of ['absent', 'off'] as const) {
		const seen = world.tracing.everything.length
		await startIsolate(world, flag)
		await read()
		const first = await read()
		const second = await read()

		expect(first.trips).toEqual(without.trips)
		expect(second.trips).toEqual(without.trips)
		expect(second.body).toEqual(without.body)
		expect(second.serverTiming).not.toContain('preflight_batch')
		// The one statement this module adds is the flag read: once per
		// isolate and half minute, beside a request, never awaited by it.
		expect(
			world.tracing.everything
				.slice(seen)
				.filter((sql) => sql.includes('feature_flag')),
		).toHaveLength(1)
	}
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
		await startIsolate(world, 'on')
		for (const call of calls) {
			await warm(() => world.request(call.method, call.path, call))
		}

		changes[change]!(world)

		// The batch first: it asks what the state before the change taught it.
		const batched: Array<Awaited<ReturnType<typeof observe>>> = []
		for (const call of calls) {
			batched.push(await observe(world, call, takeIdentity))
		}
		await startIsolate(world, 'off')
		const mismatches: Array<unknown> = []
		let batches = 0
		for (const [index, call] of calls.entries()) {
			const oneByOne = await observe(world, call, takeIdentity)
			const { batched: usedBatch, ...withBatch } = batched[index]!
			const { batched: unexpectedBatch, ...withoutBatch } = oneByOne
			if (unexpectedBatch)
				mismatches.push({ call: call.label, batchedWithFlagOff: true })
			if (usedBatch) batches++
			try {
				expect(withBatch).toEqual(withoutBatch)
			} catch {
				mismatches.push({ call: call.label, withBatch, withoutBatch })
			}
		}
		expect(mismatches).toEqual([])
		// The comparison means something only if the batch path ran.
		expect(batches).toBeGreaterThan(calls.length / 4)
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
	await startIsolate(world, 'on')
	await warm(read)
	const allowed = await read()
	expect(allowed.status).toBe(200)
	expect(allowed.waits).toBe(2)

	input.change(world, token)
	const refused = await read()
	// The refusal came from rows the batch read on this request.
	expect(refused.trips[0]!.length).toBeGreaterThan(1)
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
	await startIsolate(world, 'on')
	await warm(read)
	expect(await read()).toMatchObject({ status: 200, waits: 2 })

	run(world, `UPDATE grants SET deleted_at = ? WHERE id = ?`, now, grantId)
	world.bumpAccessEpoch()
	const refused = await read()

	expect(refused.trips[0]!.length).toBeGreaterThan(1)
	expect(refused).toMatchObject({
		status: 403,
		body: { error: { code: 'insufficient_scope' } },
	})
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

test('a failed batch falls back to the one-by-one checks and still refuses a revoked token', async () => {
	const world = await createApiTokenPreflightWorld()
	const token = await world.mint('member')
	const read = () => world.request('GET', teamList, { token: token.token })
	await startIsolate(world, 'on')
	await warm(read)
	const batched = await read()
	consoleWarn.mockImplementation(() => {})

	world.tracing.failBatchesOfAtLeast = 2
	const fallback = await read()
	run(world, `UPDATE api_tokens SET revoked_at = ? WHERE id = ?`, now, token.id)
	const refused = await read()

	expect(fallback.status).toBe(200)
	expect(fallback.body).toEqual(batched.body)
	// The failed batch, then every statement on its own, as without the flag.
	expect(fallback.trips.map((trip) => trip.length)).toEqual([
		8, 1, 1, 1, 1, 1, 1, 1, 1, 1,
	])
	expect(refused).toMatchObject({
		status: 401,
		body: { error: { message: 'API token was revoked.' } },
	})
	expect(consoleWarn).toHaveBeenCalledWith(
		'api-token-preflight-batch-failed',
		'Error: D1_ERROR: injected batch failure',
	)
})

test('a new isolate sends the checks one by one until it has read the flag and seen one allowed request', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () => world.request('GET', teamList, { token })
	await startIsolate(world, 'on')
	await warm(read)

	resetIsolateState()
	const waits = []
	for (let request = 0; request < 4; request++) waits.push((await read()).waits)

	// Flag unknown, then statements remembered, then the batch.
	expect(waits).toEqual([8, 8, 2, 2])
})

test('twenty requests at once each send their own batch and all succeed', async () => {
	const world = await createApiTokenPreflightWorld()
	const { token } = await world.mint('member')
	const read = () => world.request('GET', teamList, { token })
	await startIsolate(world, 'on')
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

test('a user override turns the batch on for that person only, and a global off row turns it off for everyone', async () => {
	const world = await createApiTokenPreflightWorld()
	const member = await world.mint('member')
	const owner = await world.mint('owner')
	const memberRead = () =>
		world.request('GET', teamList, { token: member.token })
	const ownerRead = () => world.request('GET', teamList, { token: owner.token })
	world.sqlite
		.prepare(
			`INSERT INTO feature_flag_user_overrides (flag_key, user_id, enabled)
			 SELECT ?, id, 1 FROM users WHERE stable_user_id = ?`,
		)
		.run(apiTokenOneBatchSigninFlagKey, world.people.member)

	await startIsolate(world, 'absent')
	await warm(memberRead)
	await warm(ownerRead)
	expect((await memberRead()).waits).toBe(2)
	expect((await ownerRead()).waits).toBe(6)

	await startIsolate(world, 'off')
	await warm(memberRead)
	expect((await memberRead()).waits).toBe(8)
})

test('an isolate that sat idle past the flag interval does not use the flag value it had', async () => {
	const world = await createApiTokenPreflightWorld()
	const member = await world.mint('member')
	const read = () => world.request('GET', teamList, { token: member.token })
	await startIsolate(world, 'on')
	await warm(read)
	expect((await read()).waits).toBe(2)

	// The flag is turned off while the isolate is idle, and the isolate's
	// next flag read is still in flight when the following request arrives.
	world.sqlite
		.prepare(`UPDATE feature_flags SET enabled = 0 WHERE key = ?`)
		.run(apiTokenOneBatchSigninFlagKey)
	let answerFlagRead = () => {}
	const flagReadAnswered = new Promise<void>((resolve) => {
		answerFlagRead = resolve
	})
	const traced = (world.env as { APP_DB: D1Database }).APP_DB
	;(world.env as { APP_DB: D1Database }).APP_DB = {
		batch: traced.batch.bind(traced),
		exec: traced.exec.bind(traced),
		prepare(sql: string) {
			if (!sql.includes('feature_flags f')) return traced.prepare(sql)
			const slow = {
				bind: () => slow,
				all: () => flagReadAnswered.then(() => ({ results: [] })),
			}
			return slow as unknown as D1PreparedStatement
		},
	} as D1Database
	vi.useFakeTimers({ toFake: ['Date'] })
	try {
		vi.setSystemTime(Date.now() + 5 * 60_000)
		// This request starts the flag read and stays open until it answers.
		const first = read()
		await new Promise((resolve) => setTimeout(resolve, 100))
		const second = await read()
		expect(second.status).toBe(200)
		expect(second.trips.every((trip) => trip.length === 1)).toBe(true)
		expect(second.waits).toBe(8)
		answerFlagRead()
		expect((await first).status).toBe(200)
	} finally {
		answerFlagRead()
		vi.useRealTimers()
	}
})

test('the flag read uses indexes on every table', async () => {
	const world = await createApiTokenPreflightWorld()
	const statements: Array<string> = []
	const prepare = world.db.prepare.bind(world.db)
	;(world.env as { APP_DB: D1Database }).APP_DB = {
		...world.db,
		prepare(sql: string) {
			statements.push(sql)
			return prepare(sql)
		},
	} as D1Database
	await startIsolate(world, 'on')
	const flagRead = statements.find((sql) => sql.includes('feature_flags f'))!

	const plan = world.sqlite
		.prepare(`EXPLAIN QUERY PLAN ${flagRead}`)
		.all(apiTokenOneBatchSigninFlagKey, apiTokenOneBatchSigninFlagKey, 2000)
		.map((row) => (row as { detail: string }).detail)

	// The only scan is over the handful of override rows the subquery found.
	expect(plan.filter((detail) => /^(SCAN|SEARCH)/.test(detail))).toEqual([
		'SEARCH f USING INDEX sqlite_autoindex_feature_flags_1 (key=?)',
		'SEARCH o USING INDEX sqlite_autoindex_feature_flag_user_overrides_1 (flag_key=?)',
		'SEARCH u USING INTEGER PRIMARY KEY (rowid=?)',
		'SEARCH t USING INDEX api_tokens_user_created_idx (user_id=?)',
		'SCAN (subquery-2)',
	])
})
