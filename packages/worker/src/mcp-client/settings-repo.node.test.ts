import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'vitest'
import { applyAllMigrations as applyRepositoryMigrations } from '#worker/test-support/apply-all-migrations.ts'
import { createD1FromSqlite } from '#worker/test-support/create-d1-from-sqlite.ts'
import { createTestOrgAuditWriter } from '#worker/test-support/create-audit-db.ts'
import { updateCredentialFields } from '#worker/credentials/credential-fields.ts'
import { addMcpServer } from './settings-service.ts'
import { stringifyMcpServerLastError } from './oauth-settle-error.ts'
import {
	getMcpServerOwnerId,
	getHostedMcpSetupName,
	getMcpServerSettingRowById,
	insertMcpServerSettingRow,
	updateMcpServerSettingRow,
	updateMcpServerSettingLastErrorRow,
} from './settings-repo.ts'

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

test('only reviewed additions retain their directory identity across provider edits and toggles', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	for (const name of ['local-alias', 'studio']) {
		await insertMcpServerSettingRow({
			db,
			hostedProvider: name === 'local-alias' ? 'studio' : undefined,
			row: {
				id: name,
				user_id: ownerIdFromStored('workshop'),
				name,
				url: 'https://studio.example.com/mcp',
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
	}
	expect(
		sqlite
			.prepare(
				"SELECT name,provider FROM mcp_server_settings WHERE user_id='workshop' ORDER BY name",
			)
			.all(),
	).toEqual([
		{ name: 'local-alias', provider: 'studio' },
		{ name: 'studio', provider: null },
	])
	const row = await getMcpServerSettingRowById({
		db,
		userId: 'workshop',
		id: 'local-alias',
	})
	expect(row?.hostedListing).toBe('studio')
	const editProvider = (credentialId: string, provider: string) =>
		updateCredentialFields({
			db,
			orgId: ownerIdFromStored('workshop'),
			credentialId,
			update: { provider },
			audit: createTestOrgAuditWriter({ appDb: db }),
		})
	// A custom service can have the exact provider label and URL.
	await editProvider('studio', 'studio')
	await editProvider('local-alias', 'other')
	expect(
		(
			await getMcpServerSettingRowById({
				db,
				userId: 'workshop',
				id: 'local-alias',
			})
		)?.hostedListing,
	).toBe('studio')
	expect(
		await getMcpServerSettingRowById({
			db,
			userId: 'workshop',
			id: 'studio',
		}),
	).not.toHaveProperty('hostedListing')
	expect(
		await updateMcpServerSettingRow({
			db,
			row: { ...row!, url: 'https://stale.example.com/tools', enabled: false },
		}),
	).toBe(true)
	expect(
		sqlite
			.prepare(
				"SELECT provider,hosted_listing,url,enabled FROM mcp_server_settings WHERE id='local-alias'",
			)
			.get(),
	).toEqual({
		provider: 'other',
		hosted_listing: 'studio',
		url: 'https://studio.example.com/mcp',
		enabled: 0,
	})
})

test('hosted suggestions reserve OAuth and MCP names across the whole workspace and recheck before insert', async () => {
	using sqlite = new DatabaseSync(':memory:')
	applyRepositoryMigrations(sqlite, migrationsDirectory)
	const db = createD1FromSqlite(sqlite)
	const userId = ownerIdFromStored('workshop')
	const suggest = () => getHostedMcpSetupName({ db, userId, name: 'studio' })
	sqlite.exec(`INSERT INTO platform_oauth_apps (slug, provider, client_id, token_url, authorize_url, flow)
		VALUES ('studio','studio','client','https://studio.example/token','https://studio.example/auth','confidential')`)
	const oauth = sqlite.prepare(
		`INSERT INTO user_integrations (user_id, name, app_slug, platform_app_slug) VALUES (?, ?, NULL, 'studio')`,
	)
	oauth.run('other-org', 'studio')
	expect(await suggest()).toBe('studio')
	oauth.run(userId, 'studio')
	oauth.run(userId, 'STUDIO-2')
	expect(await suggest()).toBe('studio-3')
	// Another OAuth account can take the alias after the suggestion. No
	// hub binding is available here, so a late rejection would fail the test.
	await expect(
		addMcpServer({
			env: { APP_DB: db } as Env,
			userId,
			name: 'studio-2',
			url: 'https://studio.example.com/mcp',
			hostedProvider: 'studio',
			baseUrl: 'https://kody.codes',
			audit: null,
		}),
	).rejects.toThrow(/already in use/)
	const add = (name: string, hostedProvider?: string) =>
		insertMcpServerSettingRow({
			db,
			hostedProvider,
			row: {
				id: name,
				user_id: ownerIdFromStored('workshop'),
				name,
				url: 'https://studio.example.com/mcp',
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
	await add('studio-3')
	expect(await suggest()).toBe('studio-4')
	oauth.run(userId, 'studio-4')
	await expect(add('studio-4', 'studio')).rejects.toThrow(/name/)
	expect(
		await getMcpServerSettingRowById({ db, userId, id: 'studio-4' }),
	).toBeNull()
	expect(await suggest()).toBe('studio-5')
	await add('studio-5', 'studio')
	expect(
		(await getMcpServerSettingRowById({ db, userId, id: 'studio-5' }))
			?.hostedListing,
	).toBe('studio')
})
