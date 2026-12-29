import { buildWorkspaceRunCharts } from '#universal/workspace-charts.ts'
import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import {
	HomeApps,
	HomeRepositories,
	HomeOverview,
	homeOverviewQuery,
	runLocationsQuery,
} from './workspace-home-sections.tsx'
import { LibraryUnavailable } from './workspace-library.tsx'

test.each(['home', 'library?work=receipts'])(
	'the server-rendered %s alert contains the recovery links',
	async (path) => {
		const retryHref = '/@acme/-/' + path
		const html = await renderStartPage(
			<LibraryUnavailable slug="acme" retryHref={retryHref} />,
			retryHref,
		)
		const alert = html.match(/<p\b[^>]*role="alert"[^>]*>([\s\S]*?)<\/p>/)?.[1]
		expect(alert).toContain('Couldn’t load saved work.')
		expect(alert).toContain('href="' + retryHref + '"')
		expect(alert).toContain('href="/@acme/-/apps"')
		expect(alert).toContain('href="/@acme/-/activity"')
		expect(alert).not.toContain('<div')
	},
)

test('Home keeps upcoming jobs and skills visible without run history or billing access', async () => {
	const html = await renderStartPage(
		<HomeOverview slug="acme" actorKey={null} />,
		'/@acme/-/home',
		null,
		(client) => {
			client.setQueryData(homeOverviewQuery(null, { slug: 'acme' }).queryKey, {
				slug: 'acme',
				runHistory: null,
				apps: [],
				canReadBilling: false,
			})
		},
	)
	expect(html).toContain('run-history-access-notice')
	expect(html).toContain('Coming up')
	expect(html).toContain('<summary>Skills</summary>')
	expect(html).not.toContain('Recent runs')
	expect(html).not.toContain('Where runs happened')
	expect(html).not.toContain('Credits spent by package')
})

test.each([
	['apps', HomeApps],
	['recent repositories', HomeRepositories],
	['workspace activity', HomeOverview],
] as const)(
	'Home announces pending %s before the first read finishes',
	async (label, Section) => {
		const html = await renderStartPage(
			<Section slug="acme" actorKey={null} />,
			'/@acme/-/home',
		)
		expect(html).toContain('aria-label="Loading ' + label + '"')
	},
)

test('Home mounts upcoming jobs before the overview read succeeds', async () => {
	const html = await renderStartPage(
		<HomeOverview slug="acme" actorKey={null} />,
		'/@acme/-/home',
	)
	expect(html).toContain('Loading workspace activity')
	expect(html).toContain('data-page-section="Upcoming jobs"')
	expect(html).toContain('href="/@acme/-/jobs"')
})

test('Home discloses partial history and unavailable locations even with zero runs', async () => {
	const since = '2026-12-01T00:00:00.000Z'
	const html = await renderStartPage(
		<HomeOverview slug="acme" actorKey={null} />,
		'/@acme/-/home',
		null,
		(client) => {
			client.setQueryData(
				runLocationsQuery(null, { slug: 'acme' }).queryKey,
				null,
			)
			client.setQueryData(homeOverviewQuery(null, { slug: 'acme' }).queryKey, {
				slug: 'acme',
				apps: [],
				canReadBilling: false,
				runHistory: {
					charts: buildWorkspaceRunCharts(
						{ since, until: '2026-12-07T12:00:00.000Z' },
						[],
						'2026-12-04',
					),
					summary: {
						since,
						total: 0,
						errors: 0,
						running: 0,
						ignored: 0,
						resolved: 0,
					},
				},
			})
		},
	)
	expect(html).toContain('data-run-locations-unavailable')
	expect(html).toContain('Showing runs since Dec 4, 2026.')
	expect(html).not.toContain('Execution history')
})
