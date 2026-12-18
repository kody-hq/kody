import { expect, test, vi } from 'vitest'
import { buildArtifactsTreeReadError } from './artifacts-git-retry.ts'
import {
	attachPublishPhaseTimings,
	mergePublishPhaseTimings,
	recordPublishPhaseTiming,
	timePublishExternalPushPhase,
	withPublishAttemptTotalMs,
	type PublishPhaseTimings,
} from './publish-phase-timing.ts'

test('timePublishExternalPushPhase records stable capability field names', async () => {
	const timings: PublishPhaseTimings = {}
	await timePublishExternalPushPhase(
		{ phase: 'checks/typecheck', timings },
		async () => 'ok',
	)
	expect(timings).toEqual({
		checks_typecheck_ms: expect.any(Number),
	})
	expect(timings.checks_typecheck_ms).toBeGreaterThanOrEqual(0)

	recordPublishPhaseTiming(timings, 'checks/bundle', 12)
	recordPublishPhaseTiming(timings, 'rebuild', 34)
	expect(timings).toEqual({
		checks_typecheck_ms: expect.any(Number),
		checks_bundle_ms: 12,
		rebuild_ms: 34,
	})
})

test('merge and attach keep check-bundle and rebuild separate', () => {
	const merged = withPublishAttemptTotalMs(
		mergePublishPhaseTimings(
			{ clone_ms: 5, checks_bundle_ms: 40 },
			{ rebuild_ms: 90, dependents_ms: 3 },
		),
		100,
		250,
	)
	expect(merged).toEqual({
		clone_ms: 5,
		checks_bundle_ms: 40,
		rebuild_ms: 90,
		dependents_ms: 3,
		total_ms: 150,
	})

	expect(
		attachPublishPhaseTimings(
			{ status: 'already_published', published_commit: 'commit-1' },
			{ clone_ms: 8 },
		),
	).toEqual({
		status: 'already_published',
		published_commit: 'commit-1',
		phase_timings: { clone_ms: 8 },
	})
	expect(
		attachPublishPhaseTimings(
			{ status: 'checks_failed', run_id: 'run-1' },
			{ clone_ms: 8 },
		),
	).toEqual({
		status: 'checks_failed',
		run_id: 'run-1',
	})
})

const treeError = buildArtifactsTreeReadError({
	reason: 'missing_page',
	recursive: true,
	depth: 2,
	continuation: false,
})

test.each([
	[treeError, treeError.message],
	[
		new Error(treeError.message + ' https://example.test/private?token=secret'),
		'phase_failed',
	],
	[undefined, 'phase_failed'],
])('logs only safe phase failure details (%s)', async (error, errorReason) => {
	using info = vi.spyOn(console, 'info').mockImplementation(() => {})
	const timings: PublishPhaseTimings = {}
	await expect(
		timePublishExternalPushPhase({ phase: 'clone', timings }, async () => {
			throw error
		}),
	).rejects.toBe(error)
	expect(timings.clone_ms).toBeGreaterThanOrEqual(0)
	expect(info).toHaveBeenCalledExactlyOnceWith(
		JSON.stringify({
			message: 'packagePublishExternalPush phase',
			phase: 'clone',
			durationMs: timings.clone_ms,
			outcome: 'error',
			errorReason,
		}),
	)
})
