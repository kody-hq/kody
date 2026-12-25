import {
	applyD1Migrations,
	runInDurableObject,
	type D1Migration,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { timeD1RoundTrips } from '#worker/d1-round-trip-timing.ts'
import {
	getRequestContext,
	runWithRequestContext,
} from '#worker/request-context.ts'
import { testStableUserIdFromEmail } from '#worker/test-support/stable-user-id.ts'
import { seedAccount } from '#worker/test-support/workers-seed.ts'
import { createMcpCallerContextWire, type McpServerProps } from './context.ts'

/** Forwards to `real`, but every call takes at least `delayMs`. */
function delayD1(real: D1Database, delayMs: number): D1Database {
	const realStatements = new WeakMap<object, D1PreparedStatement>()
	const delay = async <Result>(call: Promise<Result>) => {
		const [result] = await Promise.all([
			call,
			new Promise((resolve) => setTimeout(resolve, delayMs)),
		])
		return result
	}
	const wrap = (statement: D1PreparedStatement) => {
		const wrapped = {
			bind: (...values: Array<unknown>) => wrap(statement.bind(...values)),
			first: () => delay(statement.first()),
			all: () => delay(statement.all()),
			run: () => delay(statement.run()),
		} as unknown as D1PreparedStatement
		realStatements.set(wrapped, statement)
		return wrapped
	}
	return {
		prepare: (sql: string) => wrap(real.prepare(sql)),
		batch: (statements: Array<D1PreparedStatement>) =>
			delay(
				real.batch(
					statements.map(
						(statement) => realStatements.get(statement) ?? statement,
					),
				),
			),
	} as unknown as D1Database
}

test('starting an MCP session waits on D1 three times in a row', async () => {
	const { TEST_MIGRATIONS } = env as typeof env & {
		TEST_MIGRATIONS: Array<D1Migration>
	}
	await applyD1Migrations(env.APP_DB, TEST_MIGRATIONS)
	const email = 'mcp-session-start@example.com'
	const stableUserId = testStableUserIdFromEmail(email)
	await seedAccount({
		db: env.APP_DB,
		email,
		username: 'mcp-session-start',
		stableUserId,
	})
	const id = env.MCP_OBJECT.idFromName('streamable-http:session-start-test')
	const request = new Request('https://example.com/mcp', { method: 'POST' })

	await runInDurableObject(env.MCP_OBJECT.get(id), async (instance) => {
		const session = instance as unknown as {
			env: Env
			onStart(props: McpServerProps): Promise<void>
		}
		session.env = Object.create(session.env, {
			APP_DB: { value: timeD1RoundTrips(delayD1(session.env.APP_DB, 25)) },
			// As in production, where flag exposures do not go to D1.
			FLAG_EXPOSURES: { value: { writeDataPoint() {} } },
		}) as Env
		await runWithRequestContext(request, () =>
			session.onStart(
				createMcpCallerContextWire({
					baseUrl: 'https://example.com',
					user: {
						userId: personIdFromStored(stableUserId),
						email,
						displayName: 'Person',
					},
					orgBinding: {
						org: { id: stableUserId, slug: 'mcp-session-start' },
						role: 'owner',
					},
				}),
			),
		)
	})

	const roundTrips = getRequestContext(request)?.roundTrips
	// Session row, instructions and org kind; then analytics consent and the
	// user id; then the flags that need that id.
	expect(roundTrips?.d1Depth).toBe(3)
	await expect(
		env.APP_DB.prepare(
			`SELECT user_id, org_id FROM mcp_agent_sessions WHERE do_id = ?`,
		)
			.bind(id.toString())
			.first(),
	).resolves.toEqual({ user_id: stableUserId, org_id: stableUserId })
})
