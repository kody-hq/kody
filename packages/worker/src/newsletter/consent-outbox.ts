import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { setNotificationPreferences } from '#worker/notifications/preferences.ts'
import { firstPartyOrgIds } from '#worker/first-party-orgs.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const marketingConsentChangedTopic = 'marketing.consent.changed'

export const marketingConsentOutboxQueueMessageKind = 'marketing-consent-outbox'

export type MarketingConsentSource =
	| 'signup'
	| 'settings'
	| 'email_link'
	| 'admin'
	| 'newsletter_page'

export type MarketingConsentOutboxQueueMessage = {
	kind: typeof marketingConsentOutboxQueueMessageKind
	outboxId: string
}

type OutboxEnv = Omit<Env, 'PACKAGE_EVENTS_DISPATCH_QUEUE'> &
	Partial<Pick<Env, 'PACKAGE_EVENTS_DISPATCH_QUEUE'>>

/** Rows older than this were not delivered by their own queue message. */
const staleOutboxAgeMs = 2 * 60 * 1000
const staleOutboxBatchSize = 20
/** A row that keeps failing stops being re-enqueued; it stays for inspection. */
const outboxMaxAttempts = 8

const marketingConsentSubscriptionActorTokenId =
	'internal:marketing-consent-subscriptions'

/**
 * Orgs whose packages hear consent changes besides site admins' own. The
 * payload carries subscriber emails, so this is a fixed list of org ids.
 */
export function isMarketingConsentOutboxQueueBody(body: unknown) {
	return (
		!!body &&
		typeof body === 'object' &&
		!Array.isArray(body) &&
		(body as Record<string, unknown>)['kind'] ===
			marketingConsentOutboxQueueMessageKind
	)
}

export function parseMarketingConsentOutboxQueueMessage(
	body: unknown,
): MarketingConsentOutboxQueueMessage | null {
	if (!isMarketingConsentOutboxQueueBody(body)) return null
	const outboxId = (body as Record<string, unknown>)['outboxId']
	if (typeof outboxId !== 'string' || !outboxId.trim()) return null
	return {
		kind: marketingConsentOutboxQueueMessageKind,
		outboxId: outboxId.trim(),
	}
}

async function enqueueOutboxIds(env: OutboxEnv, outboxIds: Array<string>) {
	const queue = env.PACKAGE_EVENTS_DISPATCH_QUEUE
	for (const outboxId of outboxIds) {
		if (queue) {
			await withDeadline(
				{ label: 'queue.send', timeoutMs: outboundTimeoutMs.queue },
				() =>
					queue.send({
						kind: marketingConsentOutboxQueueMessageKind,
						outboxId,
					} satisfies MarketingConsentOutboxQueueMessage),
			)
			continue
		}
		// No Queue binding (local dev / preview): deliver inline with the
		// consumer's code path so subscribers still hear about the change.
		await deliverMarketingConsentOutboxRow({ env, outboxId })
	}
}

/**
 * Record a marketing opt-in or subscriber change for admin package
 * subscribers and hand it to the queue. Never throws: the change is already
 * stored, and a row that could not be enqueued is picked up by the next one.
 * `optedIn: null` announces a recipient that has made no choice.
 */
export async function recordMarketingConsentChange(input: {
	env: OutboxEnv
	stableUserId: string
	optedIn: boolean | null
	source: MarketingConsentSource | null
	occurredAt: string
	now?: Date
}) {
	try {
		const now = input.now ?? new Date()
		const outboxId = crypto.randomUUID()
		await input.env.APP_DB.prepare(
			`INSERT INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
			.bind(
				outboxId,
				input.stableUserId,
				input.optedIn === null ? null : input.optedIn ? 1 : 0,
				input.source,
				input.occurredAt,
				now.toISOString(),
			)
			.run()
		const stale = await input.env.APP_DB.prepare(
			`SELECT id FROM marketing_consent_outbox
			 WHERE id != ? AND created_at < ? AND attempts < ?
			 ORDER BY created_at LIMIT ?`,
		)
			.bind(
				outboxId,
				new Date(now.getTime() - staleOutboxAgeMs).toISOString(),
				outboxMaxAttempts,
				staleOutboxBatchSize,
			)
			.all<{ id: string }>()
		await enqueueOutboxIds(input.env, [
			outboxId,
			...stale.results.map((row) => row.id),
		])
	} catch (error) {
		console.error('marketing-consent-outbox-record-failed', {
			stableUserId: input.stableUserId,
			error,
		})
	}
}

/**
 * Announce a verified account to subscribers with whatever newsletter choice
 * it holds (the sign-up checkbox, or none). Call when an account becomes a
 * possible recipient: its address was just verified.
 */
export async function recordMarketingVerifiedAccount(input: {
	env: OutboxEnv
	stableUserId: string
	now?: Date
}) {
	try {
		const row = await input.env.APP_DB.prepare(
			`SELECT COALESCE(np.enabled, 0) AS opted_in, np.updated_at, np.source,
				u.email_verified_at, u.email
			 FROM users u
			 LEFT JOIN notification_preferences np
				ON np.user_id = u.stable_user_id AND np.kind = 'newsletter' AND np.channel = 'email'
			 WHERE u.stable_user_id = ? AND u.deleted_at IS NULL AND u.deleting_at IS NULL
				AND u.email_verified_at IS NOT NULL`,
		)
			.bind(input.stableUserId)
			.first<{
				opted_in: number
				updated_at: string | null
				source: MarketingConsentSource | null
				email_verified_at: string
				email: string
			}>()
		if (!row) return
		const madeChoice = row.updated_at !== null
		if (!madeChoice) {
			// The recipient list counts a confirmed public sign-up for the same
			// address as this account's opt-in until the account makes a choice.
			const signup = await input.env.APP_DB.prepare(
				`SELECT confirmed_at FROM newsletter_signups
				 WHERE email = ? AND status = 'confirmed' AND source = 'newsletter_page'`,
			)
				.bind(row.email)
				.first<{ confirmed_at: string }>()
			if (signup) {
				// The newsletter send gate reads this row, so the inherited
				// opt-in must land here too.
				const inherited = await setNotificationPreferences(input.env.APP_DB, {
					userId: input.stableUserId,
					changes: [{ kind: 'newsletter', channel: 'email', enabled: true }],
					source: 'newsletter_page',
					now: new Date(signup.confirmed_at),
					// A choice the account saved since the read above wins.
					keepExisting: true,
				})
				if (inherited === 0) return
				await recordMarketingConsentChange({
					env: input.env,
					stableUserId: input.stableUserId,
					optedIn: true,
					source: 'newsletter_page',
					// Dated when the choice was made, so any later choice on the
					// account still wins.
					occurredAt: signup.confirmed_at,
					now: input.now,
				})
				return
			}
		}
		await recordMarketingConsentChange({
			env: input.env,
			stableUserId: input.stableUserId,
			optedIn: madeChoice ? row.opted_in === 1 : null,
			source: madeChoice ? row.source : null,
			occurredAt: row.updated_at ?? row.email_verified_at,
			now: input.now,
		})
	} catch (error) {
		console.error('marketing-consent-outbox-record-failed', {
			stableUserId: input.stableUserId,
			error,
		})
	}
}

async function loadSubscriber(db: D1Database, stableUserId: string) {
	const user = await db
		.prepare(
			`SELECT email, username FROM users
			 WHERE stable_user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL
				AND email_verified_at IS NOT NULL`,
		)
		.bind(stableUserId)
		.first<{ email: string; username: string }>()
	if (user) return user
	return await db
		.prepare(
			`SELECT email, '' AS username FROM newsletter_signups
			 WHERE stable_id = ? AND status IN ('confirmed', 'unsubscribed')`,
		)
		.bind(stableUserId)
		.first<{ email: string; username: string }>()
}

/**
 * Queue-consumer side: deliver one outbox row to admin package subscribers.
 * Deletes the row once every subscriber handled it and keeps it while no
 * package subscribes. Throws to retry when delivery failed; a row with no
 * remaining recipient is dropped.
 */
export async function deliverMarketingConsentOutboxRow(input: {
	env: OutboxEnv
	outboxId: string
	waitUntil?: (promise: Promise<unknown>) => void
}) {
	const db = input.env.APP_DB
	const row = await db
		.prepare(
			`UPDATE marketing_consent_outbox SET attempts = attempts + 1 WHERE id = ?
			 RETURNING recipient_id AS stable_user_id, opted_in, source, occurred_at, attempts`,
		)
		.bind(input.outboxId)
		.first<{
			stable_user_id: string
			opted_in: number | null
			source: string | null
			occurred_at: string
			attempts: number
		}>()
	if (!row) return { delivered: 0 }
	const remove = async () => {
		await db
			.prepare(`DELETE FROM marketing_consent_outbox WHERE id = ?`)
			.bind(input.outboxId)
			.run()
	}
	const subscriber = await loadSubscriber(db, row.stable_user_id)
	if (!subscriber) {
		await remove()
		return { delivered: 0 }
	}
	// Queue retries and concurrent batches can deliver an older change after a
	// newer one. A change superseded by a later choice for the same recipient
	// is dropped; subscribers also order by `occurred_at`. A no-choice row
	// carries no consent, so it never supersedes a choice.
	const newer = await db
		.prepare(
			`SELECT 1 AS newer FROM marketing_consent_outbox
			 WHERE recipient_id = ? AND id != ? AND opted_in IS NOT NULL
				AND (occurred_at > ? OR (occurred_at = ? AND rowid > (
					SELECT rowid FROM marketing_consent_outbox WHERE id = ?)))
			 LIMIT 1`,
		)
		.bind(
			row.stable_user_id,
			input.outboxId,
			row.occurred_at,
			row.occurred_at,
			input.outboxId,
		)
		.first<{ newer: number }>()
	if (newer) {
		await remove()
		return { delivered: 0 }
	}
	const responses = await dispatchAdminPackageSubscriptionEvent({
		env: input.env as Env,
		baseUrl: getAppBaseUrl({ env: input.env as Env }),
		topic: marketingConsentChangedTopic,
		getParams: () => ({
			event: marketingConsentChangedTopic,
			event_id: input.outboxId,
			subscriber: {
				stable_user_id: row.stable_user_id,
				email: subscriber.email,
				username: subscriber.username,
			},
			consent: {
				opted_in: row.opted_in === null ? null : row.opted_in === 1,
				source: row.source,
				occurred_at: row.occurred_at,
			},
		}),
		source: 'marketing-consent',
		// A handler failure is stored against its key, so each attempt gets a
		// fresh one; handlers dedupe on `event_id`.
		buildIdempotencyKey: (savedPackage) =>
			`marketing-consent:${input.outboxId}:${row.attempts}:${savedPackage.id}`,
		actorTokenId: marketingConsentSubscriptionActorTokenId,
		additionalOwnerIds: firstPartyOrgIds(input.env as Env),
		retryDiscoveryFailures: true,
		retryInvocationInfrastructureFailures: true,
		waitUntil: input.waitUntil,
	})
	const failed = responses.filter(
		(response) => !response || response.status < 200 || response.status >= 400,
	)
	if (failed.length > 0) {
		throw new Error(
			`marketing.consent.changed was not handled by ${failed.length} of ${responses.length} subscribers.`,
		)
	}
	// A subscription nobody has turned on answers 202 without running.
	const handled = responses.filter(
		(response) =>
			!(response?.body as { skipped?: unknown } | undefined)?.skipped,
	)
	if (handled.length === 0) {
		// No package handler ran: keep the row, uncounted, for the sweep that
		// runs with the next change.
		await db
			.prepare(
				`UPDATE marketing_consent_outbox SET attempts = attempts - 1 WHERE id = ? AND attempts > 0`,
			)
			.bind(input.outboxId)
			.run()
		return { delivered: 0 }
	}
	await remove()
	return { delivered: handled.length }
}
