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
	const histories = Array.from(
		html.matchAll(
			/<details class="daily-history" id="daily-history-([^"]+)">\s*<summary>View daily history<\/summary>\s*<div class="daily-history-scroll">\s*<table>([^]*?)<\/table>/g,
		),
	)
	expect(histories.map((match) => match[1])).toEqual([
		'package_execution',
		'app',
	])
	expect(histories[0]?.[2]).toContain(
		'<caption>Package execution daily history (UTC)</caption>',
	)
	expect(histories[1]?.[2]).toContain(
		'<caption>App &amp; API daily history (UTC)</caption>',
	)
	expect(histories[0]?.[2]).toContain(
		'<thead><tr><th scope="col">Date</th><th scope="col">Outcome</th><th scope="col">Incidents</th></tr></thead>',
	)
	for (const [index, history] of histories.entries()) {
		const tableRows = Array.from(
			history[2]!.matchAll(
				/<tr><th scope="row"><time datetime="(\d{4}-\d{2}-\d{2})">\1<\/time><\/th><td>([^<]+)/g,
			),
			([, date, outcome]) => `${date}: ${outcome}`,
		)
		const barTitles = Array.from(
			rows[index]!.matchAll(/title="([^"]+)"/g),
			(match) => match[1],
		)
		expect(tableRows).toHaveLength(90)
		expect(new Set(tableRows.map((row) => row.slice(0, 10))).size).toBe(90)
		expect(tableRows).toEqual(barTitles)
	}
	expect(histories[0]?.[2]).toContain('350 of 465 checks passed')
	expect(
		histories[1]?.[2]?.match(/<td>no data<\/td><td>None<\/td>/g),
	).toHaveLength(90)
	expect(html).toContain(
		'<span>2026-09-07</span><span>75.27% uptime (1 day)</span><span>2026-12-05</span>',
	)
	expect(html).toContain(
		'<span>2026-09-07</span><span>no data yet</span><span>2026-12-05</span>',
	)
})

test('daily history reports isolated failures, partial outages, and gaps in readings', () => {
	const component = componentSnapshot()
	const html = renderStatusPage(
		snapshot({
			components: [
				{
					...component,
					days: [
						...component.days,
						{ day: '2026-08-02', total: 0, failed: 0, incidentMinutes: 0 },
					],
				},
			],
		}),
	)
	const history = html.match(/<tbody>([^]*?)<\/tbody>/)?.[1]
	for (const [date, outcome, checks, incidents = 'None'] of [
		['2026-08-02', 'no data', ''],
		['2026-08-03', '100% up', '1440 of 1440 checks passed'],
		[
			'2026-08-04',
			'3 isolated probe failures, no incident',
			'717 of 720 checks passed',
		],
		[
			'2026-08-05',
			'6 min incident · 99.58% up',
			'1434 of 1440 checks passed',
			'No linked incident report',
		],
		[
			'2026-08-06',
			'90 min incident · 93.75% up',
			'1350 of 1440 checks passed',
			'No linked incident report',
		],
	] as const) {
		expect(html).toContain(`title="${date}: ${outcome}"`)
		expect(history).toContain(
			`<time datetime="${date}">${date}</time></th><td>${outcome}${checks ? `<br><span class="component-meta">${checks}</span>` : ''}</td><td>${incidents}</td>`,
		)
	}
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
			'data-refresh-seconds="60" href="/"',
			'Pause updates',
			'<body data-overall-status="operational">',
			`href="${statusFaviconPath('operational')}"`,
			'MCP execute',
			'Recently verified',
			'organic traffic',
			'2026-08-04T11:59:50.000Z',
		]),
	).toEqual([])
	expect(healthy).toMatch(/operational|All systems/i)
	expect(healthy).not.toMatch(/location\.reload|http-equiv="refresh"/)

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
		]),
	).toEqual([])

	const unavailable = renderStatusUnavailablePage(
		'Status data is temporarily unavailable.',
	)
	expect(
		missing(unavailable, [
			'Status data is temporarily unavailable.',
			`href="${statusFaviconPath('unknown')}"`,
			'data-refresh-seconds="30" href="/"',
		]),
	).toEqual([])

	expect(
		faviconIcoRedirectLocation('https://status.kody.build/favicon.ico', 'down'),
	).toBe(`https://status.kody.build${statusFaviconPath('down')}`)

	expect(unavailable).not.toMatch(/location\.reload|http-equiv="refresh"/)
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
	expect(withoutWriteup).toContain('Jobs outage (resolved)')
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
			'id="probe-incident-10"',
			'Jobs outage (resolved)',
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
	expect(html).toContain('href="#manual-incident-1" tabindex="-1"></a>')
	expect(html).toContain(
		'<time datetime="2026-12-04">2026-12-04</time></th><td>126 min declared outage<br><span class="component-meta">no probe data</span></td><td><a href="#manual-incident-1">Published retrospective</a></td>',
	)
	expect(html).toContain(
		'<time datetime="2026-12-05">2026-12-05</time></th><td>100% up<br><span class="component-meta">480 of 480 checks passed</span></td><td>None</td>',
	)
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
	expect(multiple).toContain(
		'href="#incident-history-package_execution" tabindex="-1"></a>',
	)
	expect(multiple).toContain(
		'<td><a href="#incident-history-package_execution">Published retrospective; Second write-up</a></td>',
	)
	expect(multiple).toContain('id="incident-history-package_execution"')
	expect(multiple).toContain('id="manual-incident-1"')
	expect(multiple).toContain('id="manual-incident-2"')
})

function contrastRatio(
	foregroundHex: string,
	background: string | [number, number, number],
) {
	const toRgb = (hex: string): [number, number, number] => {
		const raw = hex.replace('#', '')
		return [
			Number.parseInt(raw.slice(0, 2), 16),
			Number.parseInt(raw.slice(2, 4), 16),
			Number.parseInt(raw.slice(4, 6), 16),
		]
	}
	const luminance = ([r, g, b]: [number, number, number]) => {
		const linear = [r, g, b].map((channel) => {
			const normalized = channel / 255
			return normalized <= 0.03928
				? normalized / 12.92
				: ((normalized + 0.055) / 1.055) ** 2.4
		})
		return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
	}
	const l1 = luminance(toRgb(foregroundHex))
	const l2 = luminance(
		typeof background === 'string' ? toRgb(background) : background,
	)
	return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function mixHex(
	firstHex: string,
	firstWeight: number,
	secondHex: string,
): [number, number, number] {
	const toRgb = (hex: string): [number, number, number] => {
		const raw = hex.replace('#', '')
		return [
			Number.parseInt(raw.slice(0, 2), 16),
			Number.parseInt(raw.slice(2, 4), 16),
			Number.parseInt(raw.slice(4, 6), 16),
		]
	}
	const first = toRgb(firstHex)
	const second = toRgb(secondHex)
	const secondWeight = 1 - firstWeight
	return [
		first[0] * firstWeight + second[0] * secondWeight,
		first[1] * firstWeight + second[1] * secondWeight,
		first[2] * firstWeight + second[2] * secondWeight,
	]
}

function readPaletteVars(block: string): Record<string, string> {
	const vars: Record<string, string> = {}
	for (const match of block.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6})/gi)) {
		vars[match[1]!] = match[2]!
	}
	return vars
}

test('status and maintenance page palettes meet 4.5:1 normal-text contrast in light and dark themes', () => {
	for (const html of [renderStatusPage(snapshot()), renderMaintenancePage()]) {
		const lightBlock = html.match(/:root\s*\{([^}]*)\}/)?.[1] ?? ''
		const darkBlock =
			html.match(
				/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}/,
			)?.[1] ?? ''
		const light = readPaletteVars(lightBlock)
		const dark = { ...light, ...readPaletteVars(darkBlock) }

		for (const theme of [light, dark]) {
			expect(contrastRatio('#ffffff', theme['--ok']!)).toBeGreaterThanOrEqual(
				4.5,
			)
			expect(contrastRatio('#ffffff', theme['--down']!)).toBeGreaterThanOrEqual(
				4.5,
			)
			expect(
				contrastRatio('#ffffff', theme['--unknown']!),
			).toBeGreaterThanOrEqual(4.5)
			expect(
				contrastRatio(theme['--text']!, theme['--bg']!),
			).toBeGreaterThanOrEqual(4.5)
			expect(
				contrastRatio(theme['--text']!, theme['--card']!),
			).toBeGreaterThanOrEqual(4.5)
			expect(
				contrastRatio(theme['--muted']!, theme['--bg']!),
			).toBeGreaterThanOrEqual(4.5)
			expect(
				contrastRatio(theme['--muted']!, theme['--card']!),
			).toBeGreaterThanOrEqual(4.5)
			const providerSurface = mixHex(
				theme['--card']!,
				0.85,
				theme['--partial']!,
			)
			expect(
				contrastRatio(theme['--muted']!, providerSurface),
			).toBeGreaterThanOrEqual(4.5)
		}
	}
})
