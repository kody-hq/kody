import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { sqlSourcesOf } from '@kody-internal/shared/state-machine.ts'
import { newsletterSignupState } from '#worker/newsletter/signup-state.ts'
import type { EmailDeliveryStatus } from '#worker/email/types.ts'
import {
	mirrorNewsletterOptOut,
	newsletterPreferenceConflictSql,
} from '#worker/notifications/preferences.ts'

type RecipientRow = {
	stable_user_id: string
	email: string
	username: string
	marketing_email_opt_in: number
	marketing_email_opt_in_updated_at: string | null
	marketing_email_opt_in_source:
		| 'signup'
		| 'settings'
		| 'email_link'
		| 'admin'
		| 'newsletter_page'
		| null
}

const deliveryCursorSchema = z.tuple([z.iso.datetime(), z.string(), z.string()])

function parseDeliveryCursor(value: string) {
	try {
		return deliveryCursorSchema.parse(JSON.parse(value))
	} catch {
		throw new McpCallerError('Invalid cursor; pass next_cursor unchanged.')
	}
}

export async function listMarketingDeliveryEvents(input: {
	db: D1Database
	since?: string
	cursor?: string
	limit: number
}) {
	const cursor = input.cursor ? parseDeliveryCursor(input.cursor) : ['', '', '']
	const rows = await input.db
		.prepare(
			`SELECT provider_message_id, recipient, last_status AS event, last_status_at AS occurred_at
		 FROM system_email_sends
		 WHERE kind = 'marketing' AND last_status IS NOT NULL AND last_status_at IS NOT NULL
		 AND last_status_at >= ?
		 AND (last_status_at, provider_message_id, recipient) > (?, ?, ?)
		 ORDER BY last_status_at, provider_message_id, recipient LIMIT ?`,
		)
		.bind(
			input.since ? new Date(input.since).toISOString() : '',
			...cursor,
			input.limit + 1,
		)
		.all<{
			provider_message_id: string
			recipient: string
			event: EmailDeliveryStatus
			occurred_at: string
		}>()
	const events = rows.results.slice(0, input.limit)
	const last = events.at(-1)
	return {
		events,
		next_cursor:
			rows.results.length > input.limit && last
				? JSON.stringify([
						last.occurred_at,
						last.provider_message_id,
						last.recipient,
					])
				: null,
	}
}

type RecipientSource = RecipientRow['marketing_email_opt_in_source']

type Recipient = {
	stable_user_id: string
	email: string
	username: string
	opted_in: boolean
	opt_in_updated_at: string | null
	opt_in_source: RecipientSource
	unsubscribed: boolean
}

// Confirming on an existing account stores email_link. A later, independent
// signed link has the same source but its own choice time.
const inheritedNewsletterChoiceSql = `np.enabled = 1
	AND np.source IN ('newsletter_page', 'email_link')
	AND np.updated_at IN (s.confirmed_at, s.updated_at)`

/**
 * Recipients are verified live users plus confirmed public sign-ups
 * (`newsletter_signups`) whose address has no verified account. A sign-up that
 * never confirmed is never listed. A verified user who has made no choice on
 * the account but confirmed a public sign-up with the same address counts as
 * opted in; any later account choice wins. Consent given on the public page
 * reports the `newsletter_page` source. Later explicit repeats advance the
 * choice time while the original confirmation time remains unchanged.
 */
export async function listMarketingRecipients(input: {
	db: D1Database
	audience: 'opted-in' | 'all-users'
	cursor?: string
	limit: number
}) {
	const cursor = input.cursor ?? ''
	const optedInOnly = input.audience === 'opted-in'
	const [userRows, signupRows] = await input.db.batch<
		RecipientRow & { signup_choice_at: string | null }
	>([
		input.db
			.prepare(
				`SELECT u.stable_user_id, u.email, u.username,
				COALESCE(np.enabled, 0) AS marketing_email_opt_in,
				np.updated_at AS marketing_email_opt_in_updated_at,
				np.source AS marketing_email_opt_in_source,
				s.updated_at AS signup_choice_at
			 FROM users u
			 LEFT JOIN notification_preferences np
				ON np.user_id = u.stable_user_id AND np.kind = 'newsletter' AND np.channel = 'email'
			 LEFT JOIN newsletter_signups s
				ON s.email = u.email AND s.status = 'confirmed'
				AND s.source = 'newsletter_page'
				AND (np.updated_at IS NULL OR (${inheritedNewsletterChoiceSql}))
			 WHERE u.deleted_at IS NULL AND u.deleting_at IS NULL
				AND u.email_verified_at IS NOT NULL
				AND u.stable_user_id > ?
				${optedInOnly ? 'AND (np.enabled = 1 OR s.id IS NOT NULL)' : ''}
			 ORDER BY u.stable_user_id LIMIT ?`,
			)
			.bind(cursor, input.limit + 1),
		input.db
			.prepare(
				`SELECT s.stable_id AS stable_user_id, s.email, '' AS username,
				CASE s.status WHEN 'confirmed' THEN 1 ELSE 0 END AS marketing_email_opt_in,
				s.updated_at AS marketing_email_opt_in_updated_at,
				s.source AS marketing_email_opt_in_source,
				NULL AS signup_choice_at
			 FROM newsletter_signups s
			 WHERE s.status IN (${optedInOnly ? "'confirmed'" : "'confirmed', 'unsubscribed'"})
				AND s.stable_id > ?
				AND NOT EXISTS (
					SELECT 1 FROM users u
					WHERE u.email = s.email AND u.deleted_at IS NULL
						AND u.deleting_at IS NULL AND u.email_verified_at IS NOT NULL
				)
			 ORDER BY s.stable_id LIMIT ?`,
			)
			.bind(cursor, input.limit + 1),
	])
	const merged = [...userRows!.results, ...signupRows!.results].sort((a, b) =>
		a.stable_user_id < b.stable_user_id ? -1 : 1,
	)
	const page = merged.slice(0, input.limit)
	return {
		users: page.map((row): Recipient => {
			const carried = row.signup_choice_at !== null
			return {
				stable_user_id: row.stable_user_id,
				email: row.email,
				username: row.username,
				opted_in: carried || row.marketing_email_opt_in === 1,
				opt_in_updated_at: carried
					? row.signup_choice_at
					: row.marketing_email_opt_in_updated_at,
				opt_in_source: carried
					? 'newsletter_page'
					: row.marketing_email_opt_in_source,
				unsubscribed:
					!carried &&
					row.marketing_email_opt_in === 0 &&
					row.marketing_email_opt_in_updated_at !== null,
			}
		}),
		next_cursor:
			merged.length > input.limit ? page.at(-1)!.stable_user_id : null,
	}
}

const signupUnsubscribeGuard = sqlSourcesOf(
	newsletterSignupState,
	'UNSUBSCRIBE',
)
const signupResubscribeGuard = sqlSourcesOf(
	newsletterSignupState,
	'RESUBSCRIBE',
)

export async function setMarketingOptIn(input: {
	db: D1Database
	stable_user_id: string
	opted_in: boolean
	source: 'email_link' | 'admin'
	occurred_at?: string
}) {
	const updatedAt = input.occurred_at
		? new Date(input.occurred_at).toISOString()
		: new Date().toISOString()
	const db = input.db
	const recipient = input.stable_user_id
	const account = await db
		.prepare(
			`SELECT 1 FROM users
			 WHERE stable_user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL`,
		)
		.bind(recipient)
		.first()
	const statements: Array<D1PreparedStatement> = []
	// Both rows can exist for one address. Apply the choice, mirror an
	// unsubscribe and read the actual winner in the same transaction.
	if (account) {
		statements.push(
			db
				.prepare(
					`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
				 SELECT stable_user_id, 'newsletter', 'email', ?, ?, ? FROM users
				 WHERE stable_user_id = ? AND deleted_at IS NULL AND deleting_at IS NULL
				 ON CONFLICT (user_id, kind, channel) ${newsletterPreferenceConflictSql}`,
				)
				.bind(input.opted_in ? 1 : 0, input.source, updatedAt, recipient),
		)
		if (!input.opted_in) {
			statements.push(
				mirrorNewsletterOptOut(db, { userId: recipient, updatedAt }),
			)
		}
		statements.push(
			db
				.prepare(
					`SELECT np.enabled AS opted_in, np.updated_at, np.source
				 FROM users u JOIN notification_preferences np ON np.user_id = u.stable_user_id
				 WHERE u.stable_user_id = ? AND u.deleted_at IS NULL AND u.deleting_at IS NULL
				   AND np.kind = 'newsletter' AND np.channel = 'email'`,
				)
				.bind(recipient),
		)
	} else {
		// An undated repeat keeps the original source and time. A dated event
		// may be a newer choice delivered before an intervening opposite one.
		// Advance its ordering timestamp without rewriting confirmation history.
		const status = input.opted_in ? 'confirmed' : 'unsubscribed'
		if (input.occurred_at) {
			if (input.opted_in) {
				// Check inheritance against the previous signup time before moving
				// either timestamp. Both updates share the same transaction.
				statements.push(
					db
						.prepare(
							`UPDATE notification_preferences AS np SET updated_at = ?
							 FROM users u JOIN newsletter_signups s ON s.email = u.email
							 WHERE s.stable_id = ? AND s.status = 'confirmed' AND s.source = 'newsletter_page'
							   AND julianday(s.updated_at) < julianday(?)
							   AND u.email_verified_at IS NOT NULL AND u.deleted_at IS NULL AND u.deleting_at IS NULL
							   AND np.user_id = u.stable_user_id AND np.kind = 'newsletter' AND np.channel = 'email'
							   AND ${inheritedNewsletterChoiceSql} AND julianday(np.updated_at) < julianday(?)`,
						)
						.bind(updatedAt, recipient, updatedAt, updatedAt),
				)
			}
			statements.push(
				db
					.prepare(
						`UPDATE newsletter_signups SET updated_at = ?
						 WHERE stable_id = ? AND status = ?
						   AND julianday(updated_at) < julianday(?)`,
					)
					.bind(updatedAt, recipient, status, updatedAt),
			)
		}
		statements.push(
			db
				.prepare(
					`UPDATE newsletter_signups SET status = ?, source = ?, updated_at = ?
				 WHERE stable_id = ? AND status IN ${input.opted_in ? signupResubscribeGuard : signupUnsubscribeGuard}
				   AND julianday(updated_at) <= julianday(?)`,
				)
				.bind(status, input.source, updatedAt, recipient, updatedAt),
		)
		if (!input.opted_in) {
			statements.push(
				db
					.prepare(
						`INSERT INTO notification_preferences (user_id, kind, channel, enabled, source, updated_at)
					 SELECT u.stable_user_id, 'newsletter', 'email', 0, ?, ?
					 FROM users u JOIN newsletter_signups s ON s.email = u.email
					 WHERE s.stable_id = ? AND s.status = 'unsubscribed'
					   AND julianday(s.updated_at) <= julianday(?)
					   AND u.email_verified_at IS NOT NULL AND u.deleted_at IS NULL AND u.deleting_at IS NULL
					 ON CONFLICT (user_id, kind, channel) ${newsletterPreferenceConflictSql}`,
					)
					.bind(input.source, updatedAt, recipient, updatedAt),
			)
		}
		statements.push(
			db
				.prepare(
					`SELECT status = 'confirmed' AS opted_in, updated_at, source
				 FROM newsletter_signups
				 WHERE stable_id = ? AND status IN ('confirmed', 'unsubscribed')`,
				)
				.bind(recipient),
		)
	}
	const result = await db.batch<{
		opted_in: number
		updated_at: string
		source: RecipientSource
	}>(statements)
	const stored = result.at(-1)?.results[0]
	if (!stored) throw new McpCallerError('User not found.')
	return {
		stable_user_id: recipient,
		opted_in: stored.opted_in === 1,
		opt_in_updated_at: stored.updated_at,
		opt_in_source: stored.source,
	}
}
