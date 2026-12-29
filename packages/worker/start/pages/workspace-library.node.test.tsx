import { expect, test } from 'vitest'
import { renderStartPage } from '../test-support/render-start-page.ts'
import {
	HomeApps,
	HomeRepositories,
	HomeOverview,
	homeOverviewQuery,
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
