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
import {
	andLiveDeletedAtSql,
	liveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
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

/** A subscription with its encrypted signing secrets, as stored. */
export type StoredMcpEventSubscription = McpEventSubscriptionRecord & {
	encryptedSecrets: {
		current: string
		previous: string | null
		previousExpiresAt: string | null
	}
}

export type DeliverableMcpEventSubscription = StoredMcpEventSubscription & {
	/** The OAuth client is an owned client that was revoked. */
	oauthClientRevoked: boolean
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

const columnNames = [
	'id',
	'user_id',
	'oauth_client_id',
	'profile_id',
	'event_name',
	'arguments_json',
	'callback_url',
	'secret_encrypted',
	'previous_secret_encrypted',
	'previous_secret_expires_at',
	'refresh_before',
	'verified_at',
	'active',
	'last_delivery_at',
	'last_error',
	'created_at',
	'updated_at',
] as const

const selectColumns = columnNames.join(', ')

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

function toStored(row: McpEventSubscriptionRow): StoredMcpEventSubscription {
	return {
		...toRecord(row),
		encryptedSecrets: {
			current: row.secret_encrypted,
			previous: row.previous_secret_encrypted,
			previousExpiresAt: row.previous_secret_expires_at,
		},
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
export async function buildMcpEventSubscriptionId(
	key: McpEventSubscriptionKey,
): Promise<string> {
	const digest = await crypto.subtle.digest(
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
	)
	return `sub_${toHex(new Uint8Array(digest)).slice(0, 32)}`
}

export async function getMcpEventSubscription(input: {
	db: D1Database
	userId: OwnerId
	id: string
}): Promise<StoredMcpEventSubscription | null> {
	const row = await input.db
		.prepare(
			`SELECT ${selectColumns} FROM mcp_event_subscriptions
			 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, input.id)
		.first<McpEventSubscriptionRow>()
	return row ? toStored(row) : null
}

export type McpEventSubscribeState = {
	existing: StoredMcpEventSubscription | null
	liveForPrincipal: number
	/** Latest verification of this principal's callback with this secret. */
	recentVerifiedAt: string | null
}

/**
 * Everything events/subscribe reads, in one D1 round trip: prune the user's
 * expired rows, then read the target row, the principal's live count, and
 * recent callback verifications. Verification is cached per (principal, url,
 * secret): secret rotation must re-challenge, since a URL-only cache hit would
 * skip proving the receiver still accepts the new secret.
 */
export async function readMcpEventSubscribeState(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	id: string
	key: Pick<McpEventSubscriptionKey, 'userId' | 'oauthClientId' | 'callbackUrl'>
	secret: string
	verifiedSince: Date
	now: Date
}): Promise<McpEventSubscribeState> {
	const { db, key } = input
	const nowIso = input.now.toISOString()
	const [, existingResult, countResult, verifiedResult] = await db.batch([
		db
			.prepare(
				`DELETE FROM mcp_event_subscriptions
				 WHERE user_id = ? AND refresh_before IS NOT NULL AND refresh_before <= ?${andLiveDeletedAtSql()}`,
			)
			.bind(key.userId, nowIso),
		db
			.prepare(
				`SELECT ${selectColumns} FROM mcp_event_subscriptions
				 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(key.userId, input.id),
		db
			.prepare(
				`SELECT COUNT(*) AS count FROM mcp_event_subscriptions
				 WHERE user_id = ? AND oauth_client_id = ?
				   AND (refresh_before IS NULL OR refresh_before > ?)${andLiveDeletedAtSql()}`,
			)
			.bind(key.userId, key.oauthClientId, nowIso),
		db
			.prepare(
				`SELECT id, secret_encrypted, verified_at FROM mcp_event_subscriptions
				 WHERE user_id = ? AND oauth_client_id = ? AND callback_url = ?
				   AND verified_at IS NOT NULL AND verified_at > ?
				${andLiveDeletedAtSql()} ORDER BY verified_at DESC`,
			)
			.bind(
				key.userId,
				key.oauthClientId,
				key.callbackUrl,
				input.verifiedSince.toISOString(),
			),
	])
	const existingRow = (
		existingResult?.results as Array<McpEventSubscriptionRow> | undefined
	)?.[0]
	const countRow = (
		countResult?.results as Array<{ count: number }> | undefined
	)?.[0]
	const verifiedRows =
		(verifiedResult?.results as
			| Array<{ id: string; secret_encrypted: string; verified_at: string }>
			| undefined) ?? []
	return {
		existing: existingRow ? toStored(existingRow) : null,
		liveForPrincipal: countRow?.count ?? 0,
		recentVerifiedAt: await firstVerifiedAtForSecret({
			env: input.env,
			userId: key.userId,
			rows: verifiedRows,
			secret: input.secret,
		}),
	}
}

async function firstVerifiedAtForSecret(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	rows: Array<{ id: string; secret_encrypted: string; verified_at: string }>
	secret: string
}): Promise<string | null> {
	for (const row of input.rows) {
		try {
			const stored = await decryptMcpEventSubscriptionSecret(
				input.env,
				row.secret_encrypted,
				userMcpEventSubscriptionSecretContext(input.userId, row.id),
			)
			if (stored === input.secret) return row.verified_at
		} catch (error) {
			reportHandledError(
				'find-recent-mcp-event-callback-verification-decrypt',
				error,
			)
			// Corrupt or foreign ciphertext cannot prove this secret; keep looking.
		}
	}
	return null
}

/**
 * Idempotent create-or-refresh. Key columns are immutable; secret, grant,
 * profile binding, and verification are replaced. A changed secret keeps
 * the previous ciphertext as a co-signer for a short rotation window.
 */
export async function upsertMcpEventSubscription(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	id: string
	key: McpEventSubscriptionKey
	secret: string
	refreshBefore: Date
	verifiedAt: string
	now: Date
	/** The row read before this write (`readMcpEventSubscribeState`). */
	existing: StoredMcpEventSubscription | null
}): Promise<McpEventSubscriptionRecord> {
	const context = userMcpEventSubscriptionSecretContext(
		input.key.userId,
		input.id,
	)
	let previousSecretEncrypted: string | null = null
	let previousSecretExpiresAt: string | null = null
	if (input.existing) {
		const existingSecrets = input.existing.encryptedSecrets
		const existingSecret = await decryptMcpEventSubscriptionSecret(
			input.env,
			existingSecrets.current,
			context,
		)
		if (existingSecret !== input.secret) {
			previousSecretEncrypted = existingSecrets.current
			previousSecretExpiresAt = new Date(
				input.now.getTime() + mcpEventSecretRotationGraceMs,
			).toISOString()
		} else {
			previousSecretEncrypted = existingSecrets.previous
			previousSecretExpiresAt = existingSecrets.previousExpiresAt
		}
	}
	const secretEncrypted = await encryptMcpEventSubscriptionSecret(
		input.env,
		input.secret,
		context,
	)
	const nowIso = input.now.toISOString()
	const saved = await input.db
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
				updated_at = excluded.updated_at
			WHERE ${liveDeletedAtSql('mcp_event_subscriptions')}
			RETURNING ${selectColumns}`,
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
		.first<McpEventSubscriptionRow>()
	if (!saved) {
		throw new Error(`MCP event subscription ${input.id} was not persisted.`)
	}
	return toRecord(saved)
}

export async function deleteMcpEventSubscription(input: {
	db: D1Database
	userId: OwnerId
	id: string
}): Promise<boolean> {
	const result = await input.db
		.prepare(
			`DELETE FROM mcp_event_subscriptions WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, input.id)
		.run()
	return (result.meta?.changes ?? 0) > 0
}

/**
 * Active, unexpired, verified subscriptions for one user's event name, with
 * whether each one's OAuth client is an owned client that was revoked.
 */
export async function listDeliverableMcpEventSubscriptions(input: {
	db: D1Database
	userId: OwnerId
	eventName: string
	now: Date
}): Promise<Array<DeliverableMcpEventSubscription>> {
	const result = await input.db
		.prepare(
			`SELECT ${columnNames.map((column) => `s.${column}`).join(', ')},
			   c.revoked_at IS NOT NULL AS oauth_client_revoked
			 FROM mcp_event_subscriptions s
			 LEFT JOIN user_mcp_oauth_clients c ON c.client_id = s.oauth_client_id
			 WHERE s.user_id = ? AND s.event_name = ? AND s.active = 1
			   AND s.verified_at IS NOT NULL
			   AND (s.refresh_before IS NULL OR s.refresh_before > ?)${andLiveDeletedAtSql('s')}
			 ORDER BY s.id`,
		)
		.bind(input.userId, input.eventName, input.now.toISOString())
		.all<McpEventSubscriptionRow & { oauth_client_revoked: number }>()
	return (result.results ?? []).map((row) => ({
		...toStored(row),
		oauthClientRevoked: row.oauth_client_revoked === 1,
	}))
}

/** Which of `ids` still exist (revoke paths delete rows mid fan-out). */
export async function listLiveMcpEventSubscriptionIds(input: {
	db: D1Database
	userId: OwnerId
	ids: Array<string>
}): Promise<Set<string>> {
	if (input.ids.length === 0) return new Set()
	const result = await input.db
		.prepare(
			`SELECT id FROM mcp_event_subscriptions
			 WHERE user_id = ? AND id IN (${input.ids.map(() => '?').join(', ')})${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, ...input.ids)
		.all<{ id: string }>()
	return new Set((result.results ?? []).map((row) => row.id))
}

/**
 * Current secret plus, inside the rotation window, the previous one (for
 * Standard Webhooks multi-signature).
 */
export async function decryptMcpEventSubscriptionSigningSecrets(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	subscription: StoredMcpEventSubscription
	now: Date
}): Promise<Array<string>> {
	const { subscription } = input
	const stored = subscription.encryptedSecrets
	const context = userMcpEventSubscriptionSecretContext(
		subscription.userId,
		subscription.id,
	)
	const secrets = [
		await decryptMcpEventSubscriptionSecret(input.env, stored.current, context),
	]
	if (
		stored.previous &&
		stored.previousExpiresAt &&
		stored.previousExpiresAt > input.now.toISOString()
	) {
		secrets.push(
			await decryptMcpEventSubscriptionSecret(
				input.env,
				stored.previous,
				context,
			),
		)
	}
	return secrets
}

export async function recordMcpEventDeliveryOutcome(input: {
	db: D1Database
	userId: OwnerId
	id: string
	now: Date
	outcome: { ok: true } | { ok: false; error: McpEventDeliveryErrorCategory }
}): Promise<void> {
	const nowIso = input.now.toISOString()
	if (input.outcome.ok) {
		await input.db
			.prepare(
				`UPDATE mcp_event_subscriptions
				 SET last_delivery_at = ?, last_error = NULL, updated_at = ?
				 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(nowIso, nowIso, input.userId, input.id)
			.run()
		return
	}
	await input.db
		.prepare(
			`UPDATE mcp_event_subscriptions
			 SET last_error = ?, updated_at = ?
			 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.outcome.error, nowIso, input.userId, input.id)
		.run()
}

/**
 * Revoke cleanup. With `userId`, only that user's grant to the client is
 * gone (shared client registrations survive); without it, the client
 * registration itself was deleted and no principal can use it.
 */
export async function deleteMcpEventSubscriptionsForOauthClient(input: {
	db: D1Database
	oauthClientId: string
	userId?: string
}): Promise<number> {
	const result =
		input.userId === undefined
			? await input.db
					.prepare(
						`DELETE FROM mcp_event_subscriptions WHERE oauth_client_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(input.oauthClientId)
					.run()
			: await input.db
					.prepare(
						`DELETE FROM mcp_event_subscriptions
						 WHERE oauth_client_id = ? AND user_id = ?${andLiveDeletedAtSql()}`,
					)
					.bind(input.oauthClientId, input.userId)
					.run()
	return result.meta?.changes ?? 0
}

/** Every grant of the user was revoked (password change / reset). */
export async function deleteMcpEventSubscriptionsForUser(input: {
	db: D1Database
	userId: OwnerId
}): Promise<number> {
	const result = await input.db
		.prepare(
			`DELETE FROM mcp_event_subscriptions WHERE user_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId)
		.run()
	return result.meta?.changes ?? 0
}
