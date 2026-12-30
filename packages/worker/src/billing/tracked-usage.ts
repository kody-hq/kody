import {
	parseOwnerId,
	type OwnerId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	userMeterRpc,
	type UserMeterEnv,
} from '#worker/entitlements/user-meter-client.ts'
import {
	allowanceAlert,
	fetchBilling,
	nanosPerCent,
	nanosPerMicro,
	trackedWriteTimeoutMs,
} from './tracked-counter.ts'
import {
	withDeadline,
	outboundTimeoutMs,
} from '@kody-internal/shared/with-deadline.ts'
import { usageCreditNanos } from '#universal/tracked-pricing.ts'
import { customerWriteClass } from '#universal/usage-event-types.ts'
import { monthlyCreditCapCents } from '#universal/usage-credit-policy.ts'
import type { UsageEvent } from '#worker/usage/record-usage.ts'

export async function accrueTrackedUsage(
	env: UserMeterEnv,
	event: UsageEvent,
	timestamp: string,
) {
	const nanos = usageCreditNanos(event)
	if (!nanos) return
	const userId = parseOwnerId(event.userId)
	if (!userId) return
	const delta = {
		...(event.eventType === 'outbound_fetch'
			? { fetchCount: event.eventCount ?? 1 }
			: {}),
		at: new Date(timestamp).toISOString(),
		nanos,
		// Only StorageRunner writes come from customer code. Keep unclassified
		// and bookkeeping writes in the safety cap alone.
		overhead:
			event.eventType === 'durable_object_rows_written' &&
			event.entityId !== customerWriteClass,
		id: crypto.randomUUID(),
		sentAtMs: Date.now(),
	}
	const send = () =>
		withDeadline(
			{
				label: 'user_meter.add_tracked_usage',
				timeoutMs: trackedWriteTimeoutMs,
			},
			() => userMeterRpc({ env, userId }).addTrackedUsage(delta),
		)
	try {
		await send()
	} catch (error) {
		console.warn('tracked-usage-retrying', error)
		await send()
	}
}

export async function readUsageCreditSummary(
	env: UserMeterEnv,
	userId: OwnerId,
	month: string,
) {
	if (!env.USER_METER) return null
	const {
		cost,
		covered,
		allowanceCents,
		prepaidMicroUsd,
		legacyDebitNanos = 0,
	} = await readTrackedUsage(env, userId, month)
	const cap = allowanceAlert(cost + legacyDebitNanos, monthlyCreditCapCents)
	const alert = cap
		? { ...cap, cap: true as const }
		: allowanceCents > 0
			? allowanceAlert(covered, allowanceCents)
			: null
	return {
		...(alert ? { allowanceAlert: alert } : {}),
		...(prepaidMicroUsd !== undefined
			? {
					creditBalances: {
						allowanceCents,
						remainingCents: Math.max(
							0,
							allowanceCents - Math.floor(covered / nanosPerCent),
						),
						prepaidMicroUsd,
					},
				}
			: {}),
	}
}

export function readTrackedUsage(
	env: UserMeterEnv,
	userId: OwnerId,
	month: string,
) {
	return withDeadline(
		{
			label: 'user_meter.tracked_usage_snapshot',
			timeoutMs: outboundTimeoutMs.durableObject,
		},
		() => userMeterRpc({ env, userId }).trackedUsageSnapshot(month),
	)
}

// D1 batches are atomic. Recompute posted credit from the append-only ledger
// inside the transaction so a lost reply, overlapping sweep or stale mirror
// cannot debit twice. The snapshot is cumulative, never a delta to replay.
const postedSql = `(SELECT COALESCE(-SUM(amount_micro_usd),0) FROM credit_ledger_entries
	WHERE user_id = ?1 AND month = ?2 AND meter = 'tracked_cost' AND kind = 'debit')`

export async function settleTrackedUsage(input: {
	env: Env
	userId: OwnerId
	month: string
	now: Date
}) {
	const { env, userId, month } = input
	const db = env.APP_DB
	const now = input.now.toISOString()
	const snapshot = await readTrackedUsage(env, userId, month)
	if (!snapshot.cost) return 0
	const target = Math.max(
		0,
		Math.floor(
			(snapshot.covered - snapshot.allowanceCents * nanosPerCent) /
				nanosPerMicro,
		),
	)
	const id = crypto.randomUUID()
	const [previous, entry] = await db.batch<{
		amount_micro_usd: number
		paid_micro: number
		posted: number
	}>([
		db
			.prepare(`SELECT paid_micro, ${postedSql} AS posted FROM tracked_usage_checkpoints
			WHERE org_id=?1 AND month=?2`)
			.bind(userId, month),
		db
			.prepare(`
			INSERT INTO credit_ledger_entries
				(id, user_id, kind, amount_micro_usd, meter, month, created_at)
			SELECT ?4, ?1, 'debit', -MIN(w.balance_micro_usd, ?5 - ${postedSql}), 'tracked_cost', ?2, ?3
			FROM credit_wallets w JOIN orgs o ON o.id = w.user_id
			WHERE w.user_id = ?1 AND w.balance_micro_usd > 0 AND ?5 > ${postedSql}
				AND o.deleted_at IS NULL AND o.deleting_at IS NULL
 AND (?6 OR (o.plan = 'free' AND o.stripe_plan IS NULL
				AND (o.second_agent_standard_gift_expires_at IS NULL OR o.second_agent_standard_gift_expires_at <= ?3)
				AND (o.referral_standard_credit_expires_at IS NULL OR o.referral_standard_credit_expires_at <= ?3)))
			RETURNING amount_micro_usd
		`)
			.bind(
				userId,
				month,
				now,
				id,
				target,
				Number(fetchBilling.chargeLegacyFetches),
			),
		db
			.prepare(`
			UPDATE credit_wallets SET balance_micro_usd = balance_micro_usd +
				(SELECT amount_micro_usd FROM credit_ledger_entries WHERE id = ?), updated_at = ?
			WHERE user_id = ? AND EXISTS (SELECT 1 FROM credit_ledger_entries WHERE id = ?)
		`)
			.bind(id, now, userId, id),
		db
			.prepare(`
			INSERT INTO tracked_usage_checkpoints (org_id, month, cost_nanos, covered_nanos, paid_micro)
			SELECT ?1, ?2, ?3, ?4, ${postedSql} WHERE ?3 > 0
			ON CONFLICT(org_id,month) DO UPDATE SET
				cost_nanos=MAX(cost_nanos,excluded.cost_nanos),
				covered_nanos=MAX(covered_nanos,excluded.covered_nanos),
				paid_micro=excluded.paid_micro
			WHERE cost_nanos < excluded.cost_nanos OR covered_nanos < excluded.covered_nanos
				OR paid_micro <> excluded.paid_micro
		`)
			.bind(userId, month, snapshot.cost, snapshot.covered),
	])
	const mirror = previous?.results[0]
	if (mirror && mirror.paid_micro !== mirror.posted) {
		console.warn('tracked-usage-repaired-ledger-drift', { month })
	}
	return Math.abs(entry?.results[0]?.amount_micro_usd ?? 0)
}
