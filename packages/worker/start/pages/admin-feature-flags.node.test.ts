import { createElement } from 'react'
import { expect, test } from 'vitest'
import type {
	AdminFeatureFlag,
	AdminFeatureFlagMetricReadout,
	FeatureFlagMetricCohort,
} from '#universal/feature-flags/types.ts'
import { renderStartPage } from '../test-support/render-start-page.ts'
import { AdminFeatureFlagsPage } from './admin-feature-flags.tsx'

const emptyCohort: FeatureFlagMetricCohort = {
	users: 0,
	eventCount: 0,
	errorCount: 0,
	errorRate: null,
	avgDurationMs: null,
}

function cohort(
	users: number,
	eventCount: number,
	errorRate: number | null = null,
	avgDurationMs: number | null = null,
): FeatureFlagMetricCohort {
	return { users, eventCount, errorCount: 0, errorRate, avgDurationMs }
}

function monthReadout(
	input: Partial<Extract<AdminFeatureFlagMetricReadout, { status: 'ok' }>> & {
		on: FeatureFlagMetricCohort
		off: FeatureFlagMetricCohort
	},
): AdminFeatureFlagMetricReadout {
	return {
		status: 'ok',
		windowStart: '2026-12-01T00:00:00.000Z',
		windowEnd: '2026-12-01T15:00:00.000Z',
		override: emptyCohort,
		overrideUsers: 0,
		orgOverride: emptyCohort,
		orgOverrideUsers: 0,
		mixedUsers: 0,
		...input,
	}
}

const sampleFlags: Array<AdminFeatureFlag> = [
	{
		key: 'files-workspace',
		description: 'Workspace Files for controlled rollout.',
		defaultEnabled: false,
		defaultAudience: 'experiments_opt_in',
		stale: false,
		successMetric: {
			eventType: 'execute',
			measure: 'event_count',
			goal: 'increase',
			hypothesis: 'Teams complete more useful agent work.',
		},
		metricReadout: monthReadout({
			on: cohort(42, 318),
			off: cohort(210, 974),
			orgOverride: cohort(18, 156),
			orgOverrideUsers: 18,
			override: cohort(2, 11),
			overrideUsers: 2,
		}),
		global: {
			enabled: true,
			rolloutPercent: null,
			audience: 'experiments_opt_in',
			note: 'Dogfood with experiments opt-in.',
			updatedByStableUserId: '0'.repeat(64),
			updatedAt: '2026-11-18T16:42:00.000Z',
		},
		orgOverrides: [
			{
				orgId: 'org_acme',
				slug: 'acme',
				displayName: 'Acme',
				personal: false,
				enabled: true,
				note: 'Platform dogfood',
				updatedByStableUserId: '0'.repeat(64),
				updatedAt: '2026-11-12T18:04:00.000Z',
			},
		],
		overrides: [
			{
				stableUserId: '1'.repeat(64),
				username: 'jane',
				enabled: true,
				updatedAt: '2026-11-20T19:10:00.000Z',
			},
		],
	},
	{
		key: 'target-progress-flag',
		description: 'Flag with a numeric target on its success metric.',
		defaultEnabled: false,
		defaultAudience: 'everyone',
		stale: false,
		successMetric: {
			eventType: 'execute',
			measure: 'event_count',
			goal: 'increase',
			hypothesis: 'Reach 10 execute calls per user.',
			target: 10,
		},
		metricReadout: monthReadout({
			on: cohort(42, 318),
			off: cohort(210, 974),
		}),
		global: {
			enabled: true,
			rolloutPercent: 50,
			audience: 'everyone',
			note: '',
			updatedByStableUserId: '0'.repeat(64),
			updatedAt: '2026-11-28T21:05:00.000Z',
		},
		orgOverrides: [],
		overrides: [],
	},
	{
		key: 'demo-indicator',
		description: 'Safe to toggle demo flag.',
		defaultEnabled: false,
		defaultAudience: 'everyone',
		stale: false,
		successMetric: null,
		global: null,
		orgOverrides: [],
		overrides: [],
	},
	{
		key: 'legacy-flag',
		description: null,
		defaultEnabled: null,
		defaultAudience: null,
		stale: true,
		successMetric: null,
		global: {
			enabled: false,
			rolloutPercent: null,
			audience: 'everyone',
			note: '',
			updatedByStableUserId: '0'.repeat(64),
			updatedAt: '2026-10-30T09:14:00.000Z',
		},
		orgOverrides: [
			{
				orgId: 'org_acme',
				slug: 'acme',
				displayName: 'Acme',
				personal: false,
				enabled: true,
				note: 'Old holdout',
				updatedByStableUserId: '0'.repeat(64),
				updatedAt: '2026-09-18T13:00:00.000Z',
			},
		],
		overrides: [],
	},
]

test('renders compact table with rollout/metric filters, override names, and target readout', async () => {
	const html = await renderStartPage(
		createElement(AdminFeatureFlagsPage, {
			payload: { ok: true, featureFlags: sampleFlags },
			currentHref: '/admin/feature-flags',
		}),
		'/admin/feature-flags',
	)
	expect(html).toContain('Admin feature flags')
	expect(html).toContain('4 flags · 2 with overrides · 1 stale')
	expect(html).toContain('Search flags, orgs, or users')
	expect(html).toContain('All (4)')
	expect(html).toContain('On (1)')
	expect(html).toContain('Off (1)')
	expect(html).toContain('Partial (1)')
	expect(html).toContain('Stale (1)')
	expect(html).toContain('On track (1)')
	expect(html).toContain('Behind (1)')
	expect(html).toContain('No metric (2)')
	expect(html).toContain('7.6 vs 4.6 / user (+63%)')
	expect(html).toContain('7.6 / 10.0 / user (76%)')
	expect(html).toContain('@acme, jane')
	expect(html).not.toContain('Add org override')
	expect(html).not.toContain('Delete stale flag')
})

test('expands on-vs-off metric panel and global switch editor when a measured flag is selected', async () => {
	const html = await renderStartPage(
		createElement(AdminFeatureFlagsPage, {
			payload: { ok: true, featureFlags: sampleFlags },
			currentHref: '/admin/feature-flags?flag=files-workspace',
		}),
		'/admin/feature-flags',
	)
	expect(html).toContain('data-testid="success-metric-files-workspace"')
	expect(html).toContain('On (fair)')
	expect(html).toContain('Off (fair)')
	expect(html).toContain('role="switch"')
	expect(html).toContain('Last updated')
	expect(html).toContain('Updated by')
	expect(html).toContain('Add org override')
	expect(html).toContain('Add override')
})

test('expands progress-to-target metric panel when a flag declares a numeric target', async () => {
	const html = await renderStartPage(
		createElement(AdminFeatureFlagsPage, {
			payload: { ok: true, featureFlags: sampleFlags },
			currentHref: '/admin/feature-flags?flag=target-progress-flag',
		}),
		'/admin/feature-flags',
	)
	const text = html.replace(/<!--.*?-->/g, '')
	expect(text).toContain('data-testid="success-metric-target-progress-flag"')
	expect(text).toContain('On (fair) vs target')
	expect(text).toContain('target: 10.0 / user')
	expect(text).toContain('Off (fair) context: 4.6 / user')
})

test('hides missing metric notice behind a disclosure for unmeasured flags', async () => {
	const html = await renderStartPage(
		createElement(AdminFeatureFlagsPage, {
			payload: { ok: true, featureFlags: sampleFlags },
			currentHref: '/admin/feature-flags?flag=demo-indicator',
		}),
		'/admin/feature-flags',
	)
	expect(html).toContain('<details')
	expect(html).toContain('No success metric declared')
})

test('expands stale flag without add-override forms or Remove buttons and shows Delete stale flag trigger', async () => {
	const html = await renderStartPage(
		createElement(AdminFeatureFlagsPage, {
			payload: { ok: true, featureFlags: sampleFlags },
			currentHref: '/admin/feature-flags?flag=legacy-flag',
		}),
		'/admin/feature-flags',
	)
	expect(html).toContain('absent from the code registry')
	expect(html).toContain('Delete stale flag')
	expect(html).not.toContain('Add org override')
	expect(html).not.toContain('Add override')
	expect(html).not.toContain('>Remove<')
})
