import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { countConnectedAgentEcosystems } from '#universal/onboarding-agent-ecosystems.ts'
import { loadInboundMcpAgentKinds } from '#worker/connected-mcp-agents.ts'
import type { OAuthGrantListHelpers } from '#worker/oauth-grants.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import { joinOrgsOnPersonalOrgIdSql } from '#worker/orgs/personal-org-sql.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { evaluateSecondAgentStandardGift } from './second-agent-standard-gift.ts'

const batchSize = 8

/**
 * Repairs missed OAuth-completion evaluations, including existing eligible people.
 * Each tick scans at most eight people. The cursor moves to each person before
 * their grants are listed, so a person whose listing fails, or kills the
 * isolate, is skipped next tick and retried on the next sweep wrap instead of
 * replaying the same batch every tick.
 * D1 supports per-person checkpoints even when listings finish milliseconds
 * apart. The conditional gift write makes a repeated scan harmless.
 *
 * Skipped outside production: release probes sign the same person in on every
 * deploy, and each tick would reread all of that person's grants from KV.
 */
export async function reconcileSecondAgentStandardGifts(input: {
	env: Env
	now: Date
}) {
	if (isNonProductionRuntime(input.env)) {
		return { status: 'skipped', reason: 'non_production' } as const
	}
	const helpers = await resolveOAuthHelpers<OAuthGrantListHelpers>(input.env)
	if (!helpers) {
		throw new Error('Second-agent gift reconciliation requires OAuth storage.')
	}
	const db = input.env.APP_DB
	const cursor = await db
		.prepare(
			'SELECT after_id FROM second_agent_gift_cursor WHERE singleton = 1',
		)
		.first<{ after_id: string }>()
	if (!cursor) throw new Error('Missing second-agent gift cursor.')
	const checkpoint = db.prepare(
		'UPDATE second_agent_gift_cursor SET after_id = ? WHERE singleton = 1',
	)
	const page = await db
		.prepare(
			`SELECT u.stable_user_id FROM users u
		 ${joinOrgsOnPersonalOrgIdSql}
		 WHERE u.stable_user_id > ?
		 ${andLiveDeletedAtSql('u')} ${andLiveDeletedAtSql('o')}
		 AND u.deleting_at IS NULL AND o.deleting_at IS NULL
		 AND o.second_agent_standard_gift_granted_at IS NULL
		 ORDER BY u.stable_user_id LIMIT ?`,
		)
		.bind(cursor.after_id, batchSize)
		.all<{ stable_user_id: string }>()
	let granted = 0
	let failed = 0
	for (const row of page.results) {
		await checkpoint.bind(row.stable_user_id).run()
		try {
			// Match OAuth completion: all of the person's ecosystems count, but
			// evaluateSecondAgentStandardGift writes only their personal org.
			const agents = await loadInboundMcpAgentKinds(
				helpers,
				ownerIdFromStored(row.stable_user_id),
			)
			const result = await evaluateSecondAgentStandardGift({
				env: input.env,
				db,
				stableUserId: row.stable_user_id,
				ecosystemCount: countConnectedAgentEcosystems(agents),
				now: input.now,
			})
			if (result.outcome === 'granted') granted += 1
		} catch (error) {
			failed += 1
			console.warn(
				'second-agent-gift-reconciliation-failed',
				row.stable_user_id,
				error,
			)
		}
	}
	// A partial page ends the sweep; the next tick starts over.
	if (
		page.results.length < batchSize &&
		(page.results.length > 0 || cursor.after_id !== '')
	) {
		await checkpoint.bind('').run()
	}
	return { scanned: page.results.length, granted, failed }
}
