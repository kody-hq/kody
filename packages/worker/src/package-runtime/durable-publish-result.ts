import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import {
	publishPhaseTimingFields,
	type PublishPhaseTimings,
} from '#worker/repo/publish-phase-timing.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import type { RepoCheckResult } from '#worker/repo/checks.ts'
import { isPlatformCheckFailure } from '#worker/repo/repo-checks-failed-error.ts'

/**
 * Statuses whose commit is live. `held_for_approval` is not one: its commit
 * is built but serves nobody until the owner approves it.
 */
const publishedExternalPushStatuses = ['published', 'already_published']

/**
 * The module a durable `packagePublishExternalPush` run executes. The engine
 * stores what it returns, then fails the run when it did not publish (see
 * {@link durablePublishRefusalReason}).
 */
export const durablePublishWorkflowCode = `import { kody } from 'kody:runtime'
export default async function main(params = {}) {
	return await kody.packagePublishExternalPush(params)
}`

/**
 * Why a durable publish run that did not publish fails, or null when it
 * published. Such a run fails once (no step retries) with this as last_error,
 * so it is not recorded as a success and its idempotency key is released for
 * the next attempt. The full refusal stays readable with packageRunResult.
 */
export function durablePublishRefusalReason(value: unknown): string | null {
	const result =
		value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {}
	const status = typeof result['status'] === 'string' ? result['status'] : null
	if (status !== null && publishedExternalPushStatuses.includes(status)) {
		return null
	}
	const failedChecks = Array.isArray(result['failed_checks'])
		? result['failed_checks']
				.filter(
					(check): check is Record<string, unknown> =>
						Boolean(check) && typeof check === 'object' && check.ok === false,
				)
				.map(
					(check) =>
						`${String(check['kind'])}: ${String(check['message'] ?? '').slice(0, 600)}`,
				)
				.join('; ')
		: ''
	const detail = failedChecks || String(result['message'] ?? '').slice(0, 1200)
	return `packagePublishExternalPush returned ${String(status)}${detail ? `: ${detail}` : ''}`
}

/**
 * True when a durable publish refusal came from a check Kody's own
 * infrastructure failed, so the refusal is a platform failure, not the
 * owner's outcome.
 */
export function durablePublishFailedOnPlatform(value: unknown): boolean {
	const failedChecks =
		value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)['failed_checks']
			: null
	return (
		Array.isArray(failedChecks) &&
		failedChecks.some(
			(check) =>
				Boolean(check) &&
				typeof check === 'object' &&
				isPlatformCheckFailure(check as RepoCheckResult),
		)
	)
}

/**
 * What a durable `packagePublishExternalPush` run keeps as `metadata.result`.
 * Fixed-size (commit ids, a flag, and a few numbers) so the 4 KiB run result
 * snapshot never truncates it. The full answer (manifest, static dependents,
 * hints) is not stored; read it from `packageGet` instead.
 */
export type DurablePublishRunResult = {
	status: string | null
	previous_commit: string | null
	published_commit: string | null
	enqueued_commit: string | null
	checks_rerun: boolean
	phase_timings: PublishPhaseTimings
}

function readCommit(record: Record<string, unknown>, key: string) {
	const value = record[key]
	return typeof value === 'string' && value.trim() ? value.trim() : null
}

function readPhaseTimings(value: unknown): PublishPhaseTimings {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
	const record = value as Record<string, unknown>
	const timings: PublishPhaseTimings = {}
	for (const field of publishPhaseTimingFields) {
		const ms = record[field]
		if (typeof ms === 'number' && Number.isFinite(ms)) timings[field] = ms
	}
	return timings
}

export function compactDurablePublishResult(
	value: unknown,
	enqueuedCommit: string | null,
): DurablePublishRunResult {
	const record =
		value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {}
	const status = record['status']
	return {
		status: typeof status === 'string' ? status : null,
		previous_commit: readCommit(record, 'previous_commit'),
		published_commit: readCommit(record, 'published_commit'),
		enqueued_commit: enqueuedCommit?.trim() || null,
		checks_rerun: record['checks_rerun'] === true,
		phase_timings: readPhaseTimings(record['phase_timings']),
	}
}

/**
 * Only the durable publish dispatch runs this exact module; the workflow name
 * alone is caller-supplied, so a custom inline workflow that reuses it keeps
 * its own result.
 */
export function isDurablePublishWorkflowCode(code: string) {
	return code === durablePublishWorkflowCode
}

export const describeDurablePublishState = Effect.fn(
	'durable-publish-result.describeDurablePublishState',
)(function* (input: {
	env: Env
	userId: OwnerId
	sourceId?: string | null
	commit?: string | null
}) {
	const { env, userId, sourceId, commit } = input
	let applied = 'unknown'
	let jobPins = 'unknown'
	if (sourceId && commit) {
		const [source, jobs] = yield* Effect.all(
			[
				Effect.result(
					legacy('getEntitySourceByIdForUser', () =>
						getEntitySourceByIdForUser(env.APP_DB, { id: sourceId, userId }),
					),
				),
				Effect.result(
					legacy('jobsData.listJobsForUser', () =>
						jobsData(env).listJobsForUser({ userId }),
					),
				),
			],
			{ concurrency: 'unbounded' },
		)
		if (source._tag === 'Success' && source.success) {
			const row = source.success
			applied =
				row.serving_commit === commit
					? 'yes, commit is serving'
					: row.published_commit === commit
						? row.held_commit === commit
							? 'recorded, held for approval'
							: 'recorded, not serving'
						: 'commit is not current'
		}
		if (jobs._tag === 'Success') {
			const pins = jobs.success.filter((job) => job.source_id === sourceId)
			const matching = pins.filter((job) => job.published_commit === commit)
			jobPins = pins.length
				? `${matching.length} of ${pins.length} existing jobs pinned to this commit`
				: 'no existing package jobs'
		}
	}
	return `Publish applied: ${applied}. Job rebind: ${jobPins}.`
})
