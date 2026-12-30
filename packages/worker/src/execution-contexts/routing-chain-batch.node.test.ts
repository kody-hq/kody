/**
 * Routing a chain loads every context row and its execute access in a
 * constant number of D1 round trips, not one row read plus one access batch
 * per context (Sentry KODY-HZ), with the same order and skip reasons, and
 * reloads the rest only after an attempt that waited (Sentry KODY-J2).
 */
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ecpDefaultAcceptWindowMs } from '@kody-internal/shared/execution-context-protocol/index.ts'
import { applyAllMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createCountingD1 } from '#worker/test-support/counting-d1.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { ecpSandboxFeature } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { setFeatureFlagGlobalState } from '#worker/feature-flags/service.ts'
import { hostCommandSandbox, routeExecute } from './routing.ts'
import { writeChain } from './store.ts'

const orgId = 'org_acme'
const foreignOrgId = 'org_home'
const operator = 'user_operator'
const member = 'user_member'
const now = '2026-11-06T00:00:00.000Z'
const past = '2020-01-01T00:00:00.000Z'

// Chain loads go stale by age, so a slow test run must not cross that line.
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
	vi.useRealTimers()
})

function setup() {
	const sqlite = new DatabaseSync(':memory:', {
		enableForeignKeyConstraints: false,
	})
	applyAllMigrations(sqlite, new URL('../../migrations/', import.meta.url))
	sqlite.exec(`
		INSERT INTO users (username,email,password_hash,stable_user_id) VALUES ('operator','operator@example.com','unused','${operator}');
 INSERT INTO orgs (id, slug, access_epoch, created_at, updated_at)
			VALUES ('${orgId}', 'acme', 0, '${now}', '${now}'),
			       ('${foreignOrgId}', 'home', 0, '${now}', '${now}');
		INSERT INTO org_memberships (org_id, user_id, role, created_at)
			VALUES ('${orgId}', '${operator}', 'member', '${now}'),
			       ('${orgId}', '${member}', 'member', '${now}'),
			       ('${foreignOrgId}', '${operator}', 'owner', '${now}');
		INSERT INTO teams (id, org_id, slug, name, created_at, updated_at)
			VALUES ('team_core', '${orgId}', 'core', 'Core', '${now}', '${now}');
		INSERT INTO team_members (team_id, user_id, created_at)
			VALUES ('team_core', '${member}', '${now}');
	`)
	const counting = createCountingD1(createD1FromSqlite(sqlite))
	const env = { APP_DB: counting.db } as unknown as Env
	return { sqlite, counting, env }
}

function insertContext(
	sqlite: DatabaseSync,
	input: {
		id: string
		org?: string
		revokedAt?: string
		pausedAt?: string
	},
) {
	sqlite
		.prepare(
			`INSERT INTO execution_contexts (id, org_id, operator_user_id, all_members, name,
				public_key_jwk, thumbprint, created_at, revoked_at, paused_at)
			 VALUES (?, ?, ?, 0, ?, '{}', ?, ?, ?, ?)`,
		)
		.run(
			input.id,
			input.org ?? orgId,
			operator,
			input.id,
			`thumb_${input.id}`,
			now,
			input.revokedAt ?? null,
			input.pausedAt ?? null,
		)
}

function grant(
	sqlite: DatabaseSync,
	input: {
		contextId: string
		subjectType: 'user' | 'team'
		subjectId: string
		expiresAt?: string
	},
) {
	sqlite
		.prepare(
			`INSERT INTO grants (id, org_id, resource_type, resource_id, subject_type,
				subject_id, preset, created_by_user_id, created_at, updated_at, expires_at)
			 VALUES (?, ?, 'execution_context', ?, ?, ?, 'use', ?, ?, ?, ?)`,
		)
		.run(
			`grant_${input.contextId}`,
			orgId,
			input.contextId,
			input.subjectType,
			input.subjectId,
			operator,
			now,
			now,
			input.expiresAt ?? null,
		)
}

function optIn(sqlite: DatabaseSync, contextId: string, userId = member) {
	sqlite
		.prepare(
			`INSERT INTO execution_context_opt_ins (context_id, user_id, org_id, created_at)
			 VALUES (?, ?, ?, ?)`,
		)
		.run(contextId, userId, orgId, now)
}

function setChain(
	sqlite: DatabaseSync,
	userId: string,
	contextIds: Array<string | null>,
) {
	sqlite
		.prepare(
			`INSERT INTO execution_context_chains (org_id, user_id, strict, version, updated_at, updated_by_kind)
			 VALUES (?, ?, 0, 1, ?, 'user')`,
		)
		.run(orgId, userId, now)
	contextIds.forEach((contextId, position) => {
		sqlite
			.prepare(
				`INSERT INTO execution_context_chain_entries (org_id, user_id, position, context_id)
				 VALUES (?, ?, ?, ?)`,
			)
			.run(orgId, userId, position, contextId)
	})
}

function route(env: Env, userId: string) {
	return routeExecute({
		env,
		request: {
			userId,
			handle: userId,
			orgId,
			orgSlug: 'acme',
			scopes: null,
			credentialKind: 'session',
		},
		args: {},
		runId: 'run_1',
		runRecord: null,
		// No code: every usable context is skipped right before dispatch.
		code: null,
		params: {},
		credentials: null,
		apiUrl: 'https://kody.test',
		waitMs: 0,
	})
}

function isContextRowRead(sql: string) {
	return sql.includes('FROM execution_contexts WHERE id')
}

function isAttachmentRead(sql: string) {
	return sql.includes('FROM execution_context_org_attachments')
}

test('a chain keeps its order and every skip reason while loading contexts in one pass', async () => {
	const { sqlite, counting, env } = setup()
	insertContext(sqlite, { id: 'ec_revoked', revokedAt: now })
	grant(sqlite, {
		contextId: 'ec_revoked',
		subjectType: 'user',
		subjectId: member,
	})
	optIn(sqlite, 'ec_revoked')
	insertContext(sqlite, { id: 'ec_paused', pausedAt: now })
	grant(sqlite, {
		contextId: 'ec_paused',
		subjectType: 'user',
		subjectId: member,
	})
	optIn(sqlite, 'ec_paused')
	insertContext(sqlite, { id: 'ec_expired' })
	grant(sqlite, {
		contextId: 'ec_expired',
		subjectType: 'user',
		subjectId: member,
		expiresAt: past,
	})
	optIn(sqlite, 'ec_expired')
	insertContext(sqlite, { id: 'ec_not_opted_in' })
	grant(sqlite, {
		contextId: 'ec_not_opted_in',
		subjectType: 'user',
		subjectId: member,
	})
	insertContext(sqlite, { id: 'ec_unattached', org: foreignOrgId })
	insertContext(sqlite, { id: 'ec_team' })
	grant(sqlite, {
		contextId: 'ec_team',
		subjectType: 'team',
		subjectId: 'team_core',
	})
	optIn(sqlite, 'ec_team')
	insertContext(sqlite, { id: 'ec_attached', org: foreignOrgId })
	sqlite
		.prepare(
			`INSERT INTO execution_context_org_attachments (context_id, org_id, attached_by_user_id, all_members, created_at)
			 VALUES ('ec_attached', ?, ?, 1, ?)`,
		)
		.run(orgId, operator, now)
	optIn(sqlite, 'ec_attached')
	setChain(sqlite, member, [
		'ec_gone',
		'ec_revoked',
		'ec_paused',
		'ec_expired',
		'ec_not_opted_in',
		'ec_unattached',
		'ec_team',
		'ec_attached',
		null,
	])

	const outcome = await route(env, member)

	expect(outcome.kind).toBe('cloud')
	expect(
		outcome.metadata?.attempts.map(({ target, outcome, reason }) => ({
			target,
			outcome,
			reason,
		})),
	).toEqual([
		{ target: 'ec_gone', outcome: 'skipped', reason: 'gone' },
		{ target: 'ec_revoked', outcome: 'skipped', reason: 'revoked' },
		{ target: 'ec_paused', outcome: 'paused', reason: undefined },
		{ target: 'ec_expired', outcome: 'skipped', reason: 'not_granted' },
		{ target: 'ec_not_opted_in', outcome: 'skipped', reason: 'not_opted_in' },
		{ target: 'ec_unattached', outcome: 'skipped', reason: 'not_attached' },
		{ target: 'ec_team', outcome: 'skipped', reason: 'invoke_not_supported' },
		{
			target: 'ec_attached',
			outcome: 'skipped',
			reason: 'invoke_not_supported',
		},
	])
	expect(counting.statements.filter(isContextRowRead)).toHaveLength(1)
	expect(
		counting.statements.filter(
			(sql) => isAttachmentRead(sql) && sql.includes('context_id IN ('),
		),
	).toHaveLength(1)
	expect(
		counting.statements.filter(
			(sql) => isAttachmentRead(sql) && sql.includes('context_id = ?'),
		),
	).toHaveLength(0)
})

test('a chain of three contexts costs the same D1 round trips and statements as a chain of one', async () => {
	const statementsFor = async (contextIds: Array<string>) => {
		const { sqlite, counting, env } = setup()
		for (const id of contextIds) insertContext(sqlite, { id })
		setChain(sqlite, operator, [...contextIds, null])
		const outcome = await route(env, operator)
		expect(outcome.kind).toBe('cloud')
		expect(outcome.metadata?.attempts.map((a) => a.target)).toEqual(contextIds)
		return { statements: counting.statements, roundTrips: counting.roundTrips }
	}

	const one = await statementsFor(['ec_a'])
	const { statements: three, roundTrips } = await statementsFor([
		'ec_a',
		'ec_b',
		'ec_c',
	])

	expect(roundTrips).toBe(one.roundTrips)
	expect(three).toHaveLength(one.statements.length)
	expect(three.filter(isContextRowRead)).toHaveLength(1)
	expect(three.filter(isAttachmentRead)).toHaveLength(1)
})

function routeWithSessions(
	env: Env,
	dispatch: (ecid: string) => Promise<{ outcome: string }>,
	routing?: Pick<
		Parameters<typeof routeExecute>[0],
		'args' | 'publishBuild' | 'assertCanDispatch'
	>,
) {
	const sessions = {
		idFromName: (ecid: string) => ecid,
		get: (ecid: string) => ({ dispatch: () => dispatch(ecid) }),
	}
	return routeExecute({
		env: { ...env, EXECUTION_CONTEXT_SESSION: sessions } as unknown as Env,
		request: {
			userId: operator,
			handle: operator,
			orgId,
			orgSlug: 'acme',
			scopes: null,
			credentialKind: 'session',
		},
		args: {},
		runId: 'run_1',
		runRecord: null,
		code: routing?.publishBuild ? null : 'export default async () => 1',
		params: {},
		credentials: null,
		apiUrl: 'https://kody.test',
		waitMs: 0,
		...routing,
	})
}

test('an old publish daemon is skipped on a chain and refused when pinned', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_old' })
	sqlite
		.prepare('UPDATE execution_contexts SET capabilities_json = ? WHERE id = ?')
		.run(JSON.stringify({ features: ['publish-build'] }), 'ec_old')
	setChain(sqlite, operator, ['ec_old', null])
	const dispatch = vi.fn(async () => ({ outcome: 'offline' }))
	const loadSource = vi.fn(async () => {
		throw new Error('old contexts must not load the plan')
	})
	const publishBuild = {
		loadSource,
		limits: { timeoutMs: 60_000, memoryMb: 512 },
	}

	await expect(
		routeWithSessions(env, dispatch, { args: {}, publishBuild }),
	).resolves.toMatchObject({
		kind: 'cloud',
		metadata: {
			attempts: [{ name: 'ec_old', reason: 'publish_build_unsupported' }],
		},
	})
	await expect(
		routeWithSessions(env, dispatch, {
			args: { context: 'ec_old' },
			publishBuild,
		}),
	).rejects.toThrow(/update the Kody CLI on this context/)
	expect(dispatch).not.toHaveBeenCalled()
	expect(loadSource).not.toHaveBeenCalled()
})

test('direct offer uses ecpDefaultAcceptWindowMs for acceptBy', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_a' })
	setChain(sqlite, operator, ['ec_a'])
	const fixedNow = Date.parse(now)
	vi.setSystemTime(fixedNow)
	const dispatch = vi.fn(async () => ({
		outcome: 'offline' as const,
	}))
	const sessions = {
		idFromName: (ecid: string) => ecid,
		get: () => ({ dispatch }),
	}

	const outcome = await routeExecute({
		env: { ...env, EXECUTION_CONTEXT_SESSION: sessions } as unknown as Env,
		request: {
			userId: operator,
			handle: operator,
			orgId,
			orgSlug: 'acme',
			scopes: null,
			credentialKind: 'session',
		},
		args: {},
		runId: 'run_direct_accept_window',
		runRecord: null,
		code: 'export default async () => 1',
		params: {},
		credentials: null,
		apiUrl: 'https://kody.test',
		waitMs: 60_000,
	})

	expect(outcome.kind).toBe('cloud')
	expect(dispatch).toHaveBeenCalledWith(
		expect.objectContaining({
			request: expect.objectContaining({
				runId: 'run_direct_accept_window',
				acceptBy: fixedNow + ecpDefaultAcceptWindowMs,
			}),
		}),
	)
})

test('contexts that answer offline at once share one chain load (Sentry KODY-J2)', async () => {
	const { sqlite, counting, env } = setup()
	for (const id of ['ec_a', 'ec_b', 'ec_c']) insertContext(sqlite, { id })
	setChain(sqlite, operator, ['ec_a', 'ec_b', 'ec_c', null])
	const dispatched: Array<string> = []

	const outcome = await routeWithSessions(env, async (ecid) => {
		dispatched.push(ecid)
		return { outcome: 'offline' }
	})

	expect(dispatched).toEqual(['ec_a', 'ec_b', 'ec_c'])
	expect(outcome.kind).toBe('cloud')
	expect(outcome.metadata?.attempts.map((a) => a.outcome)).toEqual([
		'offline',
		'offline',
		'offline',
	])
	expect(counting.statements.filter(isContextRowRead)).toHaveLength(1)
	expect(counting.statements.filter(isAttachmentRead)).toHaveLength(1)
})

test('a context paused while an earlier attempt waited is skipped as paused', async () => {
	const { sqlite, counting, env } = setup()
	insertContext(sqlite, { id: 'ec_a' })
	insertContext(sqlite, { id: 'ec_b' })
	setChain(sqlite, operator, ['ec_a', 'ec_b', null])
	const dispatched: Array<string> = []
	const outcome = await routeWithSessions(env, async (ecid) => {
		dispatched.push(ecid)
		sqlite
			.prepare(`UPDATE execution_contexts SET paused_at = ? WHERE id = ?`)
			.run(now, 'ec_b')
		// The context took the offer and never answered it.
		vi.advanceTimersByTime(10_000)
		return { outcome: 'timeout' }
	})

	expect(dispatched).toEqual(['ec_a'])
	expect(outcome.kind).toBe('cloud')
	expect(
		outcome.metadata?.attempts.map(({ target, outcome }) => ({
			target,
			outcome,
		})),
	).toEqual([
		{ target: 'ec_a', outcome: 'timeout' },
		{ target: 'ec_b', outcome: 'paused' },
	])
	expect(counting.statements.filter(isContextRowRead)).toHaveLength(2)
})

test('a run routed right after the chain is replaced with cloud follows the new chain', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_a' })
	setChain(sqlite, operator, ['ec_a'])
	const dispatched: Array<string> = []
	const dispatch = async (ecid: string) => {
		dispatched.push(ecid)
		return { outcome: 'offline' }
	}

	await routeWithSessions(env, dispatch)
	expect(dispatched).toEqual(['ec_a'])

	await writeChain(env.APP_DB, {
		orgId,
		userId: operator,
		entries: [{ kind: 'cloud' }],
		expectedVersion: 1,
		updatedBy: { kind: 'agent', label: null },
		now,
	})
	const outcome = await routeWithSessions(env, dispatch)

	expect(dispatched).toEqual(['ec_a'])
	expect(outcome.kind).toBe('cloud')
	expect(outcome.metadata).toBeNull()
})

test('a caller that gives up on a context run settles only after the context dropped it', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_a' })
	setChain(sqlite, operator, ['ec_a'])
	let endRun: (value: unknown) => void = () => {}
	const result = new Promise((resolve) => (endRun = resolve))
	let finishCancel: () => void = () => {}
	const cancel = vi.fn(
		(input: { reason: string }) =>
			new Promise<{ cancelled: boolean }>((resolve) => {
				endRun({ state: 'cancelled', reason: input.reason })
				finishCancel = () => resolve({ cancelled: true })
			}),
	)
	const awaitResult = vi.fn(() => result)
	const sessions = {
		idFromName: (ecid: string) => ecid,
		get: () => ({
			dispatch: async () => ({ outcome: 'committed' }),
			awaitResult,
			cancel,
		}),
	}
	const caller = new AbortController()
	let settled = false
	const routing = routeExecute({
		env: { ...env, EXECUTION_CONTEXT_SESSION: sessions } as unknown as Env,
		request: {
			userId: operator,
			handle: operator,
			orgId,
			orgSlug: 'acme',
			scopes: null,
			credentialKind: 'session',
		},
		args: {},
		runId: 'run_1',
		runRecord: null,
		code: 'export default async () => 1',
		params: {},
		credentials: null,
		apiUrl: 'https://kody.test',
		waitMs: 60_000,
		signal: caller.signal,
	}).finally(() => (settled = true))
	await vi.waitFor(() => expect(awaitResult).toHaveBeenCalledTimes(1))
	caller.abort(new Error('deadline'))
	await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1))
	await new Promise((resolve) => setTimeout(resolve, 0))
	expect(settled).toBe(false)

	finishCancel()
	const outcome = await routing
	expect(cancel).toHaveBeenCalledWith({
		runId: 'run_1',
		reason: 'caller_cancelled',
	})
	expect(outcome.kind).toBe('ran')
})

test('named commands without shell access and queued work use current policy, preserving stricter requests', async () => {
	const { sqlite, env } = setup()
	const db = env.APP_DB
	const row = {
		operator_user_id: operator,
		capabilities_json: JSON.stringify({ features: [ecpSandboxFeature] }),
	} as Parameters<typeof hostCommandSandbox>[1]
	const request = { orgId, userId: member }
	expect(await hostCommandSandbox(db, row, request)).toBe('off')
	expect(await hostCommandSandbox(db, row, request, true)).toBe('required')
	await setFeatureFlagGlobalState(db, {
		key: 'build-providers',
		enabled: true,
		updatedBy: 1,
		rolloutPercent: null,
	})
	expect(await hostCommandSandbox(db, row, request)).toBe('required')
	expect(await hostCommandSandbox(db, row, { orgId, userId: operator })).toBe(
		'required',
	)
	sqlite
		.prepare('UPDATE users SET personal_org_id=? WHERE stable_user_id=?')
		.run(foreignOrgId, operator)
	expect(
		await hostCommandSandbox(db, row, {
			orgId: foreignOrgId,
			userId: operator,
		}),
	).toBe('off')
	row.capabilities_json = '{}'
	expect(await hostCommandSandbox(db, row, request)).toBe('outdated')
	sqlite
		.prepare('UPDATE users SET deleted_at=? WHERE stable_user_id=?')
		.run(now, operator)
	await expect(hostCommandSandbox(db, row, request)).rejects.toThrow(
		/active user/,
	)
})

test('routeExecute notifies onRoutingUpdate when a machine takes a run and again if it moves to cloud', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_alpha' })
	setChain(sqlite, operator, ['ec_alpha', null])
	let settleRun: (value: unknown) => void = () => {}
	const awaitPromise = new Promise((resolve) => (settleRun = resolve))
	const awaitResult = vi.fn(() => awaitPromise)
	const updates: Array<{
		id: string | null
		name: string | null
		fellBackToCloud: boolean
		outcomes: Array<string>
	}> = []
	const sessions = {
		idFromName: (ecid: string) => ecid,
		get: () => ({
			dispatch: async () => ({ outcome: 'committed' }),
			awaitResult,
			recordLostRun: async () => ({ recorded: true }),
		}),
	}
	const routing = routeExecute({
		env: { ...env, EXECUTION_CONTEXT_SESSION: sessions } as unknown as Env,
		request: {
			userId: operator,
			handle: operator,
			orgId,
			orgSlug: 'acme',
			scopes: null,
			credentialKind: 'session',
		},
		args: {},
		runId: 'run_live_update',
		runRecord: null,
		code: 'export default async () => 1',
		params: {},
		credentials: null,
		apiUrl: 'https://kody.test',
		waitMs: 60_000,
		onRoutingUpdate: (metadata) => {
			updates.push({
				id: metadata.id,
				name: metadata.name,
				fellBackToCloud: metadata.fellBackToCloud,
				outcomes: metadata.attempts.map((a) => a.outcome),
			})
		},
	})
	await vi.waitFor(() => expect(awaitResult).toHaveBeenCalledTimes(1))
	// Machine took the run; the running record must already know before awaitResult settles.
	expect(updates).toEqual([
		{
			id: 'ec_alpha',
			name: 'ec_alpha',
			fellBackToCloud: false,
			outcomes: ['ran'],
		},
	])

	// Context drops the run unstarted; routing moves to Kody cloud and updates again.
	settleRun({ state: 'lost', mayHaveStarted: false })
	const outcome = await routing
	expect(outcome.kind).toBe('cloud')
	expect(updates).toEqual([
		{
			id: 'ec_alpha',
			name: 'ec_alpha',
			fellBackToCloud: false,
			outcomes: ['ran'],
		},
		{
			id: 'ec_alpha',
			name: 'ec_alpha',
			fellBackToCloud: true,
			outcomes: ['lost'],
		},
	])
})

test('routeExecute notifies onRoutingUpdate when a run is queued on an offline context', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_alpha' })
	const updates: Array<{
		id: string | null
		name: string | null
		fellBackToCloud: boolean
		outcomes: Array<string>
	}> = []
	const sessions = {
		idFromName: (ecid: string) => ecid,
		get: () => ({
			dispatch: async () => ({ outcome: 'offline' }),
			enqueue: async () => ({ queued: true }),
		}),
	}
	const outcome = await routeExecute({
		env: { ...env, EXECUTION_CONTEXT_SESSION: sessions } as unknown as Env,
		request: {
			userId: operator,
			handle: operator,
			orgId,
			orgSlug: 'acme',
			scopes: null,
			credentialKind: 'session',
		},
		args: { context: 'ec_alpha' },
		runId: 'run_queued_update',
		runRecord: null,
		code: 'export default async () => 1',
		params: {},
		credentials: null,
		apiUrl: 'https://kody.test',
		waitMs: 60_000,
		queue: { expiresAt: Date.now() + 60_000 },
		onRoutingUpdate: (metadata) => {
			updates.push({
				id: metadata.id,
				name: metadata.name,
				fellBackToCloud: metadata.fellBackToCloud,
				outcomes: metadata.attempts.map((a) => a.outcome),
			})
		},
	})
	expect(outcome.kind).toBe('queued')
	expect(updates).toEqual([
		{
			id: 'ec_alpha',
			name: 'ec_alpha',
			fellBackToCloud: false,
			outcomes: ['offline', 'queued'],
		},
	])
})

test('routeExecute reports lost outcome and later attempts when fallback after an unstarted loss is exhausted', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_alpha' })
	insertContext(sqlite, { id: 'ec_beta' })
	setChain(sqlite, operator, ['ec_alpha', 'ec_beta'])
	const sessions = {
		idFromName: (ecid: string) => ecid,
		get: (ecid: string) =>
			ecid === 'ec_alpha'
				? {
						dispatch: async () => ({ outcome: 'committed' }),
						awaitResult: async () => ({ state: 'lost', mayHaveStarted: false }),
						recordLostRun: async () => {},
					}
				: {
						dispatch: async () => ({ outcome: 'offline' }),
					},
	}
	const outcome = await routeExecute({
		env: { ...env, EXECUTION_CONTEXT_SESSION: sessions } as unknown as Env,
		request: {
			userId: operator,
			handle: operator,
			orgId,
			orgSlug: 'acme',
			scopes: null,
			credentialKind: 'session',
		},
		args: { chain: ['ec_alpha', 'ec_beta'] },
		runId: 'run_lost_exhausted',
		runRecord: null,
		code: 'export default async () => 1',
		params: {},
		credentials: null,
		apiUrl: 'https://kody.test',
		waitMs: 60_000,
	})
	expect(outcome.kind).toBe('ran')
	if (outcome.kind !== 'ran') return
	expect(outcome.metadata.attempts).toEqual([
		{ target: 'ec_alpha', name: 'ec_alpha', outcome: 'lost' },
		{ target: 'ec_beta', name: 'ec_beta', outcome: 'offline' },
	])
})

test('a restricted payload is reauthorized before each execution context offer', async () => {
	const { sqlite, env } = setup()
	insertContext(sqlite, { id: 'ec_a' })
	insertContext(sqlite, { id: 'ec_b' })
	setChain(sqlite, operator, ['ec_a', 'ec_b', null])
	const offered: Array<string> = []
	await expect(
		routeWithSessions(
			env,
			async (ecid) => {
				offered.push(ecid)
				return { outcome: 'offline' }
			},
			{
				args: {},
				assertCanDispatch: async () => {
					if (offered.length > 0) throw new Error('Access revoked')
				},
			},
		),
	).rejects.toThrow('Access revoked')
	expect(offered).toEqual(['ec_a'])
})
