import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
import type {
	SecretProviderBindingRecord,
	SecretProviderGrantRecord,
} from './types.ts'

import { credentialGrantCleanupStatements } from '#worker/credentials/credential-grant-cleanup.ts'
import {
	defaultNewCredentialFillPlacement,
	readCredentialFillPlacement,
	serializeCredentialFillPlacement,
} from '#worker/credentials/fill-placement.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
type BindingRow = {
	id: string
	user_id: string
	provider_id: string
	package_id: string
	door_secret_name: string
	door_credential_id: string | null
	config_json: string
	placement_json: string | null
	created_at: string
	updated_at: string
}

type GrantRow = {
	user_id: string
	provider_id: string
	canonical_ref: string
	package_id: string
	created_at: string
}

export function parseSecretProviderConfigJson(
	raw: string | null | undefined,
): Record<string, string> {
	if (!raw) return {}
	return Result.getOrElse(
		Result.try(() => {
			const parsed: unknown = JSON.parse(raw)
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				return {}
			}
			const config: Record<string, string> = {}
			for (const [key, value] of Object.entries(parsed)) {
				if (typeof value === 'string') config[key] = value
			}
			return config
		}),
		() => ({}),
	)
}

function toBindingRecord(row: BindingRow): SecretProviderBindingRecord {
	return {
		credentialId: row.id,
		userId: row.user_id,
		providerId: row.provider_id,
		packageId: row.package_id,
		doorSecretName: row.door_secret_name,
		doorCredentialId: row.door_credential_id ?? null,
		config: parseSecretProviderConfigJson(row.config_json),
		placement: readCredentialFillPlacement(row.placement_json),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

function toGrantRecord(row: GrantRow): SecretProviderGrantRecord {
	return {
		userId: row.user_id,
		providerId: row.provider_id,
		canonicalRef: row.canonical_ref,
		packageId: row.package_id,
		createdAt: row.created_at,
	}
}

const deleteSecretProviderGrantsForBinding = Effect.fn(
	'secret-providers-repo.deleteSecretProviderGrantsForBinding',
)(function* (db: D1Database, input: { userId: string; providerId: string }) {
	yield* d1('secret-providers.deleteGrantsForBinding', () =>
		db
			.prepare(
				`DELETE FROM secret_provider_grants
			WHERE user_id = ? AND provider_id = ?`,
			)
			.bind(input.userId, input.providerId)
			.run(),
	)
})

export const upsertSecretProviderBinding = Effect.fn(
	'secret-providers-repo.upsertSecretProviderBinding',
)(function* (
	db: D1Database,
	input: {
		userId: string
		providerId: string
		packageId: string
		doorSecretName: string
		doorCredentialId: string
		configJson: string
	},
) {
	const existing = yield* getSecretProviderBinding(db, {
		userId: input.userId,
		providerId: input.providerId,
	})
	if (existing && existing.packageId !== input.packageId) {
		yield* deleteSecretProviderGrantsForBinding(db, {
			userId: input.userId,
			providerId: input.providerId,
		})
	}
	yield* d1('secret-providers.upsertBinding', () =>
		db
			.prepare(
				`INSERT INTO secret_provider_bindings (
				user_id, provider_id, package_id, door_secret_name, door_credential_id, config_json,
				source_json, placement_json, created_at, updated_at
			) VALUES (
				?, ?, ?, ?, ?, ?, json_object('vault', ?), ?, CURRENT_TIMESTAMP,
				CURRENT_TIMESTAMP
			)
			ON CONFLICT(user_id, provider_id) DO UPDATE SET
				package_id = excluded.package_id,
				door_secret_name = excluded.door_secret_name,
				door_credential_id = excluded.door_credential_id,
				config_json = excluded.config_json,
				updated_at = CURRENT_TIMESTAMP`,
			)
			.bind(
				input.userId,
				input.providerId,
				input.packageId,
				input.doorSecretName,
				input.doorCredentialId,
				input.configJson,
				input.providerId,
				serializeCredentialFillPlacement(defaultNewCredentialFillPlacement),
			)
			.run(),
	)
})

export const deleteSecretProviderBinding = Effect.fn(
	'secret-providers-repo.deleteSecretProviderBinding',
)(function* (db: D1Database, input: { userId: string; providerId: string }) {
	yield* deleteSecretProviderGrantsForBinding(db, input)
	const liveRowSql = `FROM secret_provider_bindings
			WHERE user_id = ? AND provider_id = ?${andLiveDeletedAtSql()}`
	yield* d1('secret-providers.deleteBinding', () =>
		db.batch([
			...credentialGrantCleanupStatements(db, {
				ownerId: input.userId,
				credentialIdSql: `SELECT id ${liveRowSql}`,
				credentialIdBindings: [input.userId, input.providerId],
			}),
			db.prepare(`DELETE ${liveRowSql}`).bind(input.userId, input.providerId),
		]),
	)
})

export const getSecretProviderBinding = Effect.fn(
	'secret-providers-repo.getSecretProviderBinding',
)(function* (db: D1Database, input: { userId: string; providerId: string }) {
	const row = yield* d1('secret-providers.getBinding', () =>
		db
			.prepare(
				`SELECT id, user_id, provider_id, package_id, door_credential_id,
				coalesce((SELECT name FROM secret_entries WHERE id = door_credential_id AND deleted_at IS NULL),
					door_secret_name) AS door_secret_name, config_json,
				placement_json, created_at, updated_at
			FROM secret_provider_bindings
			WHERE user_id = ? AND provider_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.providerId)
			.first<BindingRow>(),
	)
	return row ? toBindingRecord(row) : null
})

export const listSecretProviderBindings = Effect.fn(
	'secret-providers-repo.listSecretProviderBindings',
)(function* (db: D1Database, input: { userId: string }) {
	const result = yield* d1('secret-providers.listBindings', () =>
		db
			.prepare(
				`SELECT id, user_id, provider_id, package_id, door_credential_id,
				coalesce((SELECT name FROM secret_entries WHERE id = door_credential_id AND deleted_at IS NULL),
					door_secret_name) AS door_secret_name, config_json,
				placement_json, created_at, updated_at
			FROM secret_provider_bindings
			WHERE user_id = ?${andLiveDeletedAtSql()}
			ORDER BY provider_id ASC`,
			)
			.bind(input.userId)
			.all<BindingRow>(),
	)
	return (result.results ?? []).map(toBindingRecord)
})

export const insertSecretProviderGrant = Effect.fn(
	'secret-providers-repo.insertSecretProviderGrant',
)(function* (
	db: D1Database,
	input: {
		userId: string
		providerId: string
		canonicalRef: string
		packageId: string
	},
) {
	yield* d1('secret-providers.insertGrant', () =>
		db
			.prepare(
				`INSERT INTO secret_provider_grants (
				user_id, provider_id, canonical_ref, package_id, created_at
			) VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
			ON CONFLICT(user_id, provider_id, canonical_ref, package_id) DO NOTHING`,
			)
			.bind(input.userId, input.providerId, input.canonicalRef, input.packageId)
			.run(),
	)
})

export const deleteSecretProviderGrant = Effect.fn(
	'secret-providers-repo.deleteSecretProviderGrant',
)(function* (
	db: D1Database,
	input: {
		userId: string
		providerId: string
		canonicalRef: string
		packageId: string
	},
) {
	yield* d1('secret-providers.deleteGrant', () =>
		db
			.prepare(
				`DELETE FROM secret_provider_grants
			WHERE user_id = ? AND provider_id = ? AND canonical_ref = ? AND package_id = ?`,
			)
			.bind(input.userId, input.providerId, input.canonicalRef, input.packageId)
			.run(),
	)
})

export const getSecretProviderGrant = Effect.fn(
	'secret-providers-repo.getSecretProviderGrant',
)(function* (
	db: D1Database,
	input: {
		userId: string
		providerId: string
		canonicalRef: string
		packageId: string
	},
) {
	const row = yield* d1('secret-providers.getGrant', () =>
		db
			.prepare(
				`SELECT user_id, provider_id, canonical_ref, package_id, created_at
			FROM secret_provider_grants
			WHERE user_id = ? AND provider_id = ? AND canonical_ref = ? AND package_id = ?`,
			)
			.bind(input.userId, input.providerId, input.canonicalRef, input.packageId)
			.first<GrantRow>(),
	)
	return row ? toGrantRecord(row) : null
})

export const listSecretProviderGrantsForPackage = Effect.fn(
	'secret-providers-repo.listSecretProviderGrantsForPackage',
)(function* (db: D1Database, input: { userId: string; packageId: string }) {
	const result = yield* d1('secret-providers.listGrantsForPackage', () =>
		db
			.prepare(
				`SELECT user_id, provider_id, canonical_ref, package_id, created_at
			FROM secret_provider_grants
			WHERE user_id = ? AND package_id = ?
			ORDER BY provider_id ASC, canonical_ref ASC`,
			)
			.bind(input.userId, input.packageId)
			.all<GrantRow>(),
	)
	return (result.results ?? []).map(toGrantRecord)
})

export const listSecretProviderGrantsForUser = Effect.fn(
	'secret-providers-repo.listSecretProviderGrantsForUser',
)(function* (db: D1Database, input: { userId: string }) {
	const result = yield* d1('secret-providers.listGrantsForUser', () =>
		db
			.prepare(
				`SELECT user_id, provider_id, canonical_ref, package_id, created_at
			FROM secret_provider_grants
			WHERE user_id = ?
			ORDER BY provider_id ASC, canonical_ref ASC, package_id ASC`,
			)
			.bind(input.userId)
			.all<GrantRow>(),
	)
	return (result.results ?? []).map(toGrantRecord)
})
