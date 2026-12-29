import { expect, test } from 'vitest'
import {
	buildFleetDynamicWorkerCostCrossedEvent,
	buildFleetEntitlementCrossingIdempotencyKey,
	buildFleetEntitlementResourceCrossedEvent,
	buildFleetRepeatedEntitlementCrossedEvent,
	buildFleetRuntimeDurationCrossedEvent,
	fleetEntitlementCrossedTopic,
	isFleetEntitlementCrossingEventTopic,
} from './fleet-entitlement-crossing-subscription-event.ts'

const user = { id: 'user-1', username: 'maciek' }
const links = {
	insightsUrl: 'https://kody.codes/@kody-ops/packages/admin-insights/open',
	usersUrl: 'https://kody.codes/admin/users',
	observedAt: '2026-08-24T16:00:18.000Z',
}

test('fleet entitlement crossing builders keep a metadata-only operator snapshot', () => {
	const entitlement = buildFleetEntitlementResourceCrossedEvent({
		user,
		resource: 'saved_packages',
		label: 'saved packages',
		threshold: 'reached',
		current: 10,
		limit: 10,
		percentOfLimit: 1,
		...links,
	})
	const runtime = buildFleetRuntimeDurationCrossedEvent({
		user,
		totalDurationMs: 90_000_000,
		thresholdMs: 86_400_000,
		...links,
	})
	const snakeLinks = {
		insights_url: links.insightsUrl,
		users_url: links.usersUrl,
		observed_at: links.observedAt,
	}
	expect(entitlement).toEqual({
		event: fleetEntitlementCrossedTopic,
		kind: 'entitlement',
		user: { id: 'user-1', username: 'maciek' },
		resource: 'saved_packages',
		label: 'saved packages',
		threshold: 'reached',
		current: 10,
		limit: 10,
		percent_of_limit: 1,
		...snakeLinks,
	})
	expect(runtime).toEqual({
		event: fleetEntitlementCrossedTopic,
		kind: 'runtime_duration',
		user,
		total_duration_ms: 90_000_000,
		threshold_ms: 86_400_000,
		...snakeLinks,
	})
	expect(isFleetEntitlementCrossingEventTopic('user.created')).toBe(false)

	const daily = buildFleetEntitlementResourceCrossedEvent({
		user,
		resource: 'execute_unique_workers_per_day',
		label: 'unique execute workers per day',
		threshold: 'reached',
		current: 250,
		limit: 250,
		percentOfLimit: 1,
		...links,
	})
	const repeated = buildFleetRepeatedEntitlementCrossedEvent({
		user,
		resource: 'execute_unique_workers_per_day',
		daysAtLimit: 3,
		windowDays: 7,
		thresholdDays: 3,
		...links,
	})
	const cost = buildFleetDynamicWorkerCostCrossedEvent({
		user,
		uniqueWorkerDays: 1000,
		estimatedGrossUsd: 2,
		thresholdUsd: 2,
		...links,
	})
	expect([repeated.kind, cost.kind]).toEqual([
		'repeated_entitlement',
		'dynamic_worker_cost',
	])
	const keyCases = [
		[entitlement, 'entitlement:reached:saved_packages'],
		[runtime, 'runtime_duration:2026-08'],
		[daily, 'entitlement:reached:execute_unique_workers_per_day:2026-08-24'],
		[
			repeated,
			'repeated_entitlement:execute_unique_workers_per_day:2026-08-24',
		],
		[cost, 'dynamic_worker_cost:2026-08'],
	] as const
	expect(
		keyCases.map(([event]) =>
			buildFleetEntitlementCrossingIdempotencyKey({
				event,
				packageId: 'package-1',
			}),
		),
	).toEqual(
		keyCases.map(
			([, key]) =>
				`fleet-entitlement-crossing:fleet.entitlement.crossed:user-1:${key}:package-1`,
		),
	)
})
