import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Fiber from 'effect/Fiber'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	d1,
	durableObject,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { recordMarketingVerifiedAccount } from '#worker/newsletter/consent-outbox.ts'
import { onEmailVerified } from '#worker/identity/email-verified.ts'
import { resolveTransactionalEmailConfig } from '#app/email/sender-config.ts'
import { sendGatedTransactionalEmail } from '#worker/email/transactional-send-policy.ts'
import { personalOrgId } from '@kody-internal/shared/owner-person-ids.ts'
import { scheduleFounderWelcomeEmail } from '#app/founder-welcome-email.ts'
import { auditDatabaseFromEnv, logAuditEvent } from '#worker/audit-log.ts'
import { maybeGrantSignupWelcomeCredits } from '#worker/billing/signup-welcome-credits.ts'
import { isUsernameClaimedInIdentity } from '#worker/identity/generated-username.ts'
import {
	getEffectiveUsernameValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import { buildMemoryEmbedTextFromRow } from '#mcp/memory/memory-embed.ts'
import {
	deleteMemoryVector,
	upsertMemoryVector,
} from '#mcp/memory/memory-vectorize.ts'
import type { McpMemoryRow } from '#mcp/memory/types.ts'
import { runOrgResourceTransfer } from '#worker/org-transfer/apply.ts'
import { defaultOrgTransferEffects } from '#worker/org-transfer/effects.ts'
import { runLogRpc } from '#worker/run-records/service.ts'
import { hardDeleteLivePersonWithOrgs } from '#worker/orgs/hard-purge.ts'
import {
	assertUserDeleteNotBlockedAsSoleOwner,
	soleOwnerWithOtherMembersReason,
	UserDeleteBlockedSoleOwnerError,
} from '#worker/orgs/soft-delete.ts'
import { scheduleGuestClaimedEvent } from '#worker/identity/schedule-user-lifecycle-event.ts'
import type {
	GuestClaimCounts,
	GuestClaimMethod,
} from '#worker/identity/user-lifecycle-subscription-event.ts'
import {
	guestConversionStatements,
	guestPhase,
	type GuestAccount,
} from './guest-accounts.ts'

export type GuestClaimErrorCode =
	| 'already_claimed'
	| 'deleted'
	| 'username_invalid'
	| 'username_taken'
	| 'email_taken'
	| 'no_account'
	| 'merge_blocked'

export class GuestClaimError extends Error {
	readonly code: GuestClaimErrorCode
	constructor(code: GuestClaimErrorCode, message: string) {
		super(message)
		this.name = 'GuestClaimError'
		this.code = code
	}
}

/** How the person claimed, for the `user.guest_claimed` admin event. */
type GuestClaimVia = {
	method?: GuestClaimMethod
	provider?: string | null
}

export type GuestClaimTarget = {
	dbUserId: number
	personId: string
	personalOrgId: string
	username: string
	email: string
}

export type GuestClaimResult = {
	mode: 'new' | 'merge'
	username: string
	personId: string
	personalOrgId: string
	renamedPackages: Array<{ from: string; to: string }>
}

type GuestUserRow = {
	id: number
	stable_user_id: string
	username: string
	personal_org_id: string | null
}

/** The guest user row while the guest is still claimable. */
export const readClaimableGuestUser = Effect.fn(
	'guest/guest-claim.readClaimableGuestUser',
)(function* (
	db: D1Database,
	guest: GuestAccount,
): Effect.fn.Return<GuestUserRow, unknown> {
	if (guest.claimedAt) {
		return yield* Effect.fail(
			new GuestClaimError(
				'already_claimed',
				'This guest account was already claimed.',
			),
		)
	}
	const row = yield* d1('guest/guest-claim.readClaimableGuestUser.first', () =>
		db
			.prepare(
				`SELECT id, stable_user_id, username, personal_org_id FROM users
			 WHERE stable_user_id = ? AND deleted_at IS NULL AND guest_expires_at IS NOT NULL`,
			)
			.bind(guest.personId)
			.first<GuestUserRow>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return yield* Effect.fail(
			new GuestClaimError('deleted', 'This guest account no longer exists.'),
		)
	}
	return row
})

export const assertClaimUsernameAvailable = Effect.fn(
	'guest/guest-claim.assertClaimUsernameAvailable',
)(function* (env: Env, username: string, guestPersonId: string) {
	const normalized = normalizeUsername(username)
	const invalid = normalized
		? yield* legacy(
				'guest/guest-claim.assertClaimUsernameAvailable.getEffectiveUsernameValidationError',
				() => getEffectiveUsernameValidationError(normalized, env),
			)
		: 'Pick a username.'
	if (!normalized || invalid) {
		return yield* Effect.fail(
			new GuestClaimError('username_invalid', invalid ?? 'Pick a username.'),
		)
	}
	if (
		yield* legacy(
			'guest/guest-claim.assertClaimUsernameAvailable.isUsernameClaimedInIdentity',
			() =>
				isUsernameClaimedInIdentity(env.APP_DB, normalized, {
					exceptStableUserId: guestPersonId,
				}),
		)
	) {
		return yield* Effect.fail(
			new GuestClaimError(
				'username_taken',
				`The username ${normalized} is taken. Pick another one.`,
			),
		)
	}
	return normalized
})

/** A live, verified, non-guest account for this email, if any. */
export const findClaimTargetByEmail = Effect.fn(
	'guest/guest-claim.findClaimTargetByEmail',
)(function* (
	db: D1Database,
	email: string,
): Effect.fn.Return<GuestClaimTarget | null, unknown> {
	const row = yield* d1('guest/guest-claim.findClaimTargetByEmail.first', () =>
		db
			.prepare(
				`SELECT id, stable_user_id, username, personal_org_id, email FROM users
			 WHERE email = ? AND deleted_at IS NULL AND deleting_at IS NULL
			   AND guest_expires_at IS NULL AND email_verified_at IS NOT NULL`,
			)
			.bind(email)
			.first<GuestUserRow & { email: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return row ? claimTargetFromRow(row) : null
})

export const findClaimTargetByDbId = Effect.fn(
	'guest/guest-claim.findClaimTargetByDbId',
)(function* (
	db: D1Database,
	dbUserId: number,
): Effect.fn.Return<GuestClaimTarget | null, unknown> {
	const row = yield* d1('guest/guest-claim.findClaimTargetByDbId.first', () =>
		db
			.prepare(
				`SELECT id, stable_user_id, username, personal_org_id, email FROM users
			 WHERE id = ? AND deleted_at IS NULL AND deleting_at IS NULL
			   AND guest_expires_at IS NULL AND email_verified_at IS NOT NULL`,
			)
			.bind(dbUserId)
			.first<GuestUserRow & { email: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return row ? claimTargetFromRow(row) : null
})

function claimTargetFromRow(
	row: GuestUserRow & { email: string },
): GuestClaimTarget {
	return {
		dbUserId: row.id,
		personId: row.stable_user_id,
		personalOrgId:
			row.personal_org_id ?? personalOrgId(row.stable_user_id as never),
		username: row.username,
		email: row.email,
	}
}

/**
 * Claim into a new account: the guest becomes a regular account in place,
 * so its OAuth grants and CLI logins keep working untouched.
 */
export const convertGuestInPlace = Effect.fn(
	'guest/guest-claim.convertGuestInPlace',
)(function* (
	input: {
		env: Env
		guest: GuestAccount
		email: string
		username: string
		displayName?: string | null
		now?: Date
	} & GuestClaimVia,
): Effect.fn.Return<GuestClaimResult, unknown> {
	const { env, guest } = input
	const db = env.APP_DB
	const pendingCounts = yield* Effect.forkChild(guestClaimCounts(env, guest))
	const user = yield* readClaimableGuestUser(db, guest)
	const username = yield* assertClaimUsernameAvailable(
		env,
		input.username,
		guest.personId,
	)
	if (yield* findClaimTargetByEmail(db, input.email)) {
		return yield* Effect.fail(
			new GuestClaimError(
				'email_taken',
				'That email already has a Kody account. Claim into that account instead.',
			),
		)
	}
	const counts = yield* Fiber.join(pendingCounts)
	const claimDate = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const now = claimDate.toISOString()
	const orgId = guest.personalOrgId
	const statements = [
		db
			.prepare(
				`UPDATE users
				 SET username = ?, email = ?, email_verified_at = ?, guest_expires_at = NULL,
				     display_name = COALESCE(?, display_name), updated_at = ?
				 WHERE id = ? AND guest_expires_at IS NOT NULL AND deleted_at IS NULL`,
			)
			.bind(
				username,
				input.email,
				now,
				input.displayName ?? null,
				now,
				user.id,
			),
		db
			.prepare(
				`UPDATE orgs
				 SET slug = ?, display_name = COALESCE(?, display_name), profile_visibility = 'public',
				     signup_welcome_credits_pending = 1, updated_at = ?
				 WHERE id = ? AND deleted_at IS NULL AND changes() > 0
				   AND EXISTS (
				     SELECT 1 FROM users
				     WHERE id = ? AND username = ? AND guest_expires_at IS NULL AND deleted_at IS NULL
				   )`,
			)
			.bind(username, input.displayName ?? null, now, orgId, user.id, username),
		db
			.prepare(
				`UPDATE handles SET handle = ?
				 WHERE handle = ? AND org_id = ? AND changes() > 0
				   AND EXISTS (
				     SELECT 1 FROM users
				     WHERE id = ? AND username = ? AND guest_expires_at IS NULL AND deleted_at IS NULL
				   )`,
			)
			.bind(username, user.username, orgId, user.id, username),
		...guestConversionStatements(db, {
			personId: guest.personId,
			orgId,
			now,
		}),
	]
	const results = yield* d1('guest/guest-claim.convertGuestInPlace.batch', () =>
		db.batch(statements),
	).pipe(Effect.mapError(outboundCause))
	if ((results[0]?.meta.changes ?? 0) === 0) {
		return yield* Effect.fail(
			new GuestClaimError(
				'already_claimed',
				'This guest account was already claimed.',
			),
		)
	}
	yield* legacy(
		'guest/guest-claim.convertGuestInPlace.maybeGrantSignupWelcomeCredits',
		() => maybeGrantSignupWelcomeCredits({ db, userId: orgId }),
	)
	void (yield* Effect.gen(function* () {
		const outboundArg1 = yield* guestPhase(guest.expiresAt)
		return yield* legacy(
			'guest/guest-claim.convertGuestInPlace.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'guest_account_claimed',
					result: 'success',
					email: input.email,
					reason: `mode=new;phase=${outboundArg1}`,
				}),
		)
	}))
	scheduleGuestClaimedEvent({
		env,
		mode: 'new',
		method: input.method ?? 'agent',
		provider: input.provider ?? null,
		user: { id: guest.personId, username, email: input.email },
		guest: yield* guestClaimedSnapshot(guest, user, claimDate),
		claimedAt: now,
		counts,
		renamedPackages: 0,
	})
	scheduleFounderWelcomeEmail({
		env,
		email: input.email,
		stableUserId: guest.personId,
	})
	yield* legacy(
		'guest/guest-claim.convertGuestInPlace.recordMarketingVerifiedAccount',
		() => recordMarketingVerifiedAccount({ env, stableUserId: guest.personId }),
	)
	yield* legacy('guest/guest-claim.convertGuestInPlace.onEmailVerified', () =>
		onEmailVerified({ env, stableUserId: guest.personId }),
	)
	return {
		mode: 'new',
		username,
		personId: guest.personId,
		personalOrgId: orgId,
		renamedPackages: [],
	}
})

const renameClashingPackages = Effect.fn(
	'guest/guest-claim.renameClashingPackages',
)(function* (db: D1Database, fromOrgId: string, toOrgId: string) {
	const clashes = yield* d1(
		'guest/guest-claim.renameClashingPackages.all',
		() =>
			db
				.prepare(
					`SELECT id, kody_id FROM saved_packages
			 WHERE user_id = ? AND deleted_at IS NULL
			   AND kody_id IN (SELECT kody_id FROM saved_packages WHERE user_id = ? AND deleted_at IS NULL)`,
				)
				.bind(fromOrgId, toOrgId)
				.all<{ id: string; kody_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const renamed: Array<{ from: string; to: string }> = []
	for (const row of clashes.results ?? []) {
		for (let attempt = 1; attempt < 50; attempt++) {
			const candidate =
				attempt === 1
					? `${row.kody_id}-guest`
					: `${row.kody_id}-guest-${attempt}`
			const taken = yield* d1(
				'guest/guest-claim.renameClashingPackages.first',
				() =>
					db
						.prepare(
							`SELECT 1 AS present FROM saved_packages
					 WHERE kody_id = ? AND user_id IN (?, ?) AND deleted_at IS NULL`,
						)
						.bind(candidate, fromOrgId, toOrgId)
						.first<{ present: number }>(),
			).pipe(Effect.mapError(outboundCause))
			if (taken) continue
			yield* d1('guest/guest-claim.renameClashingPackages.run', () =>
				db
					.prepare(
						`UPDATE saved_packages SET kody_id = ? WHERE id = ? AND deleted_at IS NULL`,
					)
					.bind(candidate, row.id)
					.run(),
			).pipe(Effect.mapError(outboundCause))
			renamed.push({ from: row.kody_id, to: candidate })
			break
		}
	}
	return renamed
})

const moveMemories = Effect.fn('guest/guest-claim.moveMemories')(function* (
	env: Env,
	fromOrgId: string,
	toOrgId: string,
) {
	const db = env.APP_DB
	const rows = yield* d1('guest/guest-claim.moveMemories.all', () =>
		db
			.prepare(
				`SELECT * FROM mcp_memories WHERE user_id = ? AND deleted_at IS NULL`,
			)
			.bind(fromOrgId)
			.all<McpMemoryRow>(),
	).pipe(Effect.mapError(outboundCause))
	yield* d1('guest/guest-claim.moveMemories.batch', () =>
		db.batch([
			db
				.prepare(
					`UPDATE mcp_memories SET user_id = ? WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(toOrgId, fromOrgId),
			db
				.prepare(
					`UPDATE mcp_memory_conversation_suppressions SET user_id = ? WHERE user_id = ?`,
				)
				.bind(toOrgId, fromOrgId),
		]),
	).pipe(Effect.mapError(outboundCause))
	for (const row of rows.results ?? []) {
		yield* Effect.gen(function* () {
			yield* legacy('guest/guest-claim.moveMemories.deleteMemoryVector', () =>
				deleteMemoryVector(env, row.id),
			)
			yield* legacy('guest/guest-claim.moveMemories.upsertMemoryVector', () =>
				upsertMemoryVector(env, {
					memoryId: row.id,
					userId: toOrgId as never,
					category: row.category,
					status: row.status,
					embedText: buildMemoryEmbedTextFromRow(row),
				}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					const error = Cause.squash(cause)

					console.warn('guest-claim-memory-vector-move-failed', error)
				}),
			),
		)
	}
	return rows.results?.length ?? 0
})

const moveRunHistory = Effect.fn('guest/guest-claim.moveRunHistory')(function* (
	env: Env,
	fromOrgId: string,
	toOrgId: string,
) {
	const from = runLogRpc({ env, userId: fromOrgId as never })
	const to = runLogRpc({ env, userId: toOrgId as never })
	let afterId: string | null = null
	let moved = 0
	for (let page = 0; page < 400; page++) {
		const batch = yield* legacy(
			'guest/guest-claim.moveRunHistory.exportRunHistoryPage',
			() => from.exportRunHistoryPage({ afterId, limit: 50 }),
		)
		if (batch.runs.length > 0) {
			moved += (yield* legacy(
				'guest/guest-claim.moveRunHistory.importRunHistory',
				() => to.importRunHistory(batch),
			)).imported
		}
		if (!batch.nextAfterId) break
		afterId = batch.nextAfterId
	}
	return moved
})

/**
 * Claim into an existing account: move the guest's work into that account's
 * personal org, then delete the empty guest. The guest's OAuth grants stay
 * and resolve to the claiming person through the guest alias.
 */
export const mergeGuestIntoAccount = Effect.fn(
	'guest/guest-claim.mergeGuestIntoAccount',
)(function* (
	input: {
		env: Env
		guest: GuestAccount
		target: GuestClaimTarget
		baseUrl: string
		now?: Date
	} & GuestClaimVia,
): Effect.fn.Return<GuestClaimResult, unknown> {
	const { env, guest, target } = input
	const db = env.APP_DB
	const pendingCounts = yield* Effect.forkChild(guestClaimCounts(env, guest))
	const user = yield* readClaimableGuestUser(db, guest)
	const counts = yield* Fiber.join(pendingCounts)
	const fromOrgId = guest.personalOrgId
	const toOrgId = target.personalOrgId
	// Before anything moves: deleting the guest must not leave a team org
	// without an Owner.
	yield* Effect.gen(function* () {
		yield* assertUserDeleteNotBlockedAsSoleOwner({
			db,
			userId: guest.personId as never,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (!(error instanceof UserDeleteBlockedSoleOwnerError))
					return yield* Effect.fail(error)
				yield* legacy(
					'guest/guest-claim.mergeGuestIntoAccount.logAuditEvent',
					() =>
						logAuditEvent({
							db: auditDatabaseFromEnv(env),
							category: 'auth',
							action: 'guest_account_claim_blocked',
							result: 'failure',
							email: target.email,
							reason: `mode=merge;${soleOwnerWithOtherMembersReason}`,
						}),
				)
				return yield* Effect.fail(
					new GuestClaimError(
						'merge_blocked',
						'This guest account is the only Owner of an organization that still has other members. Nothing was changed. Promote another Owner or remove the other members first, or claim into a new account.',
					),
				)
			}),
		),
	)
	const renamedPackages = yield* renameClashingPackages(db, fromOrgId, toOrgId)
	yield* d1('guest/guest-claim.mergeGuestIntoAccount.run', () =>
		db
			.prepare(
				`UPDATE enablements SET enabler_user_id = ? WHERE enabler_user_id = ?`,
			)
			.bind(target.personId, guest.personId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	const transfer = yield* runOrgResourceTransfer({
		db,
		effects: defaultOrgTransferEffects({
			env,
			baseUrl: input.baseUrl,
			actor: { userId: target.personId, username: target.username },
		}),
		actorUserId: target.personId,
		fromOrgId,
		toOrgId,
		mode: 'apply',
		skipOrphans: true,
	})
	if (transfer.outcome === 'refused' || transfer.outcome === 'failed') {
		console.error('guest-claim-merge-transfer-blocked', {
			outcome: transfer.outcome,
			refusals: transfer.refusals.map((finding) => finding.code),
			failedStep: transfer.failure?.failed_step ?? null,
		})
		return yield* Effect.fail(
			new GuestClaimError(
				'merge_blocked',
				'Kody could not move this guest account into that account. Nothing was changed. Try again, or claim into a new account.',
			),
		)
	}
	const leftovers = Object.entries(transfer.leftovers ?? {}).filter(
		([, count]) => count > 0,
	)
	if (leftovers.length > 0) {
		console.error('guest-claim-merge-transfer-leftovers', {
			kinds: leftovers.map(([kind]) => kind),
		})
		return yield* Effect.fail(
			new GuestClaimError(
				'merge_blocked',
				'Kody moved part of this guest account but not all of it. Nothing was deleted. Try the claim again.',
			),
		)
	}
	yield* moveMemories(env, fromOrgId, toOrgId)
	yield* Effect.catch(
		moveRunHistory(env, fromOrgId, toOrgId),
		Effect.fnUntraced(function* (error: unknown) {
			console.error('guest-claim-run-history-move-failed', error)
			return yield* Effect.fail(
				new GuestClaimError(
					'merge_blocked',
					'Kody could not move the run history yet. Nothing was deleted. Try the claim again.',
				),
			)
		}),
	)
	const claimDate = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const now = claimDate.toISOString()
	yield* d1('guest/guest-claim.mergeGuestIntoAccount.batch', () =>
		db.batch([
			db
				.prepare(
					`UPDATE referrals SET referee_stable_user_id = ?
				 WHERE referee_stable_user_id = ?
				   AND NOT EXISTS (SELECT 1 FROM referrals WHERE referee_stable_user_id = ?)`,
				)
				.bind(target.personId, guest.personId, target.personId),
			db
				.prepare(
					`UPDATE referrals SET referrer_org_id = ? WHERE referrer_org_id = ?`,
				)
				.bind(toOrgId, fromOrgId),
			db
				.prepare(
					`UPDATE api_tokens SET user_id = ?, org_id = ?, updated_at = ?
				 WHERE user_id = ? AND deleted_at IS NULL`,
				)
				.bind(target.personId, toOrgId, now, guest.personId),
			...guestConversionStatements(db, {
				personId: guest.personId,
				orgId: fromOrgId,
				now,
				intoPersonId: target.personId,
				intoOrgId: toOrgId,
			}),
		]),
	).pipe(Effect.mapError(outboundCause))
	yield* hardDeleteLivePersonWithOrgs({
		env,
		dbUserId: user.id,
		personUserId: guest.personId,
		personalOrgId: fromOrgId,
		keepOAuthGrants: true,
	})
	yield* Effect.catch(
		Effect.fnUntraced(function* () {
			const config = resolveTransactionalEmailConfig({
				env,
				requestUrl: input.baseUrl,
			})
			if (!config)
				return yield* Effect.fail(new Error('Email configuration unavailable'))
			const reviewUrl = new URL('/account/connected-apps', config.appBaseUrl)
				.href
			const text = `A guest account was merged into your Kody account. The agent connection that created it now has access to your account, including its packages, secrets, email and jobs. Review or revoke connected apps: ${reviewUrl}`
			const sent = yield* legacy(
				'guest/guest-claim.operation.sendGatedTransactionalEmail',
				() =>
					sendGatedTransactionalEmail({
						db,
						config: {
							accountId: env.CLOUDFLARE_ACCOUNT_ID,
							apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
							apiToken: env.CLOUDFLARE_API_TOKEN,
						},
						category: 'essential',
						kind: 'guest_claim_merged',
						message: {
							to: target.email,
							from: config.fromEmail,
							subject: 'A guest account was merged into your Kody account',
							text,
							html: `<p>A guest account was merged into your Kody account. The agent connection that created it now has access to your account, including its packages, secrets, email and jobs.</p><p><a href="${reviewUrl}">Review or revoke connected apps</a></p>`,
						},
					}),
			)
			if (!sent.ok) console.warn('guest-claim-notification-failed')
		})(),
		Effect.fnUntraced(function* (error: unknown) {
			return console.warn('guest-claim-notification-failed', error)
		}),
	)
	void (yield* Effect.gen(function* () {
		const outboundArg2 = yield* guestPhase(guest.expiresAt)
		return yield* legacy(
			'guest/guest-claim.mergeGuestIntoAccount.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'auth',
					action: 'guest_account_claimed',
					result: 'success',
					email: target.email,
					reason: `mode=merge;phase=${outboundArg2};renamed=${renamedPackages.length}`,
				}),
		)
	}))
	scheduleGuestClaimedEvent({
		env,
		mode: 'merge',
		method: input.method ?? 'agent',
		provider: input.provider ?? null,
		user: {
			id: target.personId,
			username: target.username,
			email: target.email,
		},
		guest: yield* guestClaimedSnapshot(guest, user, claimDate),
		claimedAt: now,
		counts,
		renamedPackages: renamedPackages.length,
	})
	return {
		mode: 'merge',
		username: target.username,
		personId: target.personId,
		personalOrgId: toOrgId,
		renamedPackages,
	}
})

const guestClaimedSnapshot = Effect.fn(
	'guest/guest-claim.guestClaimedSnapshot',
)(function* (guest: GuestAccount, user: GuestUserRow, claimDate: Date) {
	return {
		id: guest.personId,
		username: user.username,
		clientName: guest.clientName,
		createdAt: guest.createdAt,
		expiresAt: guest.expiresAt,
		phase: yield* guestPhase(guest.expiresAt, claimDate),
	}
})

export type GuestComesWith = Pick<
	GuestClaimCounts,
	'packages' | 'memories' | 'jobs' | 'runs'
>

const countOr0 = Effect.fn('guest/guest-claim.countOr0')(function* (
	label: string,
	read: () => Effect.Effect<number, unknown>,
	options: { quiet?: boolean } = {},
) {
	return yield* Effect.suspend(read).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				if (!options.quiet) {
					console.warn('guest-claim-count-failed', { kind: label, error })
				}
				return 0
			}),
		),
	)
})

/**
 * What the guest personal org holds right now (non-deleted rows). Never
 * throws: a failed count reads as 0 so it cannot fail a claim.
 */
export const guestClaimCounts = Effect.fn('guest/guest-claim.guestClaimCounts')(
	function* (
		env: Env,
		guest: GuestAccount,
	): Effect.fn.Return<GuestClaimCounts, unknown> {
		const db = env.APP_DB
		const orgId = guest.personalOrgId
		const count = Effect.fn('guest/guest-claim.count')(function* (
			label: string,
			sql: string,
		) {
			return yield* countOr0(
				label,
				Effect.fnUntraced(function* () {
					const row = yield* d1('guest/guest-claim.operation.first', () =>
						db.prepare(sql).bind(orgId).first<{ n: number }>(),
					).pipe(Effect.mapError(outboundCause))
					return Number(row?.n ?? 0)
				}),
			)
		})
		const [
			packages,
			repos,
			memories,
			secrets,
			connections,
			mcpServers,
			apps,
			jobs,
			webhooks,
			runs,
		] = yield* Effect.all(
			[
				count(
					'packages',
					`SELECT COUNT(*) AS n FROM saved_packages WHERE user_id = ? AND deleted_at IS NULL`,
				),
				count(
					'repos',
					`SELECT COUNT(*) AS n FROM user_repos WHERE user_id = ? AND deleted_at IS NULL`,
				),
				count(
					'memories',
					`SELECT COUNT(*) AS n FROM mcp_memories WHERE user_id = ? AND deleted_at IS NULL`,
				),
				count(
					'secrets',
					`SELECT COUNT(*) AS n FROM secret_entries e
			 JOIN secret_buckets b ON b.id = e.bucket_id
			 WHERE b.user_id = ? AND b.deleted_at IS NULL AND e.deleted_at IS NULL`,
				),
				count(
					'connections',
					`SELECT COUNT(*) AS n FROM user_integrations WHERE user_id = ? AND deleted_at IS NULL`,
				),
				count(
					'mcp_servers',
					`SELECT COUNT(*) AS n FROM mcp_server_settings WHERE user_id = ? AND deleted_at IS NULL`,
				),
				count(
					'apps',
					`SELECT COUNT(*) AS n FROM saved_packages WHERE user_id = ? AND deleted_at IS NULL AND has_app = 1`,
				),
				countOr0(
					'jobs',
					Effect.fnUntraced(function* () {
						const { listJobs } = yield* outbound(
							'guest/guest-claim.operation.import',
							() => import('#worker/jobs/inspect.ts'),
							{ timeout: outboundTimeoutMs.http },
						).pipe(Effect.mapError(outboundCause))
						return (yield* legacy('guest/guest-claim.operation.listJobs', () =>
							listJobs({ env, userId: orgId as never }),
						)).length
					}),
					{ quiet: true },
				),
				count(
					'webhooks',
					`SELECT COUNT(*) AS n FROM webhook_endpoints WHERE user_id = ? AND deleted_at IS NULL`,
				),
				countOr0(
					'runs',
					Effect.fnUntraced(function* () {
						return yield* durableObject(
							'guest/guest-claim.operation.countRunHistory',
							() =>
								runLogRpc({ env, userId: orgId as never }).countRunHistory(),
						).pipe(Effect.mapError(outboundCause))
					}),
					{ quiet: true },
				),
			],
			{ concurrency: 'unbounded' },
		)
		return {
			packages,
			repos,
			memories,
			secrets,
			connections,
			mcp_servers: mcpServers,
			apps,
			jobs,
			webhooks,
			runs,
		}
	},
)

/** What a claim carries over, for the "Comes with you" pills. */
export const guestComesWithCounts = Effect.fn(
	'guest/guest-claim.guestComesWithCounts',
)(function* (
	env: Env,
	guest: GuestAccount,
): Effect.fn.Return<GuestComesWith, unknown> {
	const { packages, memories, jobs, runs } = yield* guestClaimCounts(env, guest)
	return { packages, memories, jobs, runs }
})

export function guestClaimDonePath(
	claimCode: string,
	mode: 'new' | 'merge',
	comesWith: GuestComesWith,
) {
	const params = new URLSearchParams({ result: 'claimed', mode })
	for (const [key, value] of Object.entries(comesWith)) {
		if (value > 0) params.set(key, String(value))
	}
	return `/claim/${encodeURIComponent(claimCode)}?${params}`
}
