import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export const getMcpUserServerInstructions = Effect.fn(
	'mcp.getMcpUserServerInstructions',
)(function* (db: D1Database, userId: string) {
	const row = yield* outbound(
		'mcp.userServerInstructions.get',
		() =>
			db
				.prepare(
					`SELECT instructions FROM mcp_user_server_instructions WHERE user_id = ? ${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(userId)
				.first<{ instructions: string }>(),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
	return row?.instructions ?? null
})

export const saveMcpUserServerInstructions = Effect.fn(
	'mcp.saveMcpUserServerInstructions',
)(function* (db: D1Database, userId: string, instructions: string) {
	const trimmed = instructions.trim()
	if (trimmed === '') {
		yield* outbound(
			'mcp.userServerInstructions.delete',
			() =>
				db
					.prepare(
						`DELETE FROM mcp_user_server_instructions WHERE user_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(userId)
					.run(),
			{ timeout: 'Infinity' },
		).pipe(Effect.mapError(outboundCause))
		return
	}
	yield* outbound(
		'mcp.userServerInstructions.upsert',
		() =>
			db
				.prepare(
					`INSERT INTO mcp_user_server_instructions (user_id, instructions, updated_at)
			VALUES (?, ?, CURRENT_TIMESTAMP)
			ON CONFLICT(user_id) DO UPDATE SET
				instructions = excluded.instructions,
				updated_at = CURRENT_TIMESTAMP`,
				)
				.bind(userId, trimmed)
				.run(),
		{ timeout: 'Infinity' },
	).pipe(Effect.mapError(outboundCause))
})
