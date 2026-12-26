import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { env } from 'cloudflare:workers'
import { expect, test } from 'vitest'
import { ensureUsersTestSchema } from '#worker/users-test-schema.ts'
import { stampFirstMcpConnected } from './activation-stamps.ts'

async function insertLocalUser(input: { stableUserId: string }) {
	await env.APP_DB.prepare(
		`INSERT INTO users (username, email, password_hash, stable_user_id)
		VALUES (?1, ?2, 'hash', ?3)`,
	)
		.bind(
			`u-${input.stableUserId.slice(0, 16)}`,
			`${input.stableUserId.slice(0, 16)}@example.com`,
			input.stableUserId,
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
