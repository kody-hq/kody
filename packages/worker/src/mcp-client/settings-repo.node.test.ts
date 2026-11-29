import * as Effect from 'effect/Effect'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations as applyRepositoryMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { stringifyMcpServerLastError } from './oauth-settle-error.ts'
import {
	getMcpServerOwnerId as getMcpServerOwnerIdEffect,
	getMcpServerSettingRowById as getMcpServerSettingRowByIdEffect,
	insertMcpServerSettingRow as insertMcpServerSettingRowEffect,
	updateMcpServerSettingLastErrorRow as updateMcpServerSettingLastErrorRowEffect,
} from './settings-repo.ts'

const getMcpServerOwnerId = (
	...args: Parameters<typeof getMcpServerOwnerIdEffect>
) => Effect.runPromise(getMcpServerOwnerIdEffect(...args))
const getMcpServerSettingRowById = (
	...args: Parameters<typeof getMcpServerSettingRowByIdEffect>
) => Effect.runPromise(getMcpServerSettingRowByIdEffect(...args))
const insertMcpServerSettingRow = (
	...args: Parameters<typeof insertMcpServerSettingRowEffect>
) => Effect.runPromise(insertMcpServerSettingRowEffect(...args))
const updateMcpServerSettingLastErrorRow = (
	...args: Parameters<typeof updateMcpServerSettingLastErrorRowEffect>
) => Effect.runPromise(updateMcpServerSettingLastErrorRowEffect(...args))

const migrationsDirectory = new URL('../../migrations/', import.meta.url)

test('mcp_server_settings last_error persists sanitized JSON for the owning user only', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	await insertMcpServerSettingRow({
		db,
		row: {
			id: 'server-1',
			user_id: ownerIdFromStored('user-1'),
			name: 'posthog',
			url: 'https://mcp.posthog.com/mcp',
			enabled: true,
			logo_key: null,
			logo_content_type: null,
			logo_source: null,
			favicon_source_host: null,
			usage_mode: 'any',
			allowedPackageIds: [],
			last_error: null,
		},
	})

	const lastError = stringifyMcpServerLastError({
		message:
			"Authorization completed at the identity provider, but tool discovery didn't finish (phase server/discover, id attempt-1).",
		phase: 'server/discover',
		httpStatus: 403,
		httpBodySnippet: 'insufficient_scope',
		mcpEndpoint: 'https://mcp.posthog.com/mcp',
		resource: 'https://mcp.posthog.com/',
		authServer: 'https://auth.posthog.com/',
		attemptId: 'attempt-1',
		at: '2026-09-08T00:00:00.000Z',
	})

	expect(
		await updateMcpServerSettingLastErrorRow({
			db,
			userId: ownerIdFromStored('user-2'),
			id: 'server-1',
			lastError,
		}),
	).toBe(false)
	expect(
		await updateMcpServerSettingLastErrorRow({
			db,
			userId: ownerIdFromStored('user-1'),
			id: 'server-1',
			lastError,
		}),
	).toBe(true)

	const stored = await getMcpServerSettingRowById({
		db,
		userId: ownerIdFromStored('user-1'),
		id: 'server-1',
	})
	expect(stored?.last_error).toBe(lastError)

	await updateMcpServerSettingLastErrorRow({
		db,
		userId: ownerIdFromStored('user-1'),
		id: 'server-1',
		lastError: null,
	})
	const cleared = await getMcpServerSettingRowById({
		db,
		userId: ownerIdFromStored('user-1'),
		id: 'server-1',
	})
	expect(cleared?.last_error).toBeNull()
})

test('getMcpServerOwnerId finds the org that owns a live server by id alone', async () => {
	const sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	await insertMcpServerSettingRow({
		db,
		row: {
			id: 'server-team',
			user_id: ownerIdFromStored('org-acme'),
			name: 'linear',
			url: 'https://mcp.linear.app/mcp',
			enabled: true,
			logo_key: null,
			logo_content_type: null,
			logo_source: null,
			favicon_source_host: null,
			usage_mode: 'any',
			allowedPackageIds: [],
			last_error: null,
		},
	})
	expect(await getMcpServerOwnerId({ db, id: 'server-team' })).toBe(
		ownerIdFromStored('org-acme'),
	)
	expect(await getMcpServerOwnerId({ db, id: 'missing' })).toBeNull()
	sqlite.exec(
		`UPDATE mcp_server_settings SET deleted_at = '2026-10-01T00:00:00Z' WHERE id = 'server-team'`,
	)
	expect(await getMcpServerOwnerId({ db, id: 'server-team' })).toBeNull()
})
