import { expect, test } from 'vitest'

import {
	claRerunEventOrder,
	pickClaRerunCandidate,
	shouldRunClaCheckJob,
} from './cla-workflow-events.ts'

test.each([
	['pull_request_target', 'opened', true],
	['pull_request_target', 'reopened', true],
	['pull_request_target', 'synchronize', true],
	['pull_request_target', 'closed', false],
	['pull_request', 'opened', false],
	['issue_comment', 'created', false],
] as const)(
	'checks CLA eligibility for %s %s',
	(eventName, action, expected) => {
		expect(shouldRunClaCheckJob({ eventName, action })).toBe(expected)
	},
)

test('post-sign re-run looks up pull_request_target only', () => {
	expect(claRerunEventOrder()).toEqual(['pull_request_target'])
})

test.each([
	['Bot', 'automation', 'kody-hq/kody', false],
	['User', 'automation[bot]', 'kody-hq/kody', false],
	['User', 'contributor', 'kody-hq/kody', true],
	['Bot', 'automation[bot]', 'example/kody', true],
	['User', 'contributor', 'example/kody', true],
] as const)(
	'routes CLA for %s %s from %s',
	(authorType, authorLogin, headRepository, run) => {
		expect(
			shouldRunClaCheckJob({
				eventName: 'pull_request_target',
				action: 'synchronize',
				repository: 'kody-hq/kody',
				headRepository,
				authorType,
				authorLogin,
			}),
		).toBe(run)
	},
)

test('re-run selection skips skipped workflow runs', () => {
	expect(
		pickClaRerunCandidate([
			{
				id: 1,
				event: 'pull_request_target',
				status: 'completed',
				conclusion: 'skipped',
			},
			{
				id: 2,
				event: 'pull_request_target',
				status: 'completed',
				conclusion: 'failure',
			},
		])?.id,
	).toBe(2)
	expect(
		pickClaRerunCandidate([
			{
				id: 3,
				event: 'pull_request_target',
				status: 'in_progress',
				conclusion: null,
			},
		])?.id,
	).toBe(3)
	expect(pickClaRerunCandidate([])).toBe(null)
})
