import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { SecretScope } from '#worker/secrets/types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

/**
 * Typed, owner-scoped reads of `secret_entries` through their
 * `secret_buckets`. Only metadata is exposed: encrypted values stay inside
 * `#worker/secrets/repo.ts`, which owns decryption and writes.
 */
export type SecretEntryMetadata = {
	id: string | null
	bucketId: string
	scope: SecretScope
	bindingKey: string
	name: string
	description: string
	expiresAt: string | null
	createdAt: string
	updatedAt: string
}

type SecretEntryMetadataRow = {
	id: string | null
	bucket_id: string
	scope: SecretScope
	binding_key: string
	name: string
	description: string
	entry_expires_at: string | null
	bucket_expires_at: string | null
	created_at: string
	updated_at: string
}

const secretEntryMetadataColumns = `e.id, e.bucket_id, b.scope, b.binding_key,
	e.name, e.description, e.expires_at AS entry_expires_at,
	b.expires_at AS bucket_expires_at, e.created_at, e.updated_at`

const unexpiredSql = `(b.expires_at IS NULL OR b.expires_at > ?)
	AND (e.expires_at IS NULL OR e.expires_at > ?)`

function earliestExpiry(left: string | null, right: string | null) {
	if (left === null) return right
	if (right === null) return left
	return left < right ? left : right
}

function mapSecretEntryMetadataRow(
	row: SecretEntryMetadataRow,
): SecretEntryMetadata {
	return {
		id: row.id,
		bucketId: row.bucket_id,
		scope: row.scope,
		bindingKey: row.binding_key,
		name: row.name,
		description: row.description,
		expiresAt: earliestExpiry(row.entry_expires_at, row.bucket_expires_at),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

export async function getLiveSecretEntryMetadataById(
	db: D1Database,
	ownerId: OwnerId,
	secretId: string,
	now = new Date().toISOString(),
): Promise<SecretEntryMetadata | null> {
	const row = await db
		.prepare(
			`SELECT ${secretEntryMetadataColumns}
			FROM secret_entries e
			JOIN secret_buckets b ON b.id = e.bucket_id
			WHERE b.user_id = ? AND e.id = ? AND ${unexpiredSql}${andLiveDeletedAtSql('b')}${andLiveDeletedAtSql('e')}
			LIMIT 1`,
		)
		.bind(ownerId, secretId, now, now)
		.first<SecretEntryMetadataRow>()
	return row ? mapSecretEntryMetadataRow(row) : null
}

export async function listLiveSecretEntryMetadata(
	db: D1Database,
	ownerId: OwnerId,
	options: { scope?: SecretScope; now?: string } = {},
): Promise<Array<SecretEntryMetadata>> {
	const now = options.now ?? new Date().toISOString()
	const scopeSql = options.scope ? ' AND b.scope = ?' : ''
	const bindings: Array<string> = [ownerId]
	if (options.scope) bindings.push(options.scope)
	bindings.push(now, now)
	const { results } = await db
		.prepare(
			`SELECT ${secretEntryMetadataColumns}
			FROM secret_entries e
			JOIN secret_buckets b ON b.id = e.bucket_id
			WHERE b.user_id = ?${scopeSql} AND ${unexpiredSql}${andLiveDeletedAtSql('b')}${andLiveDeletedAtSql('e')}
			ORDER BY b.scope ASC, b.binding_key ASC, e.name ASC`,
		)
		.bind(...bindings)
		.all<SecretEntryMetadataRow>()
	return (results ?? []).map(mapSecretEntryMetadataRow)
}
