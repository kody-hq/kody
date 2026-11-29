import * as Effect from 'effect/Effect'
import { runD1WithRetry } from '@kody-internal/shared/d1-retry.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { parseMcpCallerContext, type McpServerProps } from './context.ts'

export type McpAgentSession = {
	doId: string
}

export const registerMcpAgentSession = Effect.fn('mcp.registerMcpAgentSession')(
	function* (input: {
		db: D1Database
		userId: string
		/** Org this MCP session is bound to. Defaults to the personal org. */
		orgId?: string
		doId: string
	}) {
		const orgId = input.orgId?.trim() || input.userId
		yield* legacy('runD1WithRetry.registerMcpAgentSession', () =>
			runD1WithRetry(() =>
				input.db
					.prepare(
						`INSERT INTO mcp_agent_sessions (do_id, user_id, org_id)
				VALUES (?, ?, ?)
				ON CONFLICT(do_id) DO NOTHING`,
					)
					.bind(input.doId, input.userId, orgId)
					.run()
					.then(() =>
						input.db
							.prepare(
								`SELECT 1 AS owned FROM mcp_agent_sessions
				WHERE do_id = ? AND user_id = ?`,
							)
							.bind(input.doId, input.userId)
							.first<{ owned: number }>(),
					)
					.then((owned) => {
						if (owned?.owned !== 1) {
							throw new Error(
								'MCP agent session Durable Object ownership conflict.',
							)
						}
					}),
			),
		)
	},
)

export const listMcpAgentSessionsForUser = Effect.fn(
	'mcp.listMcpAgentSessionsForUser',
)(function* (db: D1Database, userId: string) {
	const rows = yield* outbound(
		'mcp.sessionRegistry.list',
		() =>
			db
				.prepare(
					`SELECT do_id FROM mcp_agent_sessions
			WHERE user_id = ?
			ORDER BY do_id`,
				)
				.bind(userId)
				.all<{ do_id: string }>(),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({ doId: row.do_id }))
})

export const readPersistedMcpAgentOwner = Effect.fn(
	'mcp.readPersistedMcpAgentOwner',
)(function* (input: {
	storage: Pick<DurableObjectStorage, 'get'>
	doId: string
}) {
	const props = yield* outbound(
		'mcp.sessionRegistry.readProps',
		() => input.storage.get<McpServerProps>('props'),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
	return {
		doId: input.doId,
		userId: props
			? (parseMcpCallerContext(props, { kind: 'mcp-oauth' }).user?.userId ??
				null)
			: null,
	}
})

export const purgePersistedMcpAgentSession = Effect.fn(
	'mcp.purgePersistedMcpAgentSession',
)(function* (input: {
	storage: Pick<DurableObjectStorage, 'get' | 'deleteAll'>
	doId: string
	userId: string
}) {
	const owner = yield* readPersistedMcpAgentOwner(input)
	// A prior deletion attempt may have already wiped this Durable Object while
	// leaving the mcp_agent_sessions registry row. No persisted owner means
	// nothing left to steal; deleteAll is idempotent. Only reject when props
	// identify a *different* live user — that is the cross-user guard.
	if (owner.userId != null && owner.userId !== input.userId) {
		return yield* Effect.fail(
			new Error('MCP agent session user scope mismatch.'),
		)
	}
	yield* outbound(
		'mcp.sessionRegistry.deleteAll',
		() => input.storage.deleteAll(),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
})
