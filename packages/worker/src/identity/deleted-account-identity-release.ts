import * as Effect from 'effect/Effect'
import * as Clock from 'effect/Clock'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { sqlSourcesOf } from '@kody-internal/shared/state-machine.ts'
/**
 * soft-delete-read-filter: opt-out
 *
 * Finds soft-deleted accounts by design: a fresh signup that proves the same
 * email supersedes them so a deleted account never blocks its own owner.
 */
import { emailClaimState } from './email-claim-state.ts'
import { normalizeEmail } from '#worker/identity/normalize-email.ts'

const releaseClaimGuard = sqlSourcesOf(emailClaimState, 'RELEASE', ['claimed'])

/**
 * Released tombstones move email and username to values no signup can ever
 * produce (`.invalid` TLD, `~` is outside the handle alphabet) so the
 * original values are free while ids stay unique for the purge lane.
 */
const releasedEmailDomain = 'released.kody.invalid'
const releasedUsernamePrefix = '~released-'

export type ReleasableDeletedAccount = {
	id: number
	stableUserId: string
	personalOrgId: string
	username: string
}

export function isReleasedAccountEmail(email: string) {
	return email.trim().toLowerCase().endsWith(`@${releasedEmailDomain}`)
}

export function isReleasedOrgSlug(slug: string) {
	return slug.startsWith(releasedUsernamePrefix)
}

function releasedEmailFor(account: ReleasableDeletedAccount) {
	return `released-${account.id}@${releasedEmailDomain}`
}

function releasedUsernameFor(account: ReleasableDeletedAccount) {
	return `${releasedUsernamePrefix}${account.id}`
}

function releasedOrgSlugFor(orgId: string) {
	return `${releasedUsernamePrefix}${orgId}`
}

/** Soft-deleted accounts whose current address is `email`. */
export const findSoftDeletedAccountsHoldingEmail = Effect.fn(
	'deleted-account-identity-release.findSoftDeletedAccountsHoldingEmail',
)(function* (
	db: D1Database,
	email: string,
): Effect.fn.Return<Array<ReleasableDeletedAccount>, unknown> {
	const normalized = normalizeEmail(email)
	if (!normalized) return []
	const rows = yield* d1(
		'deleted-account-identity-release.findSoftDeletedAccountsHoldingEmail.all',
		() =>
			db
				.prepare(
					`SELECT id, stable_user_id, personal_org_id, username
			 FROM users
			 WHERE deleted_at IS NOT NULL AND email = ?
			 ORDER BY id`,
				)
				.bind(normalized)
				.all<{
					id: number
					stable_user_id: string
					personal_org_id: string | null
					username: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	return (rows.results ?? []).map((row) => ({
		id: row.id,
		stableUserId: row.stable_user_id,
		personalOrgId: row.personal_org_id?.trim() || row.stable_user_id,
		username: row.username,
	}))
})

/**
 * Only call once the caller proved `email` (verified provider email, a
 * mailed release link, or an admin). Supersede soft-deleted accounts holding
 * `email`: move their email and
 * username to released tombstones, release their email claims, provider
 * links, handles, personal org slug, and platform inbox addresses. Ids,
 * `deleted_at`, and every owned row stay for the purge lane (ADR 0066); the
 * account can no longer be restored once superseded.
 */
export const releaseSoftDeletedAccountsForEmail = Effect.fn(
	'deleted-account-identity-release.releaseSoftDeletedAccountsForEmail',
)(function* (db: D1Database, email: string, now?: Date) {
	now ??= new Date(yield* Clock.currentTimeMillis)
	const normalized = normalizeEmail(email)
	if (!normalized) return { releasedCount: 0, releasedUsernames: [] }
	const releasedAt = now.toISOString()
	// A deleted account's former-email claim only frees the address.
	yield* d1(
		'deleted-account-identity-release.releaseSoftDeletedAccountsForEmail.run',
		() =>
			db
				.prepare(
					`UPDATE user_email_claims
			 SET status = 'released', released_at = ?, updated_at = ?
			 WHERE email = ? AND status IN ${releaseClaimGuard}
			   AND user_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL)`,
				)
				.bind(releasedAt, releasedAt, normalized)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	const accounts = yield* findSoftDeletedAccountsHoldingEmail(db, normalized)
	return yield* releaseSoftDeletedAccounts(db, accounts, now)
})

/**
 * The soft-deleted account behind a provider connection, so a person who
 * proves the same provider identity can supersede it.
 */
export const findSoftDeletedAccountById = Effect.fn(
	'deleted-account-identity-release.findSoftDeletedAccountById',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<ReleasableDeletedAccount | null, unknown> {
	const row = yield* d1(
		'deleted-account-identity-release.findSoftDeletedAccountById.first',
		() =>
			db
				.prepare(
					`SELECT id, stable_user_id, personal_org_id, username
			 FROM users
			 WHERE id = ? AND deleted_at IS NOT NULL`,
				)
				.bind(userId)
				.first<{
					id: number
					stable_user_id: string
					personal_org_id: string | null
					username: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null
	return {
		id: row.id,
		stableUserId: row.stable_user_id,
		personalOrgId: row.personal_org_id?.trim() || row.stable_user_id,
		username: row.username,
	}
})

/** Guards each release statement against a restore racing the batch. */
const stillDeletedSql = `EXISTS (
	SELECT 1 FROM users WHERE id = ? AND deleted_at IS NOT NULL
)`

export const releaseSoftDeletedAccounts = Effect.fn(
	'deleted-account-identity-release.releaseSoftDeletedAccounts',
)(function* (
	db: D1Database,
	accounts: ReadonlyArray<ReleasableDeletedAccount>,
	now?: Date,
) {
	now ??= new Date(yield* Clock.currentTimeMillis)
	const releasedAt = now.toISOString()
	for (const account of accounts) {
		yield* d1(
			'deleted-account-identity-release.releaseSoftDeletedAccounts.batch',
			() =>
				db.batch([
					db
						.prepare(
							`UPDATE users
					 SET email = ?, username = ?, updated_at = ?
					 WHERE id = ? AND deleted_at IS NOT NULL`,
						)
						.bind(
							releasedEmailFor(account),
							releasedUsernameFor(account),
							releasedAt,
							account.id,
						),
					db
						.prepare(
							`UPDATE user_email_claims
					 SET status = 'released', released_at = ?, updated_at = ?
					 WHERE user_id = ? AND status IN ${releaseClaimGuard}
					   AND ${stillDeletedSql}`,
						)
						.bind(releasedAt, releasedAt, account.id, account.id),
					db
						.prepare(
							`DELETE FROM oauth_connections
					 WHERE user_id = ? AND ${stillDeletedSql}`,
						)
						.bind(account.id, account.id),
					db
						.prepare(
							`DELETE FROM handles
					 WHERE (
					     user_id = ?
					     OR (
					       org_id = ?
					       AND EXISTS (
					         SELECT 1 FROM orgs
					         WHERE id = ? AND deleted_at IS NOT NULL
					       )
					     )
					   )
					   AND ${stillDeletedSql}`,
						)
						.bind(
							account.stableUserId,
							account.personalOrgId,
							account.personalOrgId,
							account.id,
						),
					db
						.prepare(
							`UPDATE orgs SET slug = ?, updated_at = ?
					 WHERE id = ? AND deleted_at IS NOT NULL`,
						)
						.bind(
							releasedOrgSlugFor(account.personalOrgId),
							releasedAt,
							account.personalOrgId,
						),
					db
						.prepare(
							`UPDATE email_inbox_addresses
					 SET address = '~released-' || id || '-' || address,
					     enabled = 0,
					     updated_at = ?
					 WHERE user_id IN (?, ?)
					   AND address NOT LIKE '~released-%'
					   AND ${stillDeletedSql}`,
						)
						.bind(
							releasedAt,
							account.stableUserId,
							account.personalOrgId,
							account.id,
						),
				]),
		).pipe(Effect.mapError(outboundCause))
	}
	return {
		releasedCount: accounts.length,
		releasedUsernames: accounts
			.map((account) => account.username)
			.filter((username) => !username.startsWith(releasedUsernamePrefix)),
	}
})

export type DeletedAccountReleaseTokenResult =
	| { ok: true; userId: number; email: string; supersededDeletedAccount: true }
	| { ok: false; reason: 'expired_token' | 'not_claimed' }

/**
 * Consume a mailed release link minted for a soft-deleted account (password
 * signup cannot supersede one without proving the address). Only a link for
 * the deleted account's own current address counts; anything else (e.g. a
 * former-address link that outlived the deletion) returns null.
 */
export const consumeDeletedAccountReleaseToken = Effect.fn(
	'deleted-account-identity-release.consumeDeletedAccountReleaseToken',
)(function* (
	db: D1Database,
	tokenHash: string,
	now: Date,
): Effect.fn.Return<DeletedAccountReleaseTokenResult | null, unknown> {
	const record = yield* d1(
		'deleted-account-identity-release.consumeDeletedAccountReleaseToken.first',
		() =>
			db
				.prepare(
					`SELECT pec.id, pec.user_id, pec.email, pec.expires_at
			 FROM pending_email_claim_releases pec
			 INNER JOIN users u ON u.id = pec.user_id
			 WHERE pec.token_hash = ? AND u.deleted_at IS NOT NULL
			   AND u.email = pec.email`,
				)
				.bind(tokenHash)
				.first<{
					id: number
					user_id: number
					email: string
					expires_at: number
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!record) return null
	yield* d1(
		'deleted-account-identity-release.consumeDeletedAccountReleaseToken.run',
		() =>
			db
				.prepare(`DELETE FROM pending_email_claim_releases WHERE id = ?`)
				.bind(record.id)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if (record.expires_at < now.getTime()) {
		return { ok: false, reason: 'expired_token' }
	}
	const account = yield* findSoftDeletedAccountById(db, record.user_id)
	if (!account) return { ok: false, reason: 'not_claimed' }
	yield* releaseSoftDeletedAccounts(db, [account], now)
	return {
		ok: true,
		userId: record.user_id,
		email: record.email,
		supersededDeletedAccount: true,
	}
})
