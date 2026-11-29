import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import {
	parseAllowedPackages,
	stringifyAllowedPackages,
} from '#mcp/secrets/allowed-packages.ts'
import type {
	McpServerLogoSource,
	McpServerSettingRow,
} from './settings-types.ts'
import {
	normalizeMcpServerUsageMode,
	type McpServerUsageMode,
} from './usage-mode.ts'

import { credentialGrantCleanupStatements } from '#worker/credentials/credential-grant-cleanup.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
const selectColumns =
	'id, user_id, name, url, enabled, created_at, updated_at, logo_key, logo_content_type, logo_source, favicon_source_host, usage_mode, allowed_packages_json, last_error'

export const listMcpServerSettingRows = Effect.fn(
	'mcp-client.settings-repo.listMcpServerSettingRows',
)(function* (input: {
	db: D1Database
	userId: string
}): Effect.fn.Return<Array<McpServerSettingRow>, unknown> {
	const { results } = yield* d1(
		'mcp-client.settings-repo.listMcpServerSettingRows',
		() =>
			input.db
				.prepare(
					`SELECT ${selectColumns}
			FROM mcp_server_settings
			WHERE user_id = ?${andLiveDeletedAtSql()}
			ORDER BY name ASC`,
				)
				.bind(input.userId)
				.all<Record<string, unknown>>(),
	)
	return (results ?? []).map(mapMcpServerSettingRow)
})

export const listEnabledMcpServerSettingRows = Effect.fn(
	'mcp-client.settings-repo.listEnabledMcpServerSettingRows',
)(function* (input: {
	db: D1Database
	userId: string
}): Effect.fn.Return<Array<McpServerSettingRow>, unknown> {
	const { results } = yield* d1(
		'mcp-client.settings-repo.listEnabledMcpServerSettingRows',
		() =>
			input.db
				.prepare(
					`SELECT ${selectColumns}
			FROM mcp_server_settings
			WHERE user_id = ? AND enabled = 1${andLiveDeletedAtSql()}
			ORDER BY name ASC`,
				)
				.bind(input.userId)
				.all<Record<string, unknown>>(),
	)
	return (results ?? []).map(mapMcpServerSettingRow)
})

export const getMcpServerSettingRowById = Effect.fn(
	'mcp-client.settings-repo.getMcpServerSettingRowById',
)(function* (input: {
	db: D1Database
	userId: string
	id: string
}): Effect.fn.Return<McpServerSettingRow | null, unknown> {
	const row = yield* d1(
		'mcp-client.settings-repo.getMcpServerSettingRowById',
		() =>
			input.db
				.prepare(
					`SELECT ${selectColumns}
			FROM mcp_server_settings
			WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
				)
				.bind(input.userId, input.id)
				.first<Record<string, unknown>>(),
	)
	return row ? mapMcpServerSettingRow(row) : null
})

/**
 * The org that owns a live MCP server, by its globally unique id. Callers
 * still authorize the person in that org before acting on it.
 */
export const getMcpServerOwnerId = Effect.fn(
	'mcp-client.settings-repo.getMcpServerOwnerId',
)(function* (input: {
	db: D1Database
	id: string
}): Effect.fn.Return<string | null, unknown> {
	const row = yield* d1('mcp-client.settings-repo.getMcpServerOwnerId', () =>
		input.db
			.prepare(
				`SELECT user_id FROM mcp_server_settings
			WHERE id = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
			)
			.bind(input.id)
			.first<{ user_id: string }>(),
	)
	return row?.user_id ?? null
})

export const getMcpServerSettingRowByName = Effect.fn(
	'mcp-client.settings-repo.getMcpServerSettingRowByName',
)(function* (input: {
	db: D1Database
	userId: string
	name: string
}): Effect.fn.Return<McpServerSettingRow | null, unknown> {
	const row = yield* d1(
		'mcp-client.settings-repo.getMcpServerSettingRowByName',
		() =>
			input.db
				.prepare(
					`SELECT ${selectColumns}
			FROM mcp_server_settings
			WHERE user_id = ? AND name = ?${andLiveDeletedAtSql()}
			LIMIT 1`,
				)
				.bind(input.userId, input.name)
				.first<Record<string, unknown>>(),
	)
	return row ? mapMcpServerSettingRow(row) : null
})

export const insertMcpServerSettingRow = Effect.fn(
	'mcp-client.settings-repo.insertMcpServerSettingRow',
)(function* (input: {
	db: D1Database
	row: Omit<McpServerSettingRow, 'created_at' | 'updated_at'> & {
		created_at?: string
		updated_at?: string
	}
}): Effect.fn.Return<void, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	yield* d1('mcp-client.settings-repo.insertMcpServerSettingRow', () =>
		input.db
			.prepare(
				`INSERT INTO mcp_server_settings (
				id, user_id, name, url, enabled, created_at, updated_at,
				usage_mode, allowed_packages_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				input.row.id,
				input.row.user_id,
				input.row.name,
				input.row.url,
				input.row.enabled ? 1 : 0,
				input.row.created_at ?? now,
				input.row.updated_at ?? now,
				input.row.usage_mode,
				stringifyAllowedPackages(input.row.allowedPackageIds),
			)
			.run(),
	)
})

export const updateMcpServerSettingRow = Effect.fn(
	'mcp-client.settings-repo.updateMcpServerSettingRow',
)(function* (input: {
	db: D1Database
	row: Omit<McpServerSettingRow, 'created_at' | 'updated_at'> & {
		updated_at?: string
	}
}): Effect.fn.Return<boolean, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'mcp-client.settings-repo.updateMcpServerSettingRow',
		() =>
			input.db
				.prepare(
					`UPDATE mcp_server_settings
			SET url = ?,
				enabled = ?,
				updated_at = ?
			WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.row.url,
					input.row.enabled ? 1 : 0,
					input.row.updated_at ?? now,
					input.row.user_id,
					input.row.id,
				)
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

/**
 * A rename writes only the name, so it never replays a stale enabled or url
 * value from the read that preceded it; the `fromName` guard refuses a
 * concurrent rename.
 */
export const renameMcpServerSettingRow = Effect.fn(
	'mcp-client.settings-repo.renameMcpServerSettingRow',
)(function* (input: {
	db: D1Database
	userId: string
	id: string
	fromName: string
	toName: string
	updatedAt: string
}): Effect.fn.Return<boolean, unknown> {
	const result = yield* d1(
		'mcp-client.settings-repo.renameMcpServerSettingRow',
		() =>
			input.db
				.prepare(
					`UPDATE mcp_server_settings
			SET name = ?, updated_at = ?
			WHERE user_id = ? AND id = ? AND name = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.toName,
					input.updatedAt,
					input.userId,
					input.id,
					input.fromName,
				)
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export const updateMcpServerSettingUsageRow = Effect.fn(
	'mcp-client.settings-repo.updateMcpServerSettingUsageRow',
)(function* (input: {
	db: D1Database
	userId: string
	id: string
	usageMode: McpServerUsageMode
	allowedPackageIds: Array<string>
	updatedAt?: string
}): Effect.fn.Return<boolean, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'mcp-client.settings-repo.updateMcpServerSettingUsageRow',
		() =>
			input.db
				.prepare(
					`UPDATE mcp_server_settings
			SET usage_mode = ?,
				allowed_packages_json = ?,
				updated_at = ?
			WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.usageMode,
					stringifyAllowedPackages(input.allowedPackageIds),
					input.updatedAt ?? now,
					input.userId,
					input.id,
				)
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export const updateMcpServerSettingLastErrorRow = Effect.fn(
	'mcp-client.settings-repo.updateMcpServerSettingLastErrorRow',
)(function* (input: {
	db: D1Database
	userId: string
	id: string
	lastError: string | null
	updatedAt?: string
}): Effect.fn.Return<boolean, unknown> {
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const result = yield* d1(
		'mcp-client.settings-repo.updateMcpServerSettingLastErrorRow',
		() =>
			input.db
				.prepare(
					`UPDATE mcp_server_settings
			SET last_error = ?,
				updated_at = ?
			WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.lastError, input.updatedAt ?? now, input.userId, input.id)
				.run(),
	)
	return (result.meta.changes ?? 0) > 0
})

export const deleteMcpServerSettingRow = Effect.fn(
	'mcp-client.settings-repo.deleteMcpServerSettingRow',
)(function* (input: {
	db: D1Database
	userId: string
	id: string
}): Effect.fn.Return<boolean, unknown> {
	const liveRowSql = `FROM mcp_server_settings WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`
	const results = yield* d1(
		'mcp-client.settings-repo.deleteMcpServerSettingRow',
		() =>
			input.db.batch([
				...credentialGrantCleanupStatements(input.db, {
					ownerId: input.userId,
					credentialIdSql: `SELECT id ${liveRowSql}`,
					credentialIdBindings: [input.userId, input.id],
				}),
				input.db.prepare(`DELETE ${liveRowSql}`).bind(input.userId, input.id),
			]),
	)
	return (results.at(-1)?.meta.changes ?? 0) > 0
})

function mapLogoSource(value: unknown): McpServerLogoSource | null {
	return value === 'favicon' ? 'favicon' : null
}

function mapMcpServerSettingRow(
	row: Record<string, unknown>,
): McpServerSettingRow {
	return {
		id: String(row['id']),
		user_id: String(row['user_id']),
		name: String(row['name']),
		url: String(row['url']),
		enabled: Boolean(Number(row['enabled'])),
		created_at: String(row['created_at']),
		updated_at: String(row['updated_at']),
		logo_key: row['logo_key'] == null ? null : String(row['logo_key']),
		logo_content_type:
			row['logo_content_type'] == null
				? null
				: String(row['logo_content_type']),
		logo_source: mapLogoSource(row['logo_source']),
		favicon_source_host:
			row['favicon_source_host'] == null
				? null
				: String(row['favicon_source_host']),
		usage_mode: normalizeMcpServerUsageMode(
			row['usage_mode'] == null ? null : String(row['usage_mode']),
		),
		allowedPackageIds: parseAllowedPackages(
			row['allowed_packages_json'] == null
				? null
				: String(row['allowed_packages_json']),
		),
		last_error: row['last_error'] == null ? null : String(row['last_error']),
	}
}
