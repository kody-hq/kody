import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { requirePackageIdFromJobId } from '#worker/jobs/package-job-id.ts'
import { buildSingleTriggerEnablementHint } from './enablement-agent-hints.ts'
import { listEnablementsForInstance } from './repo.ts'

/**
 * When a scheduled job is armed (`enabled`) but has no on enablement (or only
 * paused ones), return the agent-directed enablementEnable hint. Owner-created
 * jobs auto-enable on create, so a missing hint is anomalous repair guidance
 * (not an ask-the-user prompt).
 */
export const resolveCronJobEnablementHint = Effect.fn(
	'enablements.resolveCronJobEnablementHint',
)(function* (input: {
	env: Env
	orgId: OwnerId
	jobId: string
	jobName: string
	enabled: boolean
}): Effect.fn.Return<string | null, unknown> {
	if (!input.enabled) return null
	const parsed = Result.try(() => requirePackageIdFromJobId(input.jobId))
	if (Result.isFailure(parsed)) return null
	const result = yield* Effect.result(
		listEnablementsForInstance({
			db: input.env.APP_DB,
			orgId: input.orgId,
			triggerKind: 'cron',
			instanceId: input.jobId,
		}),
	)
	if (Result.isSuccess(result)) {
		const enablements = result.success
		if (enablements.some((enablement) => enablement.state === 'on')) return null
		return buildSingleTriggerEnablementHint({
			packageId: parsed.success,
			triggerKind: 'cron',
			triggerName: input.jobName,
			reason: enablements.some((enablement) => enablement.state === 'paused')
				? 'paused'
				: 'missing',
		})
	} else {
		// Optional guidance only — never fail jobGet/list/update/runNow after the
		// underlying action already succeeded (same pattern as publish gaps).
		console.warn('cron-job-enablement-hint-failed', result.failure)
		return null
	}
})
