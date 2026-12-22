import {
	personIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { OrgRole } from '@kody-internal/shared/request-context.ts'
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import {
	decryptMcpEventSubscriptionSecret,
	encryptMcpEventSubscriptionSecret,
	userMcpEventSubscriptionSecretContext,
} from '#worker/secrets/crypto.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	andActiveOrgSql,
	andLiveDeletedAtSql,
} from '#worker/soft-delete/live-sql.ts'
import {
	mcpEventSecretRotationGraceMs,
	type McpEventDeliveryErrorCategory,
} from './constants.ts'

/**
 * Subscription identity: person, OAuth client, event name, arguments, and
 * callback URL, scoped to the team org and subscribing profile (ADR 0092)
 * when either is present.
 */
export type McpEventSubscriptionKey = {
	userId: OwnerId
	teamOrgId?: OwnerId | null
	oauthClientId: string
	oauthGrantId?: string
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

type McpEventSubscriptionEncryptedSecrets = {
	current: string
	previous: string | null
	previousExpiresAt: string | null
}

export type DeliverableMcpEventSubscription = McpEventSubscriptionRecord & {
	encryptedSecrets: McpEventSubscriptionEncryptedSecrets
	/** The OAuth client is an owned client that was revoked. */
	oauthClientRevoked: boolean
}

export type TeamMcpEventSubscription = DeliverableMcpEventSubscription & {
	personId: PersonId
	featureFlagUserId: number
	orgSlug: string
	role: OrgRole
}

type McpEventSubscriptionRow = {
	id: string
	user_id: OwnerId
	oauth_client_id: string
	oauth_grant_id: string | null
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
	'oauth_grant_id',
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

function canonicalMcpEventArgumentsJson(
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
				...(key.teamOrgId ? { teamOrgId: key.teamOrgId } : {}),
				oauthClientId: key.oauthClientId,
				...(key.oauthGrantId ? { oauthGrantId: key.oauthGrantId } : {}),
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

const selectByIdSql = `SELECT ${selectColumns} FROM mcp_event_subscriptions
	 WHERE user_id = ? AND id = ?${andLiveDeletedAtSql()}`

export async function getMcpEventSubscription(input: {
	db: D1Database
	userId: OwnerId
	id: string
}): Promise<McpEventSubscriptionRecord | null> {
	const row = await input.db
		.prepare(selectByIdSql)
		.bind(input.userId, input.id)
		.first<McpEventSubscriptionRow>()
	return row ? toRecord(row) : null
}

/** A subscription row as subscribe read it, with the presented secret compared. */
export type StoredMcpEventSubscription = {
	record: McpEventSubscriptionRecord
	/** True when the stored current secret decrypts to the presented secret. */
	secretMatches: boolean
	secretEncrypted: string
	previousSecretEncrypted: string | null
	previousSecretExpiresAt: string | null
}

/**
 * Everything subscribe reads before deciding, in one D1 round trip: prune
 * the user's expired rows, then read the subscription row and the
 * principal's live count (both see the prune).
 */
export async function loadMcpEventSubscriptionForSubscribe(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	key: McpEventSubscriptionKey
	id: string
	legacyId?: string
	secret: string
	now: Date
}): Promise<{
	existing: StoredMcpEventSubscription | null
	livePrincipalSubscriptions: number
}> {
	const { userId, oauthClientId, teamOrgId } = input.key
	const nowIso = input.now.toISOString()
	const [, rowResult, countResult] = await input.db.batch([
		input.db
			.prepare(
				`DELETE FROM mcp_event_subscriptions
				 WHERE user_id = ? AND refresh_before IS NOT NULL AND refresh_before <= ?${andLiveDeletedAtSql()}`,
			)
			.bind(userId, nowIso),
		input.legacyId
			? input.db
					.prepare(
						`SELECT ${selectColumns} FROM mcp_event_subscriptions
						 WHERE user_id = ? AND (id = ? OR (id = ? AND
						   (oauth_grant_id IS NULL OR oauth_grant_id = ?)))${andLiveDeletedAtSql()}
						 ORDER BY (id = ?) DESC LIMIT 1`,
					)
					.bind(
						userId,
						input.id,
						input.legacyId,
						input.key.oauthGrantId ?? null,
						input.id,
					)
			: input.db.prepare(selectByIdSql).bind(userId, input.id),
		input.db
			.prepare(
				`SELECT COUNT(*) AS count FROM mcp_event_subscriptions
				 WHERE user_id = ? AND oauth_client_id = ? AND team_org_id IS ?
				   AND (refresh_before IS NULL OR refresh_before > ?)${andLiveDeletedAtSql()}`,
			)
			.bind(userId, oauthClientId, teamOrgId ?? null, nowIso),
	])
	const row =
		(rowResult?.results as Array<McpEventSubscriptionRow> | undefined)?.[0] ??
		null
	const livePrincipalSubscriptions =
		(countResult?.results as Array<{ count: number }> | undefined)?.[0]
			?.count ?? 0
	return {
		existing: row
			? await toStoredSubscription({ ...input, id: row.id }, row)
			: null,
		livePrincipalSubscriptions,
	}
}

async function toStoredSubscription(
	input: {
		env: Pick<Env, 'SECRET_STORE_KEY'>
		key: McpEventSubscriptionKey
		id: string
		secret: string
	},
	row: McpEventSubscriptionRow,
): Promise<StoredMcpEventSubscription> {
	const storedSecret = await decryptMcpEventSubscriptionSecret(
		input.env,
		row.secret_encrypted,
		userMcpEventSubscriptionSecretContext(input.key.userId, input.id),
	)
	return {
		record: toRecord(row),
		secretMatches: storedSecret === input.secret,
		secretEncrypted: row.secret_encrypted,
		previousSecretEncrypted: row.previous_secret_encrypted,
		previousSecretExpiresAt: row.previous_secret_expires_at,
	}
}

/**
 * Verification is cached per (principal, url, secret): a recent row for
 * this principal and callback whose current signing secret matches
 * `secret`. Secret rotation must re-challenge; URL-only cache hits would
 * skip proving the receiver still accepts the new secret.
 */
export async function findRecentMcpEventCallbackVerification(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	userId: OwnerId
	oauthClientId: string
	callbackUrl: string
	secret: string
	verifiedSince: Date
}): Promise<string | null> {
	const rows = await input.db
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
		}>()
	for (const row of rows.results ?? []) {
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
 * profile binding, and verification are replaced. created_at marks the start
 * of a continuous opt-in. Verifying a URL can precede it (cached verification)
 * or follow it (renewal). A changed secret keeps
 * the previous ciphertext as a co-signer for a short rotation window.
 * `existing` is the row subscribe loaded. The write only applies while the
 * stored secret is still the one loaded; if another write replaced it, the
 * row is read again and the write retried, so rotation always builds on the
 * secret current at write time.
 */
export async function upsertMcpEventSubscription(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	id: string
	key: McpEventSubscriptionKey
	secret: string
	existing: StoredMcpEventSubscription | null
	refreshBefore: Date
	verifiedAt: string
	now: Date
}): Promise<McpEventSubscriptionRecord> {
	let existing = input.existing
	for (let attempt = 0; attempt < maxUpsertAttempts; attempt++) {
		const saved = await writeMcpEventSubscription({ ...input, existing })
		if (saved) return toRecord(saved)
		const row = await input.db
			.prepare(selectByIdSql)
			.bind(input.key.userId, input.id)
			.first<McpEventSubscriptionRow>()
		if (row?.oauth_grant_id && row.oauth_grant_id !== input.key.oauthGrantId)
			break
		existing = row ? await toStoredSubscription(input, row) : null
	}
	throw new Error(
		`MCP event subscription ${input.id} kept changing during refresh.`,
	)
}

const maxUpsertAttempts = 3

async function writeMcpEventSubscription(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY'>
	id: string
	key: McpEventSubscriptionKey
	secret: string
	existing: StoredMcpEventSubscription | null
	refreshBefore: Date
	verifiedAt: string
	now: Date
}): Promise<McpEventSubscriptionRow | null> {
	const { existing } = input
	let previousSecretEncrypted: string | null = null
	let previousSecretExpiresAt: string | null = null
	if (existing && !existing.secretMatches) {
		previousSecretEncrypted = existing.secretEncrypted
		previousSecretExpiresAt = new Date(
			input.now.getTime() + mcpEventSecretRotationGraceMs,
		).toISOString()
	} else if (existing) {
		previousSecretEncrypted = existing.previousSecretEncrypted
		previousSecretExpiresAt = existing.previousSecretExpiresAt
	}
	// Fresh ciphertext on every write keeps the swap check below unique per write.
	const secretEncrypted = await encryptMcpEventSubscriptionSecret(
		input.env,
		input.secret,
		userMcpEventSubscriptionSecretContext(input.key.userId, input.id),
	)
	const nowIso = input.now.toISOString()
	return input.db
		.prepare(
			`INSERT INTO mcp_event_subscriptions (
					id, user_id, team_org_id, oauth_client_id, oauth_grant_id, profile_id,
				event_name, arguments_json, callback_url, secret_encrypted,
				previous_secret_encrypted, previous_secret_expires_at,
				refresh_before, verified_at, active, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 1, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				oauth_grant_id = excluded.oauth_grant_id,
				profile_id = excluded.profile_id,
				secret_encrypted = excluded.secret_encrypted,
				previous_secret_encrypted = ?,
				previous_secret_expires_at = ?,
				refresh_before = excluded.refresh_before,
				verified_at = excluded.verified_at,
				created_at = CASE WHEN mcp_event_subscriptions.active=1
					AND mcp_event_subscriptions.verified_at IS NOT NULL
					AND (mcp_event_subscriptions.refresh_before IS NULL
						OR mcp_event_subscriptions.refresh_before > excluded.created_at)
					THEN mcp_event_subscriptions.created_at ELSE excluded.created_at END,
				active = 1,
				updated_at = excluded.updated_at
			WHERE mcp_event_subscriptions.secret_encrypted IS ?
			  AND (mcp_event_subscriptions.oauth_grant_id IS NULL
			   OR mcp_event_subscriptions.oauth_grant_id = excluded.oauth_grant_id)
			RETURNING ${selectColumns}`,
		)
		.bind(
			input.id,
			input.key.userId,
			input.key.teamOrgId ?? null,
			input.key.oauthClientId,
			input.key.oauthGrantId ?? null,
			input.key.profileId ?? null,
			input.key.eventName,
			canonicalMcpEventArgumentsJson(input.key.arguments),
			input.key.callbackUrl,
			secretEncrypted,
			input.refreshBefore.toISOString(),
			input.verifiedAt,
			nowIso,
			nowIso,
			previousSecretEncrypted,
			previousSecretExpiresAt,
			existing?.secretEncrypted ?? null,
		)
		.first<McpEventSubscriptionRow>()
}

export async function deleteMcpEventSubscription(input: {
	db: D1Database
	userId: OwnerId
	id: string
	legacy?: { id: string; grantId: string }
}): Promise<boolean> {
	const result = await input.db
		.prepare(
			`DELETE FROM mcp_event_subscriptions WHERE user_id = ?
			 AND (id = ? OR (id = ? AND (oauth_grant_id IS NULL OR oauth_grant_id = ?)))${andLiveDeletedAtSql()}`,
		)
		.bind(
			input.userId,
			input.id,
			input.legacy?.id ?? null,
			input.legacy?.grantId ?? null,
		)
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
	matchingArguments?: Record<string, unknown>
	subscribedBy?: string
	onlyId?: string
	now: Date
}): Promise<Array<DeliverableMcpEventSubscription>> {
	const result = await input.db
		.prepare(
			`SELECT ${columnNames.map((column) => `s.${column}`).join(', ')},
			   c.revoked_at IS NOT NULL AS oauth_client_revoked
			 FROM mcp_event_subscriptions s
			 LEFT JOIN user_mcp_oauth_clients c ON c.client_id = s.oauth_client_id
			 WHERE s.user_id = ? AND s.team_org_id IS NULL
			   AND s.event_name = ? AND s.active = 1
			   AND s.arguments_json IN ('{}', ?)
			   AND s.verified_at IS NOT NULL
			   ${input.subscribedBy ? 'AND s.created_at <= ?' : ''}
			   ${input.onlyId ? 'AND s.id = ?' : ''}
			   AND (s.refresh_before IS NULL OR s.refresh_before > ?)${andLiveDeletedAtSql('s')}
			 ORDER BY s.id`,
		)
		.bind(
			input.userId,
			input.eventName,
			canonicalMcpEventArgumentsJson(input.matchingArguments ?? {}),
			...(input.subscribedBy ? [input.subscribedBy] : []),
			...(input.onlyId ? [input.onlyId] : []),
			input.now.toISOString(),
		)
		.all<McpEventSubscriptionRow & { oauth_client_revoked: number }>()
	return (result.results ?? []).map(toDeliverableSubscription)
}

function toDeliverableSubscription(
	row: McpEventSubscriptionRow & { oauth_client_revoked: number },
): DeliverableMcpEventSubscription {
	return {
		...toRecord(row),
		encryptedSecrets: {
			current: row.secret_encrypted,
			previous: row.previous_secret_encrypted,
			previousExpiresAt: row.previous_secret_expires_at,
		},
		oauthClientRevoked: row.oauth_client_revoked === 1,
	}
}

const liveTeamSubscriptionsSql = `SELECT ${columnNames.map((column) => `s.${column}`).join(', ')},
	   0 AS oauth_client_revoked, u.id AS feature_flag_user_id,
	   u.stable_user_id AS person_id,
	   o.slug AS org_slug, m.role
	 FROM mcp_event_subscriptions s
	 JOIN orgs o ON o.id = s.team_org_id${andActiveOrgSql('o')}
	 JOIN org_memberships m ON m.org_id = s.team_org_id
	   AND m.user_id = s.user_id${andLiveDeletedAtSql('m')}
	 JOIN users u ON u.stable_user_id = s.user_id
	   AND u.suspended_at IS NULL AND u.deleting_at IS NULL${andLiveDeletedAtSql('u')}
	 LEFT JOIN user_mcp_oauth_clients c ON c.client_id = s.oauth_client_id
	 WHERE s.team_org_id = ? AND s.event_name = ?
	   AND s.arguments_json IN ('{}', ?)
	   AND o.deleting_at IS NULL AND c.revoked_at IS NULL
	   AND s.active = 1 AND s.verified_at IS NOT NULL
	   AND (s.refresh_before IS NULL OR s.refresh_before > ?)${andLiveDeletedAtSql('s')}`

type TeamMcpEventSubscriptionScope = {
	db: D1Database
	orgId: OwnerId
	eventName: string
	/** Match either an unfiltered subscription or this exact filter before paging. */
	matchingArguments?: Record<string, unknown>
	subscribedBy?: string
	/** Apply narrow audiences before the per-event candidate limit. */
	recipientUserIds?: Array<string>
	now: Date
}

/** Indexed candidates with current membership, not a roster-wide scan. */
export async function listTeamMcpEventSubscriptionPage(
	input: TeamMcpEventSubscriptionScope & {
		onlyId?: string
		afterId: string
		limit: number
	},
) {
	if (input.onlyId)
		return readTeamMcpEventSubscriptions(input, 'AND s.id = ?', [input.onlyId])
	return readTeamMcpEventSubscriptions(
		input,
		'AND s.id > ? ORDER BY s.id LIMIT ?',
		[input.afterId, input.limit],
	)
}

export async function listLiveTeamMcpEventSubscriptions(
	input: TeamMcpEventSubscriptionScope & {
		ids: Array<string>
	},
) {
	if (input.ids.length === 0) return []
	return readTeamMcpEventSubscriptions(
		input,
		`AND s.id IN (${input.ids.map(() => '?').join(', ')})`,
		input.ids,
	)
}

async function readTeamMcpEventSubscriptions(
	input: TeamMcpEventSubscriptionScope,
	selection: string,
	params: Array<string | number>,
): Promise<Array<TeamMcpEventSubscription>> {
	const audience = input.recipientUserIds
		? 'AND s.user_id IN (SELECT value FROM json_each(?))'
		: ''
	const result = await input.db
		.prepare(
			`${liveTeamSubscriptionsSql} ${audience} ${input.subscribedBy ? 'AND s.created_at <= ?' : ''} ${selection}`,
		)
		.bind(
			input.orgId,
			input.eventName,
			canonicalMcpEventArgumentsJson(input.matchingArguments ?? {}),
			input.now.toISOString(),
			...(input.recipientUserIds
				? [JSON.stringify(input.recipientUserIds)]
				: []),
			...(input.subscribedBy ? [input.subscribedBy] : []),
			...params,
		)
		.all<
			McpEventSubscriptionRow & {
				oauth_client_revoked: number
				feature_flag_user_id: number
				person_id: string
				org_slug: string
				role: OrgRole
			}
		>()
	return (result.results ?? []).map((row) => ({
		...toDeliverableSubscription(row),
		personId: personIdFromStored(row.person_id),
		featureFlagUserId: row.feature_flag_user_id,
		orgSlug: row.org_slug,
		role: row.role,
	}))
}

/** Recheck expiry and revocation after earlier delivery chunks may have waited. */
export async function listLiveMcpEventSubscriptionIds(input: {
	db: D1Database
	userId: OwnerId
	ids: Array<string>
	subscribedBy?: string
	now: Date
}): Promise<Set<string>> {
	if (input.ids.length === 0) return new Set()
	const result = await input.db
		.prepare(
			`SELECT id FROM mcp_event_subscriptions s
			 WHERE user_id = ? AND id IN (${input.ids.map(() => '?').join(', ')})${andLiveDeletedAtSql('s')}
			   AND s.active = 1 AND s.verified_at IS NOT NULL
			   ${input.subscribedBy ? 'AND s.created_at <= ?' : ''}
			   AND (s.refresh_before IS NULL OR s.refresh_before > ?)
			   AND NOT EXISTS (
			     SELECT 1 FROM user_mcp_oauth_clients c
			     WHERE c.client_id = s.oauth_client_id AND c.revoked_at IS NOT NULL
			   )`,
		)
		.bind(
			input.userId,
			...input.ids,
			...(input.subscribedBy ? [input.subscribedBy] : []),
			input.now.toISOString(),
		)
		.all<{ id: string }>()
	return new Set((result.results ?? []).map((row) => row.id))
}

/**
 * Current secret plus, inside the rotation window, the previous one (for
 * Standard Webhooks multi-signature).
 */
export async function decryptMcpEventSubscriptionSigningSecrets(input: {
	env: Pick<Env, 'SECRET_STORE_KEY'>
	subscription: Pick<
		DeliverableMcpEventSubscription,
		'id' | 'userId' | 'encryptedSecrets'
	>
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

export async function deleteMcpEventSubscriptionsForOauthGrant(input: {
	db: D1Database
	oauthClientId: string
	userId: OwnerId
	grantId: string
}): Promise<void> {
	await input.db
		.prepare(
			`DELETE FROM mcp_event_subscriptions
			 WHERE user_id = ? AND oauth_client_id = ? AND oauth_grant_id = ?${andLiveDeletedAtSql()}`,
		)
		.bind(input.userId, input.oauthClientId, input.grantId)
		.run()
}

export async function deleteLegacyTeamMcpEventSubscriptionsForOauthClient(input: {
	db: D1Database
	oauthClientId: string
	userId: OwnerId
	orgId: OwnerId
}): Promise<void> {
	await input.db
		.prepare(
			`DELETE FROM mcp_event_subscriptions
			 WHERE team_org_id = ? AND user_id = ? AND oauth_client_id = ?
			   AND oauth_grant_id IS NULL${andLiveDeletedAtSql()}`,
		)
		.bind(input.orgId, input.userId, input.oauthClientId)
		.run()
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
