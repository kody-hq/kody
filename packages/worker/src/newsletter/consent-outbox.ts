import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { firstPartyOrgIds } from '#worker/first-party-orgs.ts'
import { dispatchAdminPackageSubscriptionEvent } from '#worker/package-invocations/admin-package-subscriptions.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

export const marketingConsentChangedTopic = 'marketing.consent.changed'

const marketingConsentOutboxQueueMessageKind = 'marketing-consent-outbox'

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
		await enqueueRecordedMarketingConsentChange({
			env: input.env,
			outboxId,
			now,
		})
	} catch (error) {
		console.error('marketing-consent-outbox-record-failed', {
			stableUserId: input.stableUserId,
			error,
		})
	}
}

/** A committed change survives a failed send. The next change retries it. */
export async function enqueueRecordedMarketingConsentChange(input: {
	env: OutboxEnv
	outboxId: string
	now: Date
}) {
	const { outboxId, now } = input
	try {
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
		console.error('marketing-consent-outbox-enqueue-failed', {
			outboxId,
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
		const db = input.env.APP_DB
		const now = input.now ?? new Date()
		const outboxId = crypto.randomUUID()
		// Inherit the latest public choice only if the account has no preference.
		// Read and announce the winning choice in the same transaction so a
		// concurrent public repeat cannot leave an older timestamp on the account.
		const [, event] = await db.batch([
			db
				.prepare(
					`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
					 SELECT u.stable_user_id, 'newsletter', 'email', 1, 'newsletter_page', s.updated_at
					 FROM users u JOIN newsletter_signups s ON s.email = u.email
					 WHERE u.stable_user_id = ? AND u.deleted_at IS NULL AND u.deleting_at IS NULL
					   AND u.email_verified_at IS NOT NULL AND s.status = 'confirmed' AND s.source = 'newsletter_page'
					 ON CONFLICT (user_id, kind, channel) DO NOTHING`,
				)
				.bind(input.stableUserId),
			db
				.prepare(
					`INSERT INTO marketing_consent_outbox (id, recipient_id, opted_in, source, occurred_at, created_at)
					 SELECT ?, u.stable_user_id, np.enabled, np.source, COALESCE(np.updated_at, u.email_verified_at), ?
					 FROM users u LEFT JOIN notification_preferences np
					   ON np.user_id = u.stable_user_id AND np.kind = 'newsletter' AND np.channel = 'email'
					 WHERE u.stable_user_id = ? AND u.deleted_at IS NULL AND u.deleting_at IS NULL
					   AND u.email_verified_at IS NOT NULL`,
				)
				.bind(outboxId, now.toISOString(), input.stableUserId),
		])
		if (event?.meta.changes === 1) {
			await enqueueRecordedMarketingConsentChange({
				env: input.env,
				outboxId,
				now,
			})
		}
	} catch (error) {
		console.error('marketing-consent-outbox-record-failed', {
			stableUserId: input.stableUserId,
			error,
		})
	}
}

// Compare the live preference and queued changes in one snapshot. Deleting
// a delivered opt-out must not make an older retry current again. At the
// same instant, a late insert that conflicts with the saved choice loses.
async function loadSubscriber(
	db: D1Database,
	stableUserId: string,
	outboxId: string,
) {
	return db
		.prepare(
			`WITH recipient AS (
				SELECT u.email, u.username, np.enabled, julianday(np.updated_at) AS choice_time
				FROM users u LEFT JOIN notification_preferences np
				  ON np.user_id = u.stable_user_id AND np.kind = 'newsletter' AND np.channel = 'email'
				WHERE u.stable_user_id = ? AND u.deleted_at IS NULL AND u.deleting_at IS NULL
				  AND u.email_verified_at IS NOT NULL
				UNION ALL
				SELECT email, '', status = 'confirmed', julianday(updated_at)
				FROM newsletter_signups WHERE stable_id = ? AND status IN ('confirmed', 'unsubscribed')
				LIMIT 1
			), eligible AS (
				SELECT o.id, o.rowid AS seq, o.opted_in, julianday(o.occurred_at) AS instant, r.email, r.username
				FROM marketing_consent_outbox o CROSS JOIN recipient r
				WHERE o.recipient_id = ? AND (
					r.choice_time IS NULL OR julianday(o.occurred_at) > r.choice_time
					OR (julianday(o.occurred_at) = r.choice_time AND o.opted_in IS r.enabled)
				)
			)
			SELECT email, username FROM eligible e
			WHERE e.id = ? AND NOT EXISTS (
				SELECT 1 FROM eligible n WHERE n.opted_in IS NOT NULL
				  AND (n.instant > e.instant OR (n.instant = e.instant AND n.seq > e.seq))
			)`,
		)
		.bind(stableUserId, stableUserId, stableUserId, outboxId)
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
	const subscriber = await loadSubscriber(
		db,
		row.stable_user_id,
		input.outboxId,
	)
	if (!subscriber) {
		await remove()
		return { delivered: 0 }
	}
	// Delivery already in progress still needs subscriber ordering by occurred_at.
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
