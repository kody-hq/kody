import { countLiveAdminUsers } from '#worker/admin/users-data.ts'
import {
	buildOpsAlertEvent,
	dispatchOpsAlert,
	readOpsAlertCooldown,
} from '#worker/ops-alert.ts'
import { readVectorIndexLayout } from './vector-index-resolver.ts'

export const vectorizeAccountAlert = 'vectorize_accounts'
/** Early warning: half the decision 0047 trigger, time to rehearse the split on a preview. */
export const vectorizeAccountWarnThreshold = 2_500
/** Decision 0047 trigger: start the split switch-on. */
export const vectorizeAccountSplitThreshold = 5_000
/** A steady count re-sends at most weekly; the factory files one card per level. */
export const vectorizeAccountAlertCooldownSeconds = 7 * 24 * 60 * 60

const runbook =
	'docs/contributing/decisions/0047-vectorize-per-user-namespaces-until-5k-users.md'

type VectorizeAccountLevel = {
	level: 'warn' | 'split'
	threshold: number
	priority: 1 | 2
	firstAction: string
}

export function vectorizeAccountAlertLevel(
	accounts: number,
): VectorizeAccountLevel | null {
	if (accounts >= vectorizeAccountSplitThreshold) {
		return {
			level: 'split',
			threshold: vectorizeAccountSplitThreshold,
			priority: 1,
			firstAction: `Start the switch-on runbook in ${runbook}: set CAPABILITY_VECTOR_INDEX_LAYOUT to backfill in production and run the forced reindex.`,
		}
	}
	if (accounts >= vectorizeAccountWarnThreshold) {
		return {
			level: 'warn',
			threshold: vectorizeAccountWarnThreshold,
			priority: 2,
			firstAction: `Rehearse the split on a preview (label preview-vectorize-split) using the verification checklist in ${runbook}.`,
		}
	}
	return null
}

export type VectorizeAccountAlertResult =
	| { status: 'skipped'; reason: 'notify_failed' | 'split_active' }
	| {
			status: 'below_threshold' | 'cooldown' | 'notified'
			accounts: number
	  }

/**
 * Hourly: count live person accounts (`adminUserList.total`, the namespace
 * proxy in decision 0047) and file one `ops.alert` card per threshold level.
 */
export async function checkVectorizeAccountsAndAlert(input: {
	env: Env
	now?: Date
}): Promise<VectorizeAccountAlertResult> {
	// The thresholds lead to the switch-on; once reads use the split there is
	// nothing left to switch and the old action would move reads backwards.
	if (readVectorIndexLayout(input.env) === 'split') {
		return { status: 'skipped', reason: 'split_active' }
	}
	const now = input.now ?? new Date()
	const accounts = await countLiveAdminUsers(input.env, now)
	const level = vectorizeAccountAlertLevel(accounts)
	if (!level) return { status: 'below_threshold', accounts }

	const cooldownKey = `${vectorizeAccountAlert}_${level.level}`
	const last = await readOpsAlertCooldown(input.env, cooldownKey)
	if (
		last !== null &&
		now.getTime() - last < vectorizeAccountAlertCooldownSeconds * 1000
	) {
		return { status: 'cooldown', accounts }
	}

	const threshold = level.threshold.toLocaleString('en-US')
	const current = accounts.toLocaleString('en-US')
	const event = buildOpsAlertEvent({
		alert: vectorizeAccountAlert,
		incident: `${level.level}_${level.threshold}`,
		title: `Vectorize accounts at ${current} (${level.level === 'split' ? 'split' : 'warn'} threshold ${threshold})`,
		summary: `live person accounts reached ${current}; every account is one Vectorize namespace in CAPABILITY_VECTOR_INDEX.`,
		threshold: `${threshold} live person accounts (warn ${vectorizeAccountWarnThreshold.toLocaleString('en-US')}, split ${vectorizeAccountSplitThreshold.toLocaleString('en-US')}, Cloudflare cap 50,000 namespaces per index)`,
		currentValue: `${current} live person accounts`,
		firstAction: level.firstAction,
		details: { accounts, level: level.level, threshold: level.threshold },
		priority: level.priority,
		now,
	})
	const status = await dispatchOpsAlert({
		env: input.env,
		event,
		cooldown: {
			key: cooldownKey,
			seconds: vectorizeAccountAlertCooldownSeconds,
		},
		source: 'vectorize-account-alert',
	})
	return status === 'notified'
		? { status: 'notified', accounts }
		: { status: 'skipped', reason: 'notify_failed' }
}
