import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import {
	mcpConnectionStampMayWrite,
	stampFirstMcpConnected,
} from './activation-stamps.ts'

async function insertLocalUser(input: {
	stableUserId: string
	deletedAt?: string | null
}) {
	await env.APP_DB.prepare(
		`INSERT INTO users (username, email, password_hash, stable_user_id, deleted_at)
		VALUES (?1, ?2, 'hash', ?3, ?4)`,
	)
		.bind(
			`u-${input.stableUserId.slice(0, 16)}`,
			`${input.stableUserId.slice(0, 16)}@example.com`,
			input.stableUserId,
			input.deletedAt ?? null,
		)
		.run()
}

async function readLocalMcpColumns(stableUserId: string) {
	return env.APP_DB.prepare(
		`SELECT first_mcp_connected_at, mcp_client_name, last_active_at, updated_at
		FROM users WHERE stable_user_id = ?1`,
	)
		.bind(stableUserId)
		.first<{
			first_mcp_connected_at: string | null
			mcp_client_name: string | null
			last_active_at: string | null
			updated_at: string
		}>()
}

test('local D1 atomic batch produces one first-transition decision under simultaneous identical-timestamp calls', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	const stableUserId = ownerIdFromStored(
		crypto.randomUUID().replaceAll('-', '').padEnd(64, 'a'),
	)
	await insertLocalUser({ stableUserId })
	const sameTimestamp = '2026-08-27T10:00:00.000Z'

	const outcomes = await Promise.all([
		stampFirstMcpConnected(env.APP_DB, {
			stableUserId,
			at: sameTimestamp,
		}),
		stampFirstMcpConnected(env.APP_DB, {
			stableUserId,
			clientName: 'cursor',
			at: sameTimestamp,
		}),
		stampFirstMcpConnected(env.APP_DB, {
			stableUserId,
			clientName: 'claude-ai',
			at: sameTimestamp,
		}),
		stampFirstMcpConnected(env.APP_DB, {
			stableUserId,
			at: sameTimestamp,
		}),
	])

	expect(outcomes.filter(Boolean)).toHaveLength(1)
	const row = await readLocalMcpColumns(stableUserId)
	expect(row).toMatchObject({
		first_mcp_connected_at: sameTimestamp,
		last_active_at: sameTimestamp,
	})
	expect(
		row?.mcp_client_name === 'cursor' || row?.mcp_client_name === 'claude-ai',
	).toBe(true)
})

test('local D1 handles client-name fill, day rollover, repeat no-op, separation, and missing/soft-deleted rows', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	const userA = ownerIdFromStored(
		crypto.randomUUID().replaceAll('-', '').padEnd(64, 'b'),
	)
	const userB = ownerIdFromStored(
		crypto.randomUUID().replaceAll('-', '').padEnd(64, 'c'),
	)
	const deletedUser = ownerIdFromStored(
		crypto.randomUUID().replaceAll('-', '').padEnd(64, 'd'),
	)
	const missingUser = ownerIdFromStored(
		crypto.randomUUID().replaceAll('-', '').padEnd(64, 'e'),
	)
	await insertLocalUser({ stableUserId: userA })
	await insertLocalUser({ stableUserId: userB })
	await insertLocalUser({
		stableUserId: deletedUser,
		deletedAt: '2026-08-26T00:00:00.000Z',
	})

	// Missing and soft-deleted rows return false.
	expect(
		await stampFirstMcpConnected(env.APP_DB, {
			stableUserId: missingUser,
			clientName: 'cursor',
			at: '2026-08-27T10:00:00.000Z',
		}),
	).toBe(false)
	expect(
		await stampFirstMcpConnected(env.APP_DB, {
			stableUserId: deletedUser,
			clientName: 'cursor',
			at: '2026-08-27T10:00:00.000Z',
		}),
	).toBe(false)
	expect(await readLocalMcpColumns(deletedUser)).toMatchObject({
		first_mcp_connected_at: null,
		mcp_client_name: null,
		last_active_at: null,
	})

	// Two people each get one first-transition decision.
	expect(
		await stampFirstMcpConnected(env.APP_DB, {
			stableUserId: userA,
			at: '2026-08-27T09:00:00.000Z',
		}),
	).toBe(true)
	expect(
		await stampFirstMcpConnected(env.APP_DB, {
			stableUserId: userB,
			clientName: 'codex',
			at: '2026-08-27T09:00:00.000Z',
		}),
	).toBe(true)

	// Later optional client-name fill on userA returns false and preserves first timestamp.
	expect(
		await stampFirstMcpConnected(env.APP_DB, {
			stableUserId: userA,
			clientName: 'claude-ai',
			at: '2026-08-27T11:00:00.000Z',
		}),
	).toBe(false)

	// Same-day repeat causes no updated_at churn.
	const sentinelUpdatedAt = '2026-08-27 00:00:01'
	await env.APP_DB.prepare(
		`UPDATE users SET updated_at = ?1 WHERE stable_user_id = ?2`,
	)
		.bind(sentinelUpdatedAt, userA)
		.run()
	expect(
		await stampFirstMcpConnected(env.APP_DB, {
			stableUserId: userA,
			clientName: 'cursor',
			at: '2026-08-27T12:00:00.000Z',
		}),
	).toBe(false)
	expect(await readLocalMcpColumns(userA)).toEqual({
		first_mcp_connected_at: '2026-08-27T09:00:00.000Z',
		mcp_client_name: 'claude-ai',
		last_active_at: '2026-08-27T09:00:00.000Z',
		updated_at: sentinelUpdatedAt,
	})

	// Next calendar day advances last_active_at without re-returning true.
	expect(
		await stampFirstMcpConnected(env.APP_DB, {
			stableUserId: userA,
			clientName: 'cursor',
			at: '2026-08-28T01:00:00.000Z',
		}),
	).toBe(false)
	expect(await readLocalMcpColumns(userA)).toMatchObject({
		first_mcp_connected_at: '2026-08-27T09:00:00.000Z',
		mcp_client_name: 'claude-ai',
		last_active_at: '2026-08-28T01:00:00.000Z',
	})
	expect(await readLocalMcpColumns(userB)).toMatchObject({
		first_mcp_connected_at: '2026-08-27T09:00:00.000Z',
		mcp_client_name: 'codex',
		last_active_at: '2026-08-27T09:00:00.000Z',
	})
})

test('the connection stamp gate agrees with the UPDATE on the same rows', async () => {
	await ensureUsersTestSchema({ db: env.APP_DB })
	const at = '2026-08-27T00:00:00.000Z'
	const connected = '2026-08-01T09:00:00.000Z'
	const today = '2026-08-27T23:59:59.999Z'
	const yesterday = '2026-08-26T23:59:59.999Z'
	// [first connect, stored name, last active, incoming name, writes]
	const cases: Array<
		[string | null, string | null, string | null, string | null, boolean]
	> = [
		[null, 'cursor', today, null, true],
		[connected, 'cursor', today, 'codex', false],
		[connected, 'cursor', '2026-08-27 00:00:00', null, false],
		[connected, 'cursor', '2026-08-28T00:00:00.000Z', null, false],
		[connected, null, today, null, false],
		[connected, null, today, '   ', false],
		[connected, null, today, ' codex ', true],
		[connected, '', today, 'codex', false],
		[connected, 'cursor', yesterday, null, true],
		[connected, 'cursor', '2026-08-26 23:59:59', null, true],
		[connected, 'cursor', null, null, true],
	]
	const run = async ([
		first,
		name,
		lastActive,
		clientName,
	]: (typeof cases)[0]) => {
		const stableUserId = ownerIdFromStored(
			crypto.randomUUID().replaceAll('-', '').padEnd(64, 'f'),
		)
		await insertLocalUser({ stableUserId })
		const sentinel = '2026-01-01 00:00:01'
		await env.APP_DB.prepare(
			`UPDATE users SET first_mcp_connected_at = ?1, mcp_client_name = ?2,
				last_active_at = ?3, updated_at = ?4 WHERE stable_user_id = ?5`,
		)
			.bind(first, name, lastActive, sentinel, stableUserId)
			.run()
		const gate = mcpConnectionStampMayWrite(
			{
				firstMcpConnectedAt: first,
				mcpClientName: name,
				lastActiveAt: lastActive,
			},
			{ clientName, at },
		)
		await stampFirstMcpConnected(env.APP_DB, { stableUserId, clientName, at })
		const after = await readLocalMcpColumns(stableUserId)
		return { gate, wrote: after?.updated_at !== sentinel }
	}

	for (const row of cases) {
		const writes = row[4]
		expect({ row, ...(await run(row)) }).toEqual({
			row,
			gate: writes,
			wrote: writes,
		})
	}
	// An unreadable last-active value is left to the SQL, never skipped.
	for (const lastActive of ['not a date', '2026-13-45T00:00:00.000Z']) {
		expect(await run([connected, 'cursor', lastActive, null, false])).toEqual({
			gate: true,
			wrote: false,
		})
	}
})
