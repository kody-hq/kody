import { expect, test } from 'vitest'
import { faviconIcoRedirectLocation, statusFaviconPath } from './favicon.ts'
import {
	renderMaintenancePage,
	renderStatusPage,
	renderStatusUnavailablePage,
} from './status-page.ts'
import {
	statusComponents,
	type ComponentSnapshot,
	type StatusSnapshot,
} from './status-types.ts'

type Incident = StatusSnapshot['recentIncidents'][number]
type ProviderIncident = NonNullable<StatusSnapshot['providerIncidents']>[number]

function componentSnapshot(
	overrides: Partial<ComponentSnapshot> = {},
): ComponentSnapshot {
	return {
		id: 'app',
		name: 'App & API',
		status: 'operational',
		latencyMs: 42,
		uptimePct: 99.98,
		days: [
			{ day: '2026-08-03', total: 1440, failed: 0, incidentMinutes: 0 },
			{ day: '2026-08-04', total: 720, failed: 3, incidentMinutes: 0 },
			{ day: '2026-08-05', total: 1440, failed: 6, incidentMinutes: 6 },
			{ day: '2026-08-06', total: 1440, failed: 90, incidentMinutes: 90 },
		],
		...overrides,
	}
}

function snapshot(overrides: Partial<StatusSnapshot> = {}): StatusSnapshot {
	return {
		generatedAt: '2026-08-06T12:00:00.000Z',
		overallStatus: 'operational',
		components: statusComponents.map((component) =>
			componentSnapshot({ id: component.id, name: component.name }),
		),
		openIncidents: [],
		recentIncidents: [],
		providerIncidents: null,
		productionCommit: 'abc123def4567890abcdef1234567890abcdef12',
		runtimeCommit: 'def4567890abcdef1234567890abcdef12345678',
		jobsCommit: '7890abcdef1234567890abcdef1234567890abcd',
		executeHealth: {
			status: 'recent',
			source: 'organic',
			lastVerifiedAt: '2026-08-04T11:59:50.000Z',
			freshnessMs: 10_000,
			detail: 'Verified by organic MCP execute traffic 10s ago.',
		},
		...overrides,
	}
}

const incident = (overrides: Partial<Incident> = {}): Incident => ({
	id: 10,
	component: 'jobs',
	componentName: 'Jobs',
	startedAt: '2026-09-02T21:57:54.765Z',
	resolvedAt: '2026-09-02T22:00:51.866Z',
	detail: 'error',
	retrospective: null,
	...overrides,
})

const providerIncident = (shortlink: string): ProviderIncident => ({
	id: 'inc-r2',
	name: 'R2 Availability Issues',
	status: 'investigating',
	impact: 'minor',
	shortlink,
	updatedAt: '2026-08-07T19:00:00.000Z',
	affectedComponents: ['R2'],
})

const missing = (html: string, fragments: Array<string>) =>
	fragments.filter((fragment) => !html.includes(fragment))
const commitUrl = 'https://github.com/kody-hq/kody/commit/'

test('component history keeps 90 dated slots with one tracked day or no data', () => {
	const html = renderStatusPage(
		snapshot({
			generatedAt: '2026-12-05T12:00:00.000Z',
			components: [
				componentSnapshot({
					id: 'package_execution',
					name: 'Package execution',
					uptimePct: 75.27,
					days: [
						{
							day: '2026-12-05',
							total: 465,
							failed: 115,
							incidentMinutes: 115,
						},
					],
				}),
				componentSnapshot({
					status: 'unknown',
					latencyMs: null,
					uptimePct: null,
					days: [],
				}),
			],
		}),
	)

	const rows = Array.from(
		html.matchAll(
			/<div class="bars">((?:<div class="bar[^"]*" title="[^"]*"><\/div>)+)<\/div>/g,
		),
		(match) => match[1] ?? '',
	)
	expect(rows).toHaveLength(2)
	expect(rows[0]?.match(/class="bar-vacant"/g)).toHaveLength(89)
	expect(rows[0]?.match(/class="bar bad"/g)).toHaveLength(1)
	expect(rows[0]).toMatch(
		/^<div class="bar-vacant" title="2026-09-07: no data"/,
	)
	expect(rows[0]).toMatch(
		/<div class="bar bad" title="2026-12-05: 115 min incident · 75\.27% up"><\/div>$/,
	)
	expect(rows[1]?.match(/class="bar-vacant"/g)).toHaveLength(90)
	expect(html).toContain(
		'<span>2026-09-07</span><span>75.27% uptime (1 day)</span><span>2026-12-05</span>',
	)
	expect(html).toContain(
		'<span>2026-09-07</span><span>no data yet</span><span>2026-12-05</span>',
	)
})

test('manual copy uses safe Markdown and includes a public incident timeline and PWA enrollment', () => {
	const startedAt = '2026-08-04T12:00:00.000Z'
	const html = renderStatusPage(
		snapshot({
			manualIncidents: [
				{
					id: 8,
					startedAt,
					resolvedAt: null,
					title: 'Some requests delayed',
					bodyMarkdown:
						'A **delay** occurred. <script>alert(1)</script> [unsafe](javascript:alert(1)) [safe](https://example.com/)',
					impact: 'degraded',
					components: ['package_execution'],
					updates: [
						{ at: startedAt, action: 'create', note: 'Investigating.' },
					],
				},
			],
		}),
	)
	expect(html).toContain('id="manual-incident-8"')
	expect(html).toContain('Degraded performance · Package execution')
	expect(html).toContain('<strong>delay</strong>')
	expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
	expect(html).not.toContain('href="javascript:')
	expect(html).toContain('href="https://example.com/"')
	expect(html).toContain('Opened: Investigating.')
	expect(html).toContain('href="/status.webmanifest"')
	expect(html).toContain('adminStatusPushEnrollment')
})

test('status page renders components, incidents, unknown state, and escapes detail html', () => {
	const healthy = renderStatusPage(snapshot())
	expect(
		missing(healthy, [
			...statusComponents.map((component) =>
				component.name.replaceAll('&', '&amp;'),
			),
			'99.98% uptime (4 days)',
			'class="bar"',
			'class="bar partial"',
			'class="bar bad"',
			`${commitUrl}abc123def4567890abcdef1234567890abcdef12`,
			`${commitUrl}def4567890abcdef1234567890abcdef12345678`,
			`${commitUrl}7890abcdef1234567890abcdef1234567890abcd`,
			'>abc123d<',
			'>def4567<',
			'>7890abc<',
			'<noscript><meta http-equiv="refresh" content="60" /></noscript>',
			'document.documentElement.dataset.refreshTimer = String(setTimeout(() => location.reload(), 60000))',
			'<script type="module" src="/status-breakout.js"></script>',
			'<body data-overall-status="operational">',
			'data-breakout-start',
			'<span data-breakout-footer-start hidden>',
			'<button type="button" class="footer-play">Play Breakout</button>',
			`href="${statusFaviconPath('operational')}"`,
			'MCP execute',
			'Recently verified',
			'organic traffic',
			'2026-08-04T11:59:50.000Z',
			'Verified by organic MCP execute traffic 10s ago.',
		]),
	).toEqual([])
	expect(healthy).toMatch(/operational|All systems/i)

	const down = renderStatusPage(
		snapshot({
			overallStatus: 'down',
			openIncidents: [
				incident({
					id: 1,
					component: 'app_db',
					componentName: 'Primary database',
					startedAt: '2026-08-04T11:00:00.000Z',
					resolvedAt: null,
					detail: 'timeout',
				}),
			],
		}),
	)
	expect(
		missing(down, [
			'Primary database',
			'2026-08-04T11:00:00.000Z',
			`href="${statusFaviconPath('down')}"`,
			'<body data-overall-status="down">',
		]),
	).toEqual([])
	expect(down).not.toContain(`href="${statusFaviconPath('operational')}"`)

	const escaped = renderStatusPage(
		snapshot({
			recentIncidents: [incident({ detail: '<img src=x onerror=alert(1)>' })],
		}),
	)
	expect(escaped).not.toContain('<img src=x')
	expect(escaped).toContain('&lt;img src=x')

	const unknown = renderStatusPage(
		snapshot({
			overallStatus: 'unknown',
			components: statusComponents.map((component) =>
				componentSnapshot({
					id: component.id,
					name: component.name,
					status: 'unknown',
					latencyMs: null,
					uptimePct: null,
					days: [],
				}),
			),
		}),
	)
	expect(unknown).toMatch(/not available|no data/i)
	expect(unknown).toContain(`href="${statusFaviconPath('unknown')}"`)

	const executeUnknown = renderStatusPage(
		snapshot({
			executeHealth: {
				status: 'unknown',
				source: null,
				lastVerifiedAt: null,
				freshnessMs: null,
				detail:
					'Not recently exercised. Missing or stale telemetry is not an outage and is not proof the path is freshly healthy.',
			},
		}),
	)
	expect(
		missing(executeUnknown, [
			'Not recently exercised',
			'Last verified time is unknown',
			'Missing or stale telemetry is not an outage',
		]),
	).toEqual([])

	const unavailable = renderStatusUnavailablePage(
		'Status data is temporarily unavailable.',
	)
	expect(
		missing(unavailable, [
			'Status data is temporarily unavailable.',
			`href="${statusFaviconPath('unknown')}"`,
			'http-equiv="refresh"',
		]),
	).toEqual([])

	expect(
		faviconIcoRedirectLocation('https://status.kody.build/favicon.ico', 'down'),
	).toBe(`https://status.kody.build${statusFaviconPath('down')}`)

	const maintenance = renderMaintenancePage()
	expect(
		missing(maintenance, [
			'href="https://status.kody.build/"',
			`href="${statusFaviconPath('unknown')}"`,
		]),
	).toEqual([])
})

test('status page renders provider incidents separately, omits them when absent, and hides missing commits', () => {
	for (const providerIncidents of [null, []]) {
		expect(renderStatusPage(snapshot({ providerIncidents }))).not.toContain(
			'Provider incidents (Cloudflare)',
		)
	}

	const withProvider = renderStatusPage(
		snapshot({ providerIncidents: [providerIncident('https://stspg.io/r2')] }),
	)
	expect(
		missing(withProvider, [
			'Provider incidents (Cloudflare)',
			'R2 Availability Issues',
			'https://stspg.io/r2',
		]),
	).toEqual([])

	const unsafeLink = renderStatusPage(
		snapshot({ providerIncidents: [providerIncident('javascript:alert(1)')] }),
	)
	expect(unsafeLink).not.toContain('javascript:alert')
	expect(unsafeLink).toContain('https://www.cloudflarestatus.com')

	expect(
		renderStatusPage(
			snapshot({
				productionCommit: null,
				runtimeCommit: null,
				jobsCommit: null,
			}),
		),
	).not.toContain(commitUrl)
})

test('status page keeps resolved incidents glanceable and expands a retrospective', () => {
	const withoutWriteup = renderStatusPage(
		snapshot({ recentIncidents: [incident()] }),
	)
	expect(withoutWriteup).toContain('Jobs outage (resolved)</span>')
	expect(withoutWriteup).not.toContain('<div class="retrospective">')

	const withWriteup = renderStatusPage(
		snapshot({
			recentIncidents: [
				incident({
					retrospective: {
						whatHappened: 'Two failed Jobs probes.',
						impact: 'Status page looked alarming.',
						timeline: [
							{
								at: '2026-09-02T21:57:54.765Z',
								note: 'Opened after consecutive failures.',
							},
						],
						cause: 'Unconfirmed. <script>alert(1)</script>',
						whatWeDid: 'Probes recovered.',
						whatWeWillChange: 'Publish retrospectives.',
						publishedAt: '2026-09-02T22:20:00.000Z',
					},
				}),
			],
		}),
	)
	expect(
		missing(withWriteup, [
			'<details class="incident resolved" id="probe-incident-10">',
			'Jobs outage (resolved)</span>',
			'<p>error</p>',
			'<div class="retrospective">',
			'Two failed Jobs probes.',
			'&lt;script&gt;alert(1)&lt;/script&gt;',
		]),
	).toEqual([])
	expect(withWriteup).not.toContain('<script>alert(1)</script>')
})

test('attached history keeps the manual permalink and marks excluded probe incidents', () => {
	const input = snapshot({
		generatedAt: '2026-12-05T16:00:00.000Z',
		components: [
			componentSnapshot({
				id: 'package_execution',
				name: 'Package execution',
				days: [
					{
						day: '2026-12-04',
						total: 126,
						failed: 126,
						incidentMinutes: 126,
						declaredOutageMinutes: 126,
					},
					{ day: '2026-12-05', total: 480, failed: 0, incidentMinutes: 0 },
				],
			}),
		],
		attachedIncidents: [
			{
				component: 'package_execution',
				incident: {
					id: 1,
					title: 'Published retrospective',
					bodyMarkdown: 'A **published** body.',
					impact: 'major_outage',
					components: [],
					startedAt: '2026-12-05T08:01:12.000Z',
					resolvedAt: '2026-12-05T08:01:13.000Z',
					updates: [
						{
							at: '2026-12-05T08:01:12.000Z',
							action: 'create',
							note: null,
						},
						{
							at: '2026-12-05T08:01:13.000Z',
							action: 'resolve',
							note: 'Published resolution.',
						},
						{
							at: '2026-12-05T09:00:00.000Z',
							action: 'update',
							note: 'Public follow-up & next steps.',
						},
					],
				},
				windows: [
					{
						startedAt: '2026-12-04T19:15:00.000Z',
						resolvedAt: '2026-12-04T21:12:00.000Z',
					},
					{
						startedAt: '2026-12-04T21:48:00.000Z',
						resolvedAt: '2026-12-04T21:57:00.000Z',
					},
				],
			},
		],
		recentIncidents: [
			incident({
				id: 17,
				component: 'package_execution',
				componentName: 'Package execution',
				excludedReason: 'probe false positive',
			}),
		],
	})
	const html = renderStatusPage(input)
	expect(html).toContain('126 min declared outage. Published retrospective')
	expect(html).toContain('href="#manual-incident-1"')
	expect(html.match(/id="manual-incident-1"/g)).toHaveLength(1)
	expect(html).toMatch(
		/Package execution incident history[^]*<details class="incident resolved" id="manual-incident-1">\s*<summary>[^]*Major outage · 2026-12-04/,
	)
	expect(html).toContain('A <strong>published</strong> body.')
	const details = html.match(
		/<details class="incident resolved" id="manual-incident-1">\s*<summary>([^]*?)<\/summary>([^]*?)<\/details>/,
	)
	expect(details?.[1]).not.toContain('2026-12-05T08:01:12')
	expect(details?.[2]).toContain(
		'<h3>Incident updates</h3><ol><li>2026-12-05T08:01:12.000Z: Opened</li><li>2026-12-05T08:01:13.000Z: Resolved: Published resolution.</li><li>2026-12-05T09:00:00.000Z: Updated: Public follow-up &amp; next steps.</li></ol>',
	)
	expect(html).toContain('Excluded from uptime: probe false positive')
	expect(html).toContain('Package execution probe incident (resolved)')
	expect(html).not.toMatch(/<details[^>]*\sopen(?:[\s=>])/)

	const [attachment] = input.attachedIncidents!
	const multiple = renderStatusPage({
		...input,
		attachedIncidents: [
			attachment!,
			{
				...attachment!,
				incident: { ...attachment!.incident, id: 2, title: 'Second write-up' },
			},
		],
	})
	expect(multiple).toContain(
		'126 min declared outage. Published retrospective; Second write-up',
	)
	expect(multiple).toContain('href="#incident-history-package_execution"')
	expect(multiple).toContain('id="incident-history-package_execution"')
	expect(multiple).toContain('id="manual-incident-1"')
	expect(multiple).toContain('id="manual-incident-2"')
})
