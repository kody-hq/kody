import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { expect, test, vi } from 'vitest'
import { CommunityActivityDispatchCancelledError } from './errors.ts'
import {
	buildCommunityActivityRecordedEvent,
	communityActivityRecordedTopic,
} from './activity-subscription-event.ts'

function effectMock<Args extends ReadonlyArray<unknown>, A>(
	fn: (...args: Args) => A,
) {
	return (...args: Args) =>
		Effect.tryPromise({
			try: () => Promise.resolve(fn(...args)),
			catch: (error) => error,
		})
}
const mocks = vi.hoisted(() => ({
	dispatchAdminPackageSubscriptionEvent: vi.fn(),
	getCommunityActivityForAdmin: vi.fn(),
}))

vi.mock('#worker/package-invocations/admin-package-subscriptions.ts', () => ({
	dispatchAdminPackageSubscriptionEvent:
		mocks.dispatchAdminPackageSubscriptionEvent,
}))

vi.mock('./service.ts', () => ({
	getCommunityActivityForAdmin: effectMock(mocks.getCommunityActivityForAdmin),
}))

const { dispatchCommunityActivityRecordedSubscriptionEvent } =
	await import('./activity-package-subscriptions.ts')

const ratingActivity = {
	id: 'rating-1',
	kind: 'rating' as const,
	listingId: 'listing-1',
	listingName: '@owner/package',
	listingKodyId: 'package',
	actingUsername: 'rater',
	occurredAt: '2026-07-20T01:00:00.000Z',
	stars: 5,
	adaptationEffort: 2,
}

test('community activity dispatch builds metadata-only events through admin package fan-out', async () => {
	mocks.getCommunityActivityForAdmin.mockResolvedValue(ratingActivity)
	mocks.dispatchAdminPackageSubscriptionEvent.mockImplementation(
		(input: {
			getParams: () => Promise<Record<string, unknown>>
			buildIdempotencyKey: (savedPackage: { id: string }) => string
			[key: string]: unknown
		}) =>
			Effect.tryPromise({
				try: async () => [
					{
						params: await input.getParams(),
						idempotencyKey: input.buildIdempotencyKey({ id: 'package-1' }),
						input,
					},
				],
				catch: (error) => error,
			}),
	)

	const result = await runEdge(
		dispatchCommunityActivityRecordedSubscriptionEvent({
			env: {
				APP_DB: {} as D1Database,
				BUNDLE_ARTIFACTS_KV: {} as KVNamespace,
				APP_BASE_URL: 'https://heykody.dev',
			},
			eventId: 'event-1',
			kind: 'rating',
			activityId: 'rating-1',
		}),
	)

	expect(mocks.getCommunityActivityForAdmin).toHaveBeenCalledWith({
		db: expect.anything(),
		kind: 'rating',
		activityId: 'rating-1',
	})
	expect(result[0]).toMatchObject({
		params: buildCommunityActivityRecordedEvent({
			eventId: 'event-1',
			activity: ratingActivity,
		}),
		idempotencyKey:
			'community-activity:event-1:package-1:community.activity.recorded',
		input: {
			topic: communityActivityRecordedTopic,
			source: 'community-activity',
			actorTokenId: 'internal:community-activity-subscriptions',
			retryDiscoveryFailures: true,
			retryInvocationInfrastructureFailures: true,
		},
	})
	const [dispatched] = result
	const payload =
		dispatched && 'params' in dispatched ? dispatched.params : undefined
	expect(payload).toEqual({
		event: 'community.activity.recorded',
		event_id: 'event-1',
		activity: {
			id: 'rating-1',
			kind: 'rating',
			listing: {
				id: 'listing-1',
				name: '@owner/package',
				kody_id: 'package',
			},
			actor: { username: 'rater' },
			occurred_at: '2026-07-20T01:00:00.000Z',
			stars: 5,
			adaptation_effort: 2,
		},
	})
	expect(JSON.stringify(payload)).not.toContain('note')
	expect(JSON.stringify(payload)).not.toContain('user_id')

	mocks.getCommunityActivityForAdmin.mockResolvedValue(null)
	await expect(
		runEdge(
			dispatchCommunityActivityRecordedSubscriptionEvent({
				env: {
					APP_DB: {} as D1Database,
					BUNDLE_ARTIFACTS_KV: {} as KVNamespace,
					APP_BASE_URL: 'https://heykody.dev',
				},
				eventId: 'event-deleted',
				kind: 'fork',
				activityId: 'fork-deleted',
			}),
		),
	).rejects.toBeInstanceOf(CommunityActivityDispatchCancelledError)
})
