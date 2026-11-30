import * as Effect from 'effect/Effect'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Clock from 'effect/Clock'
import { outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { emailD1 as d1 } from './outbound-d1.ts'
import type {
	EmailSenderRuleEffect,
	EmailSenderRuleKind,
	EmailSenderRuleRecord,
} from './types.ts'

/** Flat cap; rules are created by the authenticated owner, this is just runaway-growth protection. */
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export const maxEmailSenderRulesPerUser = 200

export class EmailSenderRuleValidationError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'EmailSenderRuleValidationError'
	}
}

export class EmailSenderRuleLimitError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'EmailSenderRuleLimitError'
	}
}

const nowIso = Effect.fn('sender-rules.nowIso')(function* () {
	return new Date(yield* Clock.currentTimeMillis).toISOString()
})

function normalizeSenderRuleValue(value: string) {
	return value.trim().toLowerCase()
}

function assertValidSenderRuleValue(kind: EmailSenderRuleKind, value: string) {
	if (kind === 'address') {
		const parts = value.split('@')
		if (parts.length !== 2 || !parts[0] || !parts[1] || /\s/.test(value)) {
			throw new EmailSenderRuleValidationError(
				'Address sender rules require exactly one "@" with non-empty local and domain parts and no whitespace.',
			)
		}
		return
	}

	if (kind === 'domain') {
		// `%` and `_` are SQLite LIKE wildcards and the stored value is used in
		// the subdomain-suffix LIKE pattern, so they must never reach storage.
		if (
			value.includes('@') ||
			/\s/.test(value) ||
			!value.includes('.') ||
			/[%_]/.test(value)
		) {
			throw new EmailSenderRuleValidationError(
				'Domain sender rules require a bare domain with at least one "." and no spaces, "@", "%", or "_".',
			)
		}
		return
	}

	const _exhaustive: never = kind
	throw new EmailSenderRuleValidationError(
		`Unsupported sender rule kind: ${String(_exhaustive)}`,
	)
}

function mapSenderRuleRow(row: Record<string, unknown>): EmailSenderRuleRecord {
	return {
		id: String(row['id']),
		userId: String(row['user_id']),
		kind: String(row['kind']) as EmailSenderRuleKind,
		value: String(row['value']),
		effect: String(row['effect']) as EmailSenderRuleEffect,
		note: row['note'] == null ? '' : String(row['note']),
		createdAt: String(row['created_at']),
		updatedAt: String(row['updated_at']),
	}
}

export const listEmailSenderRules = Effect.fn(
	'sender-rules.listEmailSenderRules',
)(function* (input: { db: D1Database; userId: string }) {
	const result = yield* d1('sender-rules.listEmailSenderRules.all', () =>
		input.db
			.prepare(
				`SELECT *
			FROM email_sender_rules
			WHERE user_id = ?${andLiveDeletedAtSql()}
			ORDER BY created_at ASC, id ASC`,
			)
			.bind(input.userId)
			.all<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map(
		mapSenderRuleRow,
	) satisfies Array<EmailSenderRuleRecord>
})

export const upsertEmailSenderRule = Effect.fn(
	'sender-rules.upsertEmailSenderRule',
)(function* (input: {
	db: D1Database
	userId: string
	kind: EmailSenderRuleKind
	value: string
	effect: EmailSenderRuleEffect
	note?: string
}) {
	const value = normalizeSenderRuleValue(input.value)
	yield* Effect.try({
		try: () => assertValidSenderRuleValue(input.kind, value),
		catch: toEffectError,
	})
	const note = input.note ?? ''
	const timestamp = yield* nowIso()

	const existing = yield* d1('sender-rules.upsertEmailSenderRule.first', () =>
		input.db
			.prepare(
				`SELECT *
			FROM email_sender_rules
			WHERE user_id = ?
				AND kind = ?
				AND value = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
			)
			.bind(input.userId, input.kind, value)
			.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))

	if (existing) {
		yield* d1('sender-rules.upsertEmailSenderRule.run', () =>
			input.db
				.prepare(
					`UPDATE email_sender_rules
				SET effect = ?,
					note = ?,
					updated_at = ?
				WHERE id = ?
					AND user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(
					input.effect,
					note,
					timestamp,
					String(existing['id']),
					input.userId,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return mapSenderRuleRow({
			...existing,
			effect: input.effect,
			note,
			updated_at: timestamp,
		}) satisfies EmailSenderRuleRecord
	}

	// The cap is enforced inside the INSERT itself so concurrent upserts
	// cannot race past a separate count check.
	const id = crypto.randomUUID()
	const inserted = yield* d1('sender-rules.upsertEmailSenderRule.run', () =>
		input.db
			.prepare(
				`INSERT INTO email_sender_rules (
				id, user_id, kind, value, effect, note, created_at, updated_at
			)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?
			WHERE (
				SELECT COUNT(*) FROM email_sender_rules WHERE user_id = ?
			) < ?`,
			)
			.bind(
				id,
				input.userId,
				input.kind,
				value,
				input.effect,
				note,
				timestamp,
				timestamp,
				input.userId,
				maxEmailSenderRulesPerUser,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	if (Number(inserted.meta.changes ?? 0) === 0) {
		return yield* Effect.fail(
			new EmailSenderRuleLimitError(
				`Sender rule limit reached: at most ${String(maxEmailSenderRulesPerUser)} rules per user.`,
			),
		)
	}

	return {
		id,
		userId: input.userId,
		kind: input.kind,
		value,
		effect: input.effect,
		note,
		createdAt: timestamp,
		updatedAt: timestamp,
	} satisfies EmailSenderRuleRecord
})

export const deleteEmailSenderRule = Effect.fn(
	'sender-rules.deleteEmailSenderRule',
)(function* (input: { db: D1Database; userId: string; ruleId: string }) {
	const result = yield* d1('sender-rules.deleteEmailSenderRule.run', () =>
		input.db
			.prepare(
				`DELETE FROM email_sender_rules
			WHERE id = ?
				AND user_id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(input.ruleId, input.userId)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	return (Number(result.meta.changes ?? 0) > 0) satisfies boolean
})

export const evaluateEmailSenderRules = Effect.fn(
	'sender-rules.evaluateEmailSenderRules',
)(function* (input: { db: D1Database; userId: string; senderAddress: string }) {
	const senderAddress = normalizeSenderRuleValue(input.senderAddress)
	if (!senderAddress)
		return null satisfies {
			effect: EmailSenderRuleEffect
			rule: EmailSenderRuleRecord
		} | null

	const addressRule = yield* d1(
		'sender-rules.evaluateEmailSenderRules.first',
		() =>
			input.db
				.prepare(
					`SELECT *
			FROM email_sender_rules
			WHERE user_id = ?
				AND kind = 'address'
				AND value = ?
			${andLiveDeletedAtSql()} LIMIT 1`,
				)
				.bind(input.userId, senderAddress)
				.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	if (addressRule) {
		const rule = mapSenderRuleRow(addressRule)
		return { effect: rule.effect, rule } satisfies {
			effect: EmailSenderRuleEffect
			rule: EmailSenderRuleRecord
		} | null
	}

	const atIndex = senderAddress.lastIndexOf('@')
	if (atIndex <= 0 || atIndex === senderAddress.length - 1) {
		return null satisfies {
			effect: EmailSenderRuleEffect
			rule: EmailSenderRuleRecord
		} | null
	}
	const senderDomain = senderAddress.slice(atIndex + 1)
	if (!senderDomain)
		return null satisfies {
			effect: EmailSenderRuleEffect
			rule: EmailSenderRuleRecord
		} | null

	const domainRule = yield* d1(
		'sender-rules.evaluateEmailSenderRules.first',
		() =>
			input.db
				.prepare(
					`SELECT *
			FROM email_sender_rules
			WHERE user_id = ?
				AND kind = 'domain'
				AND (
					value = ?
					OR ? LIKE '%.' || value
				)${andLiveDeletedAtSql()}
			ORDER BY length(value) DESC, id ASC LIMIT 1`,
				)
				.bind(input.userId, senderDomain, senderDomain)
				.first<Record<string, unknown>>(),
	).pipe(Effect.mapError(outboundCause))
	if (!domainRule)
		return null satisfies {
			effect: EmailSenderRuleEffect
			rule: EmailSenderRuleRecord
		} | null

	const rule = mapSenderRuleRow(domainRule)
	return { effect: rule.effect, rule } satisfies {
		effect: EmailSenderRuleEffect
		rule: EmailSenderRuleRecord
	} | null
})
