import {
	apiTokenLifetimeAliases,
	mintApiToken,
	type ApiTokenOrgBinding,
} from '#worker/api-tokens/service.ts'
import { createOrganization } from '#worker/orgs/create-organization.ts'
import { provisionPersonalOrg } from '#worker/orgs/provision.ts'
import { createTestOrgAuditWriter } from './create-audit-db.ts'
import { handleOpenApiRequest } from '#worker/open-api/http-handler.ts'
import {
	createOpenApiTestHarness,
	openApiTestAppOrigin,
} from './open-api-http.ts'
import { testStableUserIdFromEmail } from './stable-user-id.ts'

/**
 * A D1 binding that records every round trip of a request and can hold each
 * one for a fixed time. `waits` is the sequential depth: a round trip that
 * starts while none is in flight opens a new wait, and round trips that
 * overlap it share that wait.
 */
export type TracingD1 = {
	db: D1Database
	/** One entry per round trip: the statements it carried. */
	trips: Array<Array<string>>
	/** Round trips of work the request deferred past its response. */
	deferred: Array<Array<string>>
	/** Every statement since the binding was made; `reset` keeps it. */
	everything: Array<string>
	readonly waits: number
	/** Statements in the order they reached D1. */
	readonly statements: Array<string>
	delayMs: number
	/** When set, a batch that carries this many statements or more fails. */
	failBatchesOfAtLeast: number | null
	reset: () => void
}

/**
 * Token last-used, the local usage rollup and the one-batch flag read: sent
 * beside the request, never awaited by it.
 */
const deferredWritePattern =
	/^(UPDATE api_tokens SET expires_at|INSERT INTO usage_rollups|SELECT NULL AS token_id, f\.enabled)\b/

function normalizeSql(sql: string) {
	return sql.replace(/\s+/g, ' ').trim()
}

function createTracingD1(real: D1Database): TracingD1 {
	const sqlByStatement = new WeakMap<
		object,
		{ sql: string; real: D1PreparedStatement }
	>()
	const trips: Array<Array<string>> = []
	const deferred: Array<Array<string>> = []
	const everything: Array<string> = []
	let waits = 0
	let inFlight = 0
	const state = { delayMs: 0, failBatchesOfAtLeast: null as number | null }

	async function trip<Result>(
		statements: Array<string>,
		run: () => Promise<Result>,
	): Promise<Result> {
		// Work a request defers past its response is not part of its waits.
		everything.push(...statements)
		if (statements.every((sql) => deferredWritePattern.test(sql))) {
			deferred.push(statements)
			return run()
		}
		trips.push(statements)
		if (inFlight === 0) waits++
		inFlight++
		try {
			if (state.delayMs > 0) {
				await new Promise((resolve) => setTimeout(resolve, state.delayMs))
			}
			return await run()
		} finally {
			inFlight--
		}
	}

	function wrap(statement: D1PreparedStatement, sql: string) {
		const executed =
			(method: 'first' | 'all' | 'run' | 'raw') =>
			(...args: Array<unknown>) =>
				trip([sql], () =>
					(
						statement[method] as (
							...methodArgs: Array<unknown>
						) => Promise<unknown>
					)(...args),
				)
		const wrapped = {
			bind: (...values: Array<unknown>) => wrap(statement.bind(...values), sql),
			first: executed('first'),
			all: executed('all'),
			run: executed('run'),
			raw: executed('raw'),
		} as unknown as D1PreparedStatement
		sqlByStatement.set(wrapped, { sql, real: statement })
		return wrapped
	}

	const db = {
		prepare: (sql: string) => wrap(real.prepare(sql), normalizeSql(sql)),
		batch: (statements: Array<D1PreparedStatement>) => {
			const known = statements.map((statement) => sqlByStatement.get(statement))
			return trip(
				known.map((entry) => entry?.sql ?? '<unknown>'),
				async () => {
					if (
						state.failBatchesOfAtLeast !== null &&
						statements.length >= state.failBatchesOfAtLeast
					) {
						throw new Error('D1_ERROR: injected batch failure')
					}
					return real.batch(
						statements.map(
							(statement, index) => known[index]?.real ?? statement,
						),
					)
				},
			)
		},
		exec: (sql: string) => trip([normalizeSql(sql)], () => real.exec(sql)),
		dump: () => real.dump(),
		withSession: (constraint?: string) => real.withSession(constraint),
	} as unknown as D1Database

	return {
		db,
		trips,
		get waits() {
			return waits
		},
		get statements() {
			return trips.flat()
		},
		get delayMs() {
			return state.delayMs
		},
		set delayMs(value: number) {
			state.delayMs = value
		},
		get failBatchesOfAtLeast() {
			return state.failBatchesOfAtLeast
		},
		set failBatchesOfAtLeast(value: number | null) {
			state.failBatchesOfAtLeast = value
		},
		deferred,
		everything,
		reset() {
			trips.length = 0
			deferred.length = 0
			waits = 0
		},
	}
}

const worldNow = '2026-01-01T00:00:00.000Z'
export const apiTokenPreflightTeamSlug = 'zeta-co'

/**
 * The Open API harness plus a team org. `owner` (the harness user) owns the
 * team; `member` is a plain member; `guest` holds one package grant and no
 * membership; `stranger` has neither. Every person has a personal org.
 * `APP_DB` is replaced by a {@link TracingD1}.
 */
export async function createApiTokenPreflightWorld() {
	const api = await createOpenApiTestHarness()
	const { sqlite } = api
	const people = {
		owner: api.userId,
		member: testStableUserIdFromEmail('member@example.com'),
		guest: testStableUserIdFromEmail('guest@example.com'),
		stranger: testStableUserIdFromEmail('stranger@example.com'),
	}
	let rowId = 2
	for (const username of ['member', 'guest', 'stranger'] as const) {
		sqlite
			.prepare(
				`INSERT INTO users (id, username, email, password_hash, stable_user_id, personal_org_id, email_verified_at)
				 VALUES (?, ?, ?, 'hash', ?, ?, ?)`,
			)
			.run(
				rowId++,
				username,
				`${username}@example.com`,
				people[username],
				people[username],
				worldNow,
			)
		await provisionPersonalOrg(api.db, {
			stableUserId: people[username],
			username,
			createdAt: worldNow,
		})
	}
	const created = await createOrganization(
		api.db,
		{} as Pick<Env, 'BUNDLE_ARTIFACTS_KV'>,
		{
			personId: people.owner,
			audit: createTestOrgAuditWriter(),
			slug: apiTokenPreflightTeamSlug,
			displayName: 'Zeta Co',
		},
	)
	if (!created.ok) throw new Error(created.error)
	const teamOrgId = (
		sqlite
			.prepare(`SELECT id FROM orgs WHERE slug = ?`)
			.get(apiTokenPreflightTeamSlug) as { id: string }
	).id
	sqlite
		.prepare(
			`INSERT INTO org_memberships (org_id, user_id, role, created_at)
			 VALUES (?, ?, 'member', ?)`,
		)
		.run(teamOrgId, people.member, worldNow)
	sqlite
		.prepare(
			`INSERT INTO saved_packages (id, user_id, name, kody_id, description, source_id)
			 VALUES ('pkg-1', ?, 'demo-package', 'demo-package', 'Demo', 'source-1')`,
		)
		.run(teamOrgId)
	let grantCount = 0
	function grantPackage(
		person: keyof typeof people,
		packageId = 'pkg-1',
		permission = 'package:read',
	) {
		const id = `grant-${++grantCount}`
		sqlite
			.prepare(
				`INSERT INTO grants (
				   id, org_id, resource_type, resource_id, subject_type, subject_id,
				   preset, created_by_user_id, created_at, updated_at
				 ) VALUES (?, ?, 'package', ?, 'user', ?, 'read', ?, ?, ?)`,
			)
			.run(
				id,
				teamOrgId,
				packageId,
				people[person],
				people.owner,
				worldNow,
				worldNow,
			)
		sqlite
			.prepare(
				`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
			)
			.run(id, permission)
		bumpAccessEpoch()
		return id
	}
	/** An org-wide grant of one permission, the way `accessGrant` stores it. */
	function grantOrgWide(person: keyof typeof people, permission: string) {
		const id = `grant-${++grantCount}`
		sqlite
			.prepare(
				`INSERT INTO grants (
				   id, org_id, resource_type, resource_id, subject_type, subject_id,
				   preset, created_by_user_id, created_at, updated_at
				 ) VALUES (?, ?, 'org', ?, 'user', ?, NULL, ?, ?, ?)`,
			)
			.run(
				id,
				teamOrgId,
				teamOrgId,
				people[person],
				people.owner,
				worldNow,
				worldNow,
			)
		sqlite
			.prepare(
				`INSERT INTO grant_permissions (grant_id, permission) VALUES (?, ?)`,
			)
			.run(id, permission)
		bumpAccessEpoch()
		return id
	}
	function bumpAccessEpoch() {
		sqlite
			.prepare(`UPDATE orgs SET access_epoch = access_epoch + 1 WHERE id = ?`)
			.run(teamOrgId)
	}
	grantPackage('guest')

	const tracing = createTracingD1(api.db)
	;(api.env as { APP_DB: D1Database }).APP_DB = tracing.db

	async function mint(
		person: keyof typeof people,
		options: {
			scopes?: Array<string>
			binding?: ApiTokenOrgBinding
			org?: 'team' | 'personal'
			createdVia?: 'api' | 'cli-login'
		} = {},
	) {
		const minted = await mintApiToken({
			db: api.db,
			userId: people[person],
			name: `${person}-${options.binding ?? 'user'}`,
			scopes: options.scopes ?? [
				'team:read',
				'member:read',
				'memory:read',
				'memory:write',
				'memory:create',
			],
			idleTtlSeconds: apiTokenLifetimeAliases.short.idleTtlSeconds,
			maxLifetimeSeconds: apiTokenLifetimeAliases.short.maxLifetimeSeconds,
			createdVia: options.createdVia ?? 'api',
			orgBinding: options.binding ?? 'user',
			...(options.org === 'team' ? { orgId: teamOrgId } : {}),
		})
		return { token: minted.token, id: minted.id }
	}

	/**
	 * One request, with the D1 round trips it made before it answered. Work
	 * the request deferred (token last-used, usage) runs after the snapshot.
	 */
	async function request(
		method: string,
		path: string,
		options: { token?: string; body?: unknown } = {},
	) {
		tracing.reset()
		const pending: Array<Promise<unknown>> = []
		const headers = new Headers()
		if (options.token) headers.set('Authorization', `Bearer ${options.token}`)
		if (options.body !== undefined) {
			headers.set('Content-Type', 'application/json')
		}
		const startedAt = performance.now()
		const response = await handleOpenApiRequest({
			request: new Request(`https://api.kody.test${path}`, {
				method,
				headers,
				...(options.body === undefined
					? {}
					: { body: JSON.stringify(options.body) }),
			}),
			env: api.env,
			appOrigin: openApiTestAppOrigin,
			waitUntil: (promise) => pending.push(promise),
		})
		const body = (await response.json()) as Record<string, unknown> & {
			error?: { code: string; message: string }
		}
		const result = {
			status: response.status,
			body,
			wwwAuthenticate: response.headers.get('WWW-Authenticate'),
			serverTiming: response.headers.get('Server-Timing'),
			ms: performance.now() - startedAt,
			trips: tracing.trips.map((trip) => [...trip]),
			waits: tracing.waits,
		}
		await Promise.all(pending.splice(0))
		return result
	}

	return {
		...api,
		request,
		people,
		teamOrgId,
		tracing,
		mint,
		grantPackage,
		grantOrgWide,
		bumpAccessEpoch,
		/** A token kept for requests that only start an isolate. */
		primer: undefined as string | undefined,
	}
}

export type ApiTokenPreflightWorld = Awaited<
	ReturnType<typeof createApiTokenPreflightWorld>
>
