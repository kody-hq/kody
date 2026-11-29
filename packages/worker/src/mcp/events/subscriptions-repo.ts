import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { d1, outbound } from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import {
	decryptMcpEventSubscriptionSecret,
	encryptMcpEventSubscriptionSecret,
	userMcpEventSubscriptionSecretContext,
} from '#mcp/secrets/crypto.ts'
import {
	mcpEventSecretRotationGraceMs,
	type McpEventDeliveryErrorCategory,
} from './constants.ts'

/**
 * Subscription identity: draft (principal, delivery.url, name, arguments)
 * plus the profile (ADR 0092) that granted subscribe. Kody's principal is
 * the stable user id plus the OAuth client the grant was issued to. Profile
 * is part of the id so a refresh from a different (or unrestricted) grant
 * cannot overwrite another grant's stored limits.
 */
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export type McpEventSubscriptionKey = {
	userId: OwnerId
	oauthClientId: string
	/** Profile (ADR 0092) of the subscribing credential; part of the id when set. */
	profileId?: string | null
	eventName: string
	arguments: Record<string, unknown>
	callbackUrl: string
}

export type McpEventSubscriptionRecord = {
	id: string
	userId: OwnerId
	oauthClientId: string
	profileId: string | null
	eventName: string
	argumentsJson: string
	callbackUrl: string
	refreshBefore: string | null
	verifiedAt: string | null
	active: boolean
	lastDeliveryAt: string | null
	lastError: McpEventDeliveryErrorCategory | null
	createdAt: string
	updatedAt: string
}

type McpEventSubscriptionRow = {
	id: string
	user_id: OwnerId
	oauth_client_id: string
	profile_id: string | null
	event_name: string
	arguments_json: string
	callback_url: string
	secret_encrypted: string
	previous_secret_encrypted: string | null
	previous_secret_expires_at: string | null
	refresh_before: string | null
	verified_at: string | null
	active: number
	last_delivery_at: string | null
	last_error: string | null
	created_at: string
	updated_at: string
}

const selectColumns = `id, user_id, oauth_client_id, profile_id,
	event_name, arguments_json, callback_url, secret_encrypted,
	previous_secret_encrypted, previous_secret_expires_at, refresh_before,
	verified_at, active, last_delivery_at, last_error, created_at, updated_at`

const deliveryErrorCategories: ReadonlySet<string> =
	new Set<McpEventDeliveryErrorCategory>([
		'connection_refused',
		'timeout',
		'tls_error',
		'http_4xx',
		'http_5xx',
		'challenge_failed',
	])

function toRecord(row: McpEventSubscriptionRow): McpEventSubscriptionRecord {
	return {
		id: row.id,
		userId: row.user_id,
		oauthClientId: row.oauth_client_id,
		profileId: row.profile_id ?? null,
		eventName: row.event_name,
		argumentsJson: row.arguments_json,
		callbackUrl: row.callback_url,
		refreshBefore: row.refresh_before,
		verifiedAt: row.verified_at,
		active: row.active === 1,
		lastDeliveryAt: row.last_delivery_at,
		lastError:
			row.last_error && deliveryErrorCategories.has(row.last_error)
				? (row.last_error as McpEventDeliveryErrorCategory)
				: null,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	}
}

export function canonicalMcpEventArgumentsJson(
	value: Record<string, unknown>,
): string {
	return canonicalJsonStringify(value)
}

/**
 * Deterministic `sub_` id over the canonical key. A routing handle only
 * (sent as `X-MCP-Subscription-Id`); it is never accepted as input.
 */
export const buildMcpEventSubscriptionId = Effect.fn(
	'events-repo.buildMcpEventSubscriptionId',
)(function* (key: McpEventSubscriptionKey) {
	const digest = yield* outbound(
		'crypto.subtle.digest',
		() =>
			crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode(
					canonicalJsonStringify({
						userId: key.userId,
						oauthClientId: key.oauthClientId,
						// Kept so ids minted before connection profiles were removed still match.
						connectionProfileName: null,
						...(key.profileId ? { profileId: key.profileId } : {}),
						eventName: key.eventName,
						arguments: key.arguments,
						callbackUrl: key.callbackUrl,
					}),
				),
			),
		{ timeout: Duration.seconds(10) },
	)
	return `sub_${toHex(new Uint8Array(digest)).slice(0, 32)}`
})

export const getMcpEventSubscription = Effect.fn(
	'events-repo.getMcpEventSubscription',
)(function* (input: { db: D1Database; userId: OwnerId; id: string }) {
	const row = yield* d1('events-repo.getMcpEventSubscription', () =>
		input.db
			.prepare(
				`SELECT ${selectColumns} FROM mcp_event_subscriptions
			 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.id)
			.first<McpEventSubscriptionRow>(),
	)
	return row ? toRecord(row) : null
})

export const countLiveMcpEventSubscriptionsForPrincipal = Effect.fn(
	'events-repo.countLiveMcpEventSubscriptionsForPrincipal',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	oauthClientId: string
	now: Date
}) {
	const row = yield* d1(
		'events-repo.countLiveMcpEventSubscriptionsForPrincipal',
		() =>
			input.db
				.prepare(
					`SELECT COUNT(*) AS count FROM mcp_event_subscriptions
			 WHERE user_id = ? AND oauth_client_id = ?
			   AND (refresh_before IS NULL OR refresh_before > ?)${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId, input.oauthClientId, input.now.toISOString())
				.first<{ count: number }>(),
	)
	return row?.count ?? 0
})

/**
 * Verification is cached per (principal, url, secret): a recent row for
 * this principal and callback whose current signing secret matches
 * `secret`. Secret rotation must re-challenge; URL-only cache hits would
 * skip proving the receiver still accepts the new secret.
 */
export const findRecentMcpEventCallbackVerification = Effect.fn(
	'events-repo.findRecentMcpEventCallbackVerification',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	oauthClientId: string
	callbackUrl: string
	secret: string
	verifiedSince: Date
}) {
	const rows = yield* d1(
		'events-repo.findRecentMcpEventCallbackVerification',
		() =>
			input.db
				.prepare(
					`SELECT id, secret_encrypted, verified_at FROM mcp_event_subscriptions
			 WHERE user_id = ? AND oauth_client_id = ? AND callback_url = ?
			   AND verified_at IS NOT NULL AND verified_at > ?
			${andLiveDeletedAtSql()} ORDER BY verified_at DESC`,
				)
				.bind(
					input.userId,
					input.oauthClientId,
					input.callbackUrl,
					input.verifiedSince.toISOString(),
				)
				.all<{
					id: string
					secret_encrypted: string
					verified_at: string
				}>(),
	)
	for (const row of rows.results ?? []) {
		const stored = yield* decryptMcpEventSubscriptionSecret(
			input.env,
			row.secret_encrypted,
			userMcpEventSubscriptionSecretContext(input.userId, row.id),
		).pipe(
			// Corrupt or foreign ciphertext cannot prove this secret; keep looking.
			Effect.catch(() => Effect.succeed(null)),
		)
		if (stored === input.secret) return row.verified_at
	}
	return null
})

/**
 * Idempotent create-or-refresh. Key columns are immutable; secret, grant,
 * profile binding, and verification are replaced. A changed secret keeps
 * the previous ciphertext as a co-signer for a short rotation window.
 */
export const upsertMcpEventSubscription = Effect.fn(
	'events-repo.upsertMcpEventSubscription',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	id: string
	key: McpEventSubscriptionKey
	secret: string
	refreshBefore: Date
	verifiedAt: string
	now: Date
}) {
	const context = userMcpEventSubscriptionSecretContext(
		input.key.userId,
		input.id,
	)
	const existingRow = yield* d1(
		'events-repo.upsertMcpEventSubscription.select',
		() =>
			input.db
				.prepare(
					`SELECT ${selectColumns} FROM mcp_event_subscriptions
			 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.key.userId, input.id)
				.first<McpEventSubscriptionRow>(),
	)
	let previousSecretEncrypted: string | null = null
	let previousSecretExpiresAt: string | null = null
	if (existingRow) {
		const existingSecret = yield* decryptMcpEventSubscriptionSecret(
			input.env,
			existingRow.secret_encrypted,
			context,
		)
		if (existingSecret !== input.secret) {
			previousSecretEncrypted = existingRow.secret_encrypted
			previousSecretExpiresAt = new Date(
				input.now.getTime() + mcpEventSecretRotationGraceMs,
			).toISOString()
		} else {
			previousSecretEncrypted = existingRow.previous_secret_encrypted
			previousSecretExpiresAt = existingRow.previous_secret_expires_at
		}
	}
	const secretEncrypted = yield* encryptMcpEventSubscriptionSecret(
		input.env,
		input.secret,
		context,
	)
	const nowIso = input.now.toISOString()
	yield* d1('events-repo.upsertMcpEventSubscription.upsert', () =>
		input.db
			.prepare(
				`INSERT INTO mcp_event_subscriptions (
				id, user_id, oauth_client_id, profile_id,
				event_name, arguments_json, callback_url, secret_encrypted,
				previous_secret_encrypted, previous_secret_expires_at,
				refresh_before, verified_at, active, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				profile_id = excluded.profile_id,
				secret_encrypted = excluded.secret_encrypted,
				previous_secret_encrypted = excluded.previous_secret_encrypted,
				previous_secret_expires_at = excluded.previous_secret_expires_at,
				refresh_before = excluded.refresh_before,
				verified_at = excluded.verified_at,
				active = 1,
				updated_at = excluded.updated_at`,
			)
			.bind(
				input.id,
				input.key.userId,
				input.key.oauthClientId,
				input.key.profileId ?? null,
				input.key.eventName,
				canonicalMcpEventArgumentsJson(input.key.arguments),
				input.key.callbackUrl,
				secretEncrypted,
				previousSecretEncrypted,
				previousSecretExpiresAt,
				input.refreshBefore.toISOString(),
				input.verifiedAt,
				nowIso,
				nowIso,
			)
			.run(),
	)
	const saved = yield* getMcpEventSubscription({
		db: input.db,
		userId: input.key.userId,
		id: input.id,
	})
	if (!saved) {
		return yield* Effect.fail(
			new Error(`MCP event subscription ${input.id} was not persisted.`),
		)
	}
	return saved
})

export const deleteMcpEventSubscription = Effect.fn(
	'events-repo.deleteMcpEventSubscription',
)(function* (input: { db: D1Database; userId: OwnerId; id: string }) {
	const result = yield* d1('events-repo.deleteMcpEventSubscription', () =>
		input.db
			.prepare(
				`DELETE FROM mcp_event_subscriptions WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.id)
			.run(),
	)
	return (result.meta?.changes ?? 0) > 0
})

export const deleteExpiredMcpEventSubscriptions = Effect.fn(
	'events-repo.deleteExpiredMcpEventSubscriptions',
)(function* (input: { db: D1Database; userId: OwnerId; now: Date }) {
	yield* d1('events-repo.deleteExpiredMcpEventSubscriptions', () =>
		input.db
			.prepare(
				`DELETE FROM mcp_event_subscriptions
			 WHERE user_id = ? AND refresh_before IS NOT NULL AND refresh_before <= ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.now.toISOString())
			.run(),
	)
})

/** Active, unexpired, verified subscriptions for one user's event name. */
export const listDeliverableMcpEventSubscriptions = Effect.fn(
	'events-repo.listDeliverableMcpEventSubscriptions',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	eventName: string
	now: Date
}) {
	const result = yield* d1(
		'events-repo.listDeliverableMcpEventSubscriptions',
		() =>
			input.db
				.prepare(
					`SELECT ${selectColumns} FROM mcp_event_subscriptions
			 WHERE user_id = ? AND event_name = ? AND active = 1
			   AND verified_at IS NOT NULL
			   AND (refresh_before IS NULL OR refresh_before > ?)${andLiveDeletedAtSql()}
			 ORDER BY id`,
				)
				.bind(input.userId, input.eventName, input.now.toISOString())
				.all<McpEventSubscriptionRow>(),
	)
	return (result.results ?? []).map(toRecord)
})

/** True when the stored current secret decrypts to `secret`. */
export const mcpEventSubscriptionSecretMatches = Effect.fn(
	'events-repo.mcpEventSubscriptionSecretMatches',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	id: string
	secret: string
}) {
	const row = yield* d1('events-repo.mcpEventSubscriptionSecretMatches', () =>
		input.db
			.prepare(
				`SELECT secret_encrypted FROM mcp_event_subscriptions
			 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.userId, input.id)
			.first<{ secret_encrypted: string }>(),
	)
	if (!row) return false
	const stored = yield* decryptMcpEventSubscriptionSecret(
		input.env,
		row.secret_encrypted,
		userMcpEventSubscriptionSecretContext(input.userId, input.id),
	)
	return stored === input.secret
})

/**
 * Current secret plus, inside the rotation window, the previous one (for
 * Standard Webhooks multi-signature).
 */
export const readMcpEventSubscriptionSigningSecrets = Effect.fn(
	'events-repo.readMcpEventSubscriptionSigningSecrets',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	id: string
	now: Date
}) {
	const row = yield* d1(
		'events-repo.readMcpEventSubscriptionSigningSecrets',
		() =>
			input.db
				.prepare(
					`SELECT secret_encrypted, previous_secret_encrypted, previous_secret_expires_at
			 FROM mcp_event_subscriptions WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId, input.id)
				.first<
					Pick<
						McpEventSubscriptionRow,
						| 'secret_encrypted'
						| 'previous_secret_encrypted'
						| 'previous_secret_expires_at'
					>
				>(),
	)
	if (!row) {
		return yield* Effect.fail(
			new Error(`MCP event subscription ${input.id} not found.`),
		)
	}
	const context = userMcpEventSubscriptionSecretContext(input.userId, input.id)
	const secrets = [
		yield* decryptMcpEventSubscriptionSecret(
			input.env,
			row.secret_encrypted,
			context,
		),
	]
	if (
		row.previous_secret_encrypted &&
		row.previous_secret_expires_at &&
		row.previous_secret_expires_at > input.now.toISOString()
	) {
		const previousEncrypted = row.previous_secret_encrypted
		secrets.push(
			yield* decryptMcpEventSubscriptionSecret(
				input.env,
				previousEncrypted,
				context,
			),
		)
	}
	return secrets
})

export const recordMcpEventDeliveryOutcome = Effect.fn(
	'events-repo.recordMcpEventDeliveryOutcome',
)(function* (input: {
	db: D1Database
	userId: OwnerId
	id: string
	now: Date
	outcome: { ok: true } | { ok: false; error: McpEventDeliveryErrorCategory }
}) {
	const nowIso = input.now.toISOString()
	if (input.outcome.ok) {
		yield* d1('events-repo.recordMcpEventDeliveryOutcome.ok', () =>
			input.db
				.prepare(
					`UPDATE mcp_event_subscriptions
				 SET last_delivery_at = ?, last_error = NULL, updated_at = ?
				 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(nowIso, nowIso, input.userId, input.id)
				.run(),
		)
		return
	}
	const errorCode = input.outcome.error
	yield* d1('events-repo.recordMcpEventDeliveryOutcome.error', () =>
		input.db
			.prepare(
				`UPDATE mcp_event_subscriptions
			 SET last_error = ?, updated_at = ?
			 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(errorCode, nowIso, input.userId, input.id)
			.run(),
	)
})

/**
 * Revoke cleanup. With `userId`, only that user's grant to the client is
 * gone (shared client registrations survive); without it, the client
 * registration itself was deleted and no principal can use it.
 */
export const deleteMcpEventSubscriptionsForOauthClient = Effect.fn(
	'events-repo.deleteMcpEventSubscriptionsForOauthClient',
)(function* (input: {
	db: D1Database
	oauthClientId: string
	userId?: string
}) {
	const result =
		input.userId === undefined
			? yield* d1(
					'events-repo.deleteMcpEventSubscriptionsForOauthClient.all',
					() =>
						input.db
							.prepare(
								`DELETE FROM mcp_event_subscriptions WHERE oauth_client_id = ?${andLiveDeletedAtSql()}`,
							)
							.bind(input.oauthClientId)
							.run(),
				)
			: yield* d1(
					'events-repo.deleteMcpEventSubscriptionsForOauthClient.user',
					() =>
						input.db
							.prepare(
								`DELETE FROM mcp_event_subscriptions
						 WHERE oauth_client_id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
							)
							.bind(input.oauthClientId, input.userId)
							.run(),
				)
	return result.meta?.changes ?? 0
})

/** Every grant of the user was revoked (password change / reset). */
export const deleteMcpEventSubscriptionsForUser = Effect.fn(
	'events-repo.deleteMcpEventSubscriptionsForUser',
)(function* (input: { db: D1Database; userId: OwnerId }) {
	const result = yield* d1(
		'events-repo.deleteMcpEventSubscriptionsForUser',
		() =>
			input.db
				.prepare(
					`DELETE FROM mcp_event_subscriptions WHERE user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.userId)
				.run(),
	)
	return result.meta?.changes ?? 0
})
