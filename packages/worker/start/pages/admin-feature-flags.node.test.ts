import { createElement } from 'react'
import { expect, test } from 'vitest'
import type { AdminFeatureFlag } from '#universal/feature-flags/types.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { AdminFeatureFlagsPage } from './admin-feature-flags.tsx'

test('selecting a stale flag offers deletion in place of rollout and override controls', async () => {
	const emptyCohort = {
		users: 0,
		eventCount: 0,
		errorCount: 0,
		errorRate: null,
		avgDurationMs: null,
	}
	const active: AdminFeatureFlag = {
		key: 'files-workspace',
		description: 'Workspace Files',
		defaultEnabled: false,
		defaultAudience: 'everyone',
		stale: false,
		successMetric: {
			eventType: 'execute',
			measure: 'event_count',
			goal: 'increase',
			hypothesis: 'More executions per user',
		},
		metricReadout: {
			status: 'ok',
			windowStart: '2026-12-01T00:00:00.000Z',
			windowEnd: '2026-12-01T15:00:00.000Z',
			override: emptyCohort,
			overrideUsers: 0,
			orgOverride: emptyCohort,
			orgOverrideUsers: 0,
			mixedUsers: 0,
			on: { ...emptyCohort, users: 42, eventCount: 318 },
			off: { ...emptyCohort, users: 210, eventCount: 974 },
		},
		global: null,
		orgOverrides: [
			{
				orgId: 'org_acme',
				slug: 'acme',
				displayName: 'Acme',
				personal: false,
				enabled: true,
				note: '',
				updatedByStableUserId: null,
				updatedAt: '2026-11-12T18:04:00.000Z',
			},
		],
		overrides: [],
	}
	const stale: AdminFeatureFlag = {
		...active,
		key: 'legacy-flag',
		description: null,
		defaultEnabled: null,
		defaultAudience: null,
		stale: true,
		successMetric: null,
		metricReadout: undefined,
	}
	const target: AdminFeatureFlag = {
		...active,
		key: 'target-progress-flag',
		successMetric: { ...active.successMetric!, target: 10 },
	}
	function select(flag?: AdminFeatureFlag) {
		const currentHref = flag
			? `/admin/feature-flags?flag=${flag.key}`
			: '/admin/feature-flags'
		return renderStartPage(
			createElement(AdminFeatureFlagsPage, {
				payload: { ok: true, featureFlags: [active, target, stale] },
				currentHref,
			}),
			currentHref,
		)
	}

	const list = await select()
	expect(list).toContain('7.6 vs 4.6 / user (+63%)')
	expect(list).toContain('7.6 / 10.0 / user (76%)')
	expect(list).not.toContain('Add org override')

	const editable = await select(active)
	expect(editable).toContain('More executions per user')
	expect(editable).not.toContain('target-progress-flag')
	expect(editable).toContain('role="switch"')
	expect(editable).toContain('Add org override')
	expect(editable).toContain('Add override')
	expect(editable).toContain('>Remove<')
	expect(editable).not.toContain('Delete stale flag')

	const retired = await select(stale)
	expect(retired).toContain('Delete stale flag')
	expect(retired).not.toContain('role="switch"')
	expect(retired).not.toContain('Add org override')
	expect(retired).not.toContain('Add override')
	expect(retired).not.toContain('>Remove<')
})
