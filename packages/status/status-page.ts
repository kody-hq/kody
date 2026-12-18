import {
	statusRefreshControl,
	statusRefreshScript,
} from '@kody-internal/shared/status-refresh.ts'
import {
	dayBarClassName,
	dailyStatusRecords,
	uptimeWindowDates,
	uptimeWindowDays,
	type DailyStatusRecord,
} from './day-bars.ts'
import { renderFaviconLinks } from './favicon.ts'
import type {
	AttachedStatusIncident,
	ManualIncident,
} from '@kody-internal/shared/status-manual-incident.ts'
import { renderIncidentMarkdown } from './incident-markdown.ts'
import { uptimeWindowLabel } from './incident-rollups.ts'
import {
	cloudflareStatusPageUrl,
	sanitizeProviderIncidentShortlink,
} from './provider-incidents.ts'
import {
	statusComponentName,
	type ComponentSnapshot,
	type ExecuteHealthSnapshot,
	type IncidentView,
	type ProviderIncident,
	type StatusSnapshot,
} from './status-types.ts'

const incidentAnchorScript = `
function openLinkedIncident() {
	const id = location.hash.slice(1)
	if (!/^(manual|probe)-incident-[0-9]+$/.test(id)) return
	const incident = document.getElementById(id)
	if (incident instanceof HTMLDetailsElement) {
		incident.open = true
		incident.scrollIntoView()
	}
}
openLinkedIncident()
addEventListener('hashchange', openLinkedIncident)
document.addEventListener('click', (event) => {
	const link = event.target.closest?.('a[href^="#manual-incident-"]')
	if (link?.hash === location.hash) openLinkedIncident()
})
`

function escapeHtml(value: string): string {
	return value
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
}

const pageStyles = `
:root {
	color-scheme: light dark;
	--bg: #f8fafc;
	--card: #ffffff;
	--text: #0f172a;
	--muted: #475569;
	--border: #e2e8f0;
	--ok: #15803d;
	--down: #dc2626;
	--unknown: #475569;
	--partial: #d97706;
}
@media (prefers-color-scheme: dark) {
	:root {
		--bg: #0b1120;
		--card: #111a2e;
		--text: #e2e8f0;
		--muted: #94a3b8;
		--border: #1e2a44;
	}
}
* { box-sizing: border-box; }
body {
	margin: 0;
	font-family: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif;
	background: var(--bg);
	color: var(--text);
	line-height: 1.5;
}
main { max-width: 720px; margin: 0 auto; padding: 2rem 1rem 4rem; }
[data-refresh-part="reports"] { display: contents; }
.status-controls { display:flex; align-items:center; flex-wrap:wrap; gap:0.75rem; font-size:0.875rem; }
.status-controls a { color:inherit; }
.status-controls button { color:inherit; background:var(--card); padding:0.35rem 0.6rem; font:inherit; border:1px solid var(--border); border-radius:0.5rem; cursor:pointer; }
header { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
h1 { font-size: 1.5rem; margin: 0; }
.banner {
	margin: 1.25rem 0;
	padding: 1rem 1.25rem;
	border-radius: 0.75rem;
	font-weight: 600;
	color: #ffffff;
}
.banner.ok { background: var(--ok); }
.banner.down { background: var(--down); }
.banner.unknown { background: var(--unknown); }
.card {
	background: var(--card);
	border: 1px solid var(--border);
	border-radius: 0.75rem;
	padding: 1rem 1.25rem;
	margin-bottom: 1rem;
	overflow: hidden;
	min-width: 0;
}
.component { display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; }
.component-header { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; }
.component-name { font-weight: 600; }
.component-meta { color: var(--muted); font-size: 0.85rem; }
.dot { display: inline-block; width: 0.6rem; height: 0.6rem; border-radius: 50%; margin-right: 0.5rem; vertical-align: baseline; }
.dot.operational { background: var(--ok); }
.dot.down { background: var(--down); }
.dot.unknown { background: var(--unknown); }
/* 90 day bars: allow shrink below 2px so the row fits phone content widths
 * (iPhone ~321px after padding; min-width:2px + gaps overflowed). */
.bars {
	display: grid;
	grid-template-columns: repeat(${uptimeWindowDays}, minmax(0, 1fr));
	gap: 2px;
	height: 2rem;
	min-width: 0;
	overflow: hidden;
}
.bar {
	border-radius: 1px;
	background: var(--ok);
	min-width: 0;
}
.bar.empty { background: var(--border); }
.bar.partial { background: var(--partial); }
.bar.bad { background: var(--down); }
.bars-legend {
	display: flex;
	justify-content: space-between;
	gap: 0.5rem;
	color: var(--muted);
	font-size: 0.75rem;
	min-width: 0;
}
.bars-legend span { min-width: 0; overflow-wrap: anywhere; }
.daily-history { font-size: 0.875rem; }
.daily-history > summary { cursor: pointer; padding-block: 0.375rem; }
.daily-history-scroll { overflow-x: auto; }
.daily-history table { width: 100%; border-collapse: collapse; overflow-wrap: anywhere; }
.daily-history caption { padding: 0.25rem; color: var(--muted); text-align: left; }
.daily-history th, .daily-history td {
	padding: 0.375rem 0.25rem;
	border-top: 1px solid var(--border);
	text-align: left;
	vertical-align: top;
}
.daily-history tbody th { font-weight: normal; }
.daily-history time { white-space: nowrap; }
.daily-history a { color: inherit; }
@media (max-width: 420px) {
	.component-header:has(+ .component-description) {
		flex-direction: column;
		align-items: flex-start;
		gap: 0;
	}
}
@media (max-width: 380px) {
	.bars-legend {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		row-gap: 0;
	}
	.bars-legend span:nth-child(2) {
		grid-area: 2 / 1 / 3 / 3;
		text-align: center;
	}
	.bars-legend span:last-child { text-align: right; }
}
.incident { border-left: 3px solid var(--down); padding-left: 0.75rem; margin: 0.75rem 0; }
.incident.resolved { border-left-color: var(--ok); }
.incident-title { font-weight: 600; }
.incident-meta { color: var(--muted); font-size: 0.85rem; }
.incident > summary { cursor: pointer; overflow-wrap: anywhere; }
.incident > summary .incident-meta { display: block; }
.incident-history > .incident { margin-bottom: 0; }
.incident-history-title { margin: 0; }
.retrospective-section { margin: 0.6rem 0 0; }
.retrospective-section h3 {
	margin: 0 0 0.2rem;
	font-size: 0.8rem;
	text-transform: uppercase;
	letter-spacing: 0.03em;
	color: var(--muted);
}
.retrospective-section p,
.retrospective-section li { margin: 0; white-space: pre-wrap; }
.retrospective-section ol { margin: 0; padding-left: 1.1rem; }
.provider-section {
	margin: 2rem 0 1rem;
	padding: 1rem 1.25rem;
	border: 1px dashed var(--border);
	border-radius: 0.75rem;
	background: color-mix(in srgb, var(--card) 85%, var(--partial));
}
.provider-section h2 { margin: 0 0 0.35rem; }
.provider-lead { color: var(--muted); font-size: 0.85rem; margin: 0 0 0.75rem; }
.provider-incident {
	border-left: 3px solid var(--partial);
	border-radius: 0 0.5rem 0.5rem 0;
	padding: 0.5rem 0.75rem;
	margin: 0.75rem 0 0;
	background: var(--card);
}
.provider-incident-title { font-weight: 600; }
.provider-incident-meta { color: var(--muted); font-size: 0.85rem; }
.provider-incident a { color: inherit; }
h2 { font-size: 1.1rem; margin: 2rem 0 0.75rem; }
footer { margin-top: 2.5rem; color: var(--muted); font-size: 0.85rem; }
footer a { color: inherit; }
.play-button {
	display: block;
	width: 100%;
	margin: -0.25rem 0 1.25rem;
	padding: 0.7rem 1rem;
	border: 1px dashed var(--muted);
	border-radius: 0.75rem;
	background: var(--card);
	color: var(--text);
	font: inherit;
	font-weight: 600;
	cursor: pointer;
}
.play-button:hover { border-style: solid; }
.play-button[hidden] { display: none; }
.footer-play {
	padding: 0;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	text-decoration: underline;
	cursor: pointer;
}
html.breakout-active,
html.breakout-active body { overflow: hidden; }
html.breakout-active body { user-select: none; -webkit-user-select: none; }
html.breakout-active main {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(min(22rem, 100%), 1fr));
	gap: 0.75rem;
	align-content: start;
	max-width: none;
	margin: 0;
	padding: 1rem;
	transform-origin: top left;
}
html.breakout-active main > * { margin: 0; }
html.breakout-active main > :is(header, .banner, h2, footer, p, .provider-section) { grid-column: 1 / -1; }
html.breakout-active .bars { gap: 1px; }
.breakout-canvas { position: fixed; inset: 0; z-index: 10; touch-action: none; cursor: none; }
.breakout-hud {
	position: fixed;
	inset: auto 0 0;
	z-index: 11;
	display: flex;
	flex-wrap: wrap;
	gap: 0.25rem 1.25rem;
	align-items: center;
	padding: 0.4rem 1rem;
	color: var(--muted);
	font-size: 0.8rem;
	pointer-events: none;
}
.breakout-live { margin-left: auto; }
.breakout-hud button,
.breakout-panel button,
.breakout-toast button {
	pointer-events: auto;
	padding: 0.3rem 0.7rem;
	border: 1px solid var(--border);
	border-radius: 0.5rem;
	background: var(--card);
	color: var(--text);
	font: inherit;
	cursor: pointer;
}
.breakout-panel,
.breakout-toast {
	position: fixed;
	left: 50%;
	z-index: 12;
	transform: translateX(-50%);
	background: var(--card);
	border: 1px solid var(--border);
	border-radius: 0.75rem;
	box-shadow: 0 20px 50px rgb(0 0 0 / 0.35);
}
.breakout-panel { top: 30%; width: min(24rem, 90vw); padding: 1.25rem 1.5rem; text-align: center; }
.breakout-panel h2 { margin: 0 0 0.25rem; }
.breakout-panel p { margin: 0 0 1rem; color: var(--muted); }
.breakout-actions { display: flex; gap: 0.5rem; justify-content: center; }
.breakout-panel .breakout-primary { background: var(--text); color: var(--bg); border-color: var(--text); }
.breakout-toast {
	top: 1rem;
	width: max-content;
	max-width: 90vw;
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem 0.75rem;
	align-items: center;
	padding: 0.6rem 0.9rem;
	border-color: var(--ok);
	font-weight: 600;
}
.breakout-panel[hidden],
.breakout-toast[hidden] { display: none; }
`

function bannerFor(snapshot: StatusSnapshot): { label: string; kind: string } {
	switch (snapshot.overallStatus) {
		case 'operational':
			return { label: 'All systems operational', kind: 'ok' }
		case 'down':
			return { label: 'Some systems are experiencing problems', kind: 'down' }
		case 'unknown':
			return { label: 'Status data is not available yet', kind: 'unknown' }
		default: {
			snapshot.overallStatus satisfies never
			throw new Error(
				`Unknown overall status: ${String(snapshot.overallStatus)}`,
			)
		}
	}
}

function dailyIncidentTitles(record: DailyStatusRecord): string {
	return record.incidents.map(({ incident }) => incident.title).join('; ')
}

function renderDayBars(records: ReadonlyArray<DailyStatusRecord>): string {
	const bars = records
		.map((record) => {
			const className = record.day ? dayBarClassName(record.kind) : 'bar-vacant'
			const outcome = `${record.date}: ${record.outcome}`
			if (!record.incidentHref) {
				return `<div class="${className}" title="${escapeHtml(outcome)}"></div>`
			}
			const title = escapeHtml(`${outcome}. ${dailyIncidentTitles(record)}`)
			const label =
				record.incidents.length === 1
					? title
					: `${title}. View component incident history.`
			return `<a class="${className}" title="${title}" aria-label="${label}" href="${escapeHtml(record.incidentHref)}" tabindex="-1"></a>`
		})
		.join('')
	return `<div class="bars">${bars}</div>`
}

function renderDailyHistory(
	component: ComponentSnapshot,
	records: ReadonlyArray<DailyStatusRecord>,
): string {
	const rows = records
		.map((record) => {
			const date = escapeHtml(record.date)
			const probes =
				record.probeTotal > 0
					? `${record.probeTotal - record.probeFailed} of ${record.probeTotal} checks passed`
					: record.day?.declaredOutageMinutes
						? 'no probe data'
						: ''
			const incidents = record.incidentHref
				? `<a href="${escapeHtml(record.incidentHref)}">${escapeHtml(dailyIncidentTitles(record))}</a>`
				: record.day?.incidentMinutes || record.day?.declaredOutageMinutes
					? 'No linked incident report'
					: 'None'
			return `<tr><th scope="row"><time datetime="${date}">${date}</time></th><td>${escapeHtml(record.outcome)}${probes ? `<br><span class="component-meta">${probes}</span>` : ''}</td><td>${incidents}</td></tr>`
		})
		.join('\n')
	return `<details class="daily-history" id="daily-history-${component.id}">
	<summary>View daily history</summary>
	<div class="daily-history-scroll">
		<table>
			<caption>${escapeHtml(component.name)} daily history (UTC)</caption>
			<thead><tr><th scope="col">Date</th><th scope="col">Outcome</th><th scope="col">Incidents</th></tr></thead>
			<tbody>${rows}</tbody>
		</table>
	</div>
</details>`
}

function renderExecuteHealth(executeHealth: ExecuteHealthSnapshot): string {
	const statusLabel =
		executeHealth.status === 'recent'
			? 'Recently verified'
			: 'Not recently exercised'
	const source =
		executeHealth.source === 'organic'
			? 'organic traffic'
			: executeHealth.source === 'synthetic'
				? 'hourly synthetic'
				: 'no source yet'
	const verified =
		executeHealth.lastVerifiedAt === null
			? 'Last verified time is unknown'
			: `Last verified ${escapeHtml(executeHealth.lastVerifiedAt)}`
	return `<div class="card component">
	<div class="component-header">
		<span class="component-name"><span class="dot ${executeHealth.status === 'recent' ? 'operational' : 'unknown'}"></span>MCP execute</span>
		<span class="component-meta">${escapeHtml(statusLabel)} · ${escapeHtml(source)}</span>
	</div>
	<p class="component-meta">${escapeHtml(executeHealth.detail)}</p>
	<p class="component-meta">${verified}</p>
</div>`
}

function renderComponent(
	component: ComponentSnapshot,
	windowDates: ReadonlyArray<string>,
	attachments: ReadonlyArray<AttachedStatusIncident>,
): string {
	const statusLabel =
		component.status === 'operational'
			? 'Operational'
			: component.status === 'down'
				? 'Down'
				: 'Unknown'
	const uptime =
		component.uptimePct === null
			? 'no data yet'
			: `${component.uptimePct.toFixed(2)}% uptime (${uptimeWindowLabel(component.days)})`
	const latency =
		component.status === 'operational' && component.latencyMs !== null
			? ` · ${component.latencyMs}ms`
			: ''
	const records = dailyStatusRecords(component, windowDates, attachments)
	const firstDay = records.at(0)?.date ?? ''
	const lastDay = records.at(-1)?.date ?? ''
	return `<div class="card component">
	<div class="component-header">
		<span class="component-name"><span class="dot ${component.status}"></span>${escapeHtml(component.name)}</span>
		<span class="component-meta">${escapeHtml(statusLabel)}${latency}</span>
	</div>
	${component.description ? `<p class="component-meta component-description">${escapeHtml(component.description)}</p>` : ''}
	${renderDayBars(records)}
	<div class="bars-legend"><span>${escapeHtml(firstDay)}</span><span>${escapeHtml(uptime)}</span><span>${escapeHtml(lastDay)}</span></div>
	${renderDailyHistory(component, records)}
	${
		attachments.length
			? `<section class="incident-history" id="incident-history-${component.id}" aria-label="${escapeHtml(component.name)} incident history">
		<h2 class="incident-history-title">Incident history</h2>
		${attachments.map(renderAttachedIncident).join('\n')}
	</section>`
			: ''
	}
</div>`
}

function renderRetrospective(incident: IncidentView): string {
	const retrospective = incident.retrospective
	if (!retrospective) return ''
	const timeline = retrospective.timeline
		.map(
			(entry) =>
				`<li><span class="incident-meta">${escapeHtml(entry.at)}</span>: ${escapeHtml(entry.note)}</li>`,
		)
		.join('')
	return `<div class="retrospective">
	<div class="retrospective-section"><h3>What happened</h3><p>${escapeHtml(retrospective.whatHappened)}</p></div>
	<div class="retrospective-section"><h3>Impact</h3><p>${escapeHtml(retrospective.impact)}</p></div>
	<div class="retrospective-section"><h3>Timeline</h3><ol>${timeline}</ol></div>
	<div class="retrospective-section"><h3>Cause</h3><p>${escapeHtml(retrospective.cause)}</p></div>
	<div class="retrospective-section"><h3>What we did</h3><p>${escapeHtml(retrospective.whatWeDid)}</p></div>
	<div class="retrospective-section"><h3>What we will change</h3><p>${escapeHtml(retrospective.whatWeWillChange)}</p></div>
	<div class="incident-meta">Published ${escapeHtml(retrospective.publishedAt)}</div>
</div>`
}

function renderIncident(incident: IncidentView): string {
	const resolved = incident.resolvedAt !== null
	const impact = incident.excludedReason
		? `Excluded from uptime: ${escapeHtml(incident.excludedReason)}`
		: resolved
			? 'Outage (resolved)'
			: 'Outage (ongoing)'
	const timing = resolved
		? `${escapeHtml(incident.startedAt)} → ${escapeHtml(incident.resolvedAt ?? '')}`
		: `since ${escapeHtml(incident.startedAt)}`
	return `<details class="incident${resolved ? ' resolved' : ''}" id="probe-incident-${incident.id}">
	<summary><span class="incident-title">${escapeHtml(incident.componentName)} ${incident.excludedReason ? 'probe incident (resolved)' : resolved ? 'outage (resolved)' : 'is down'}</span>
	<span class="incident-meta">${impact} · ${timing}</span></summary>
	${incident.detail ? `<p>${escapeHtml(incident.detail)}</p>` : ''}
	${renderRetrospective(incident)}
</details>`
}

function manualIncidentImpact(impact: ManualIncident['impact']): string {
	return {
		degraded: 'Degraded performance',
		partial_outage: 'Partial outage',
		major_outage: 'Major outage',
		maintenance: 'Maintenance',
	}[impact]
}

function renderManualIncidentContent(incident: ManualIncident): string {
	const timeline = incident.updates
		.map(
			({ at, action, note }) =>
				`<li>${escapeHtml(at)}: ${action === 'create' ? 'Opened' : action === 'resolve' ? 'Resolved' : 'Updated'}${note ? `: ${escapeHtml(note)}` : ''}</li>`,
		)
		.join('')
	return `${renderIncidentMarkdown(incident.bodyMarkdown)}
	<h3>Incident updates</h3><ol>${timeline}</ol>`
}

function renderAttachedIncident(attachment: AttachedStatusIncident): string {
	const { incident, windows } = attachment
	const timing = windows
		.map(({ startedAt, resolvedAt }) => `${startedAt} → ${resolvedAt}`)
		.join(' · ')
	return `<details class="incident resolved" id="manual-incident-${incident.id}">
	<summary><span class="incident-title">${escapeHtml(incident.title)}</span>
	<span class="incident-meta">${manualIncidentImpact(incident.impact)} · ${escapeHtml(timing)}</span></summary>
	${renderManualIncidentContent(incident)}
</details>`
}

function renderManualIncident(incident: ManualIncident): string {
	const resolved = incident.resolvedAt !== null
	const components = incident.components.map(statusComponentName).join(', ')
	const timing = resolved
		? `${incident.startedAt} → ${incident.resolvedAt}`
		: `since ${incident.startedAt}`
	return `<details class="incident${resolved ? ' resolved' : ''}" id="manual-incident-${incident.id}">
	<summary><span class="incident-title">${escapeHtml(incident.title)}</span>
	<span class="incident-meta">${manualIncidentImpact(incident.impact)}${resolved ? ' (resolved)' : ''}${components ? ` · ${escapeHtml(components)}` : ''} · ${escapeHtml(timing)}</span></summary>
	${renderManualIncidentContent(incident)}
</details>`
}

function renderProviderIncident(incident: ProviderIncident): string {
	const components =
		incident.affectedComponents.length > 0
			? ` · affects ${escapeHtml(incident.affectedComponents.join(', '))}`
			: ''
	const href = sanitizeProviderIncidentShortlink(incident.shortlink)
	return `<div class="provider-incident">
	<div class="provider-incident-title">${escapeHtml(incident.name)}</div>
	<div class="provider-incident-meta">${escapeHtml(incident.status)} · ${escapeHtml(incident.impact)} impact${components}</div>
	<div class="provider-incident-meta"><a href="${escapeHtml(href)}">Cloudflare status</a> · updated ${escapeHtml(incident.updatedAt)}</div>
</div>`
}

/** Public GitHub repository for the main kody worker (production deploys). */
const productionRepo = 'kody-hq/kody'

function productionCommitLink(commitSha: string): string {
	const shortSha = commitSha.slice(0, 7)
	const href = `https://github.com/${productionRepo}/commit/${escapeHtml(commitSha)}`
	return `<a href="${href}">${escapeHtml(shortSha)}</a>`
}

function renderProductionCommits(snapshot: StatusSnapshot): string {
	const parts: Array<string> = []
	if (snapshot.productionCommit) {
		parts.push(`app ${productionCommitLink(snapshot.productionCommit)}`)
	}
	if (snapshot.runtimeCommit) {
		parts.push(`runtime ${productionCommitLink(snapshot.runtimeCommit)}`)
	}
	if (snapshot.jobsCommit) {
		parts.push(`jobs ${productionCommitLink(snapshot.jobsCommit)}`)
	}
	if (parts.length === 0) return ''
	return `Production ${parts.join(' · ')} · `
}

function renderProviderIncidentsSection(
	incidents: Array<ProviderIncident> | null | undefined,
): string {
	if (incidents == null || incidents.length === 0) return ''
	return `<section class="provider-section" aria-label="Provider incidents from Cloudflare">
	<h2>Provider incidents (Cloudflare)</h2>
	<p class="provider-lead">Declared by Cloudflare on <a href="${escapeHtml(cloudflareStatusPageUrl)}">cloudflarestatus.com</a>. Separate from kody's measured component health.</p>
	${incidents.map(renderProviderIncident).join('\n')}
</section>`
}

const statusPageUrl = 'https://status.kody.build/'

/** Static HTML for origin-edge maintenance. No Durable Object or D1. */
export function renderMaintenancePage(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Kody is in maintenance</title>
${renderFaviconLinks('unknown')}
<style>${pageStyles}</style>
</head>
<body>
<main>
	<header>
		<h1>Kody is in maintenance</h1>
	</header>
	<div class="banner unknown">Service restore in progress</div>
	<div class="card">
		<p>Kody is in maintenance. We are restoring service; nothing you need to do. Check <a href="${statusPageUrl}">status.kody.build</a> for updates.</p>
	</div>
</main>
</body>
</html>`
}

/** Controlled 503 HTML when the status Durable Object is unavailable. */
export function renderStatusUnavailablePage(message: string): string {
	return renderStatusDocument({ label: message, kind: 'unknown' }, '')
}

export function renderStatusPage(snapshot: StatusSnapshot): string {
	const banner = bannerFor(snapshot)
	const windowDates = uptimeWindowDates(Date.parse(snapshot.generatedAt))
	const components = snapshot.components
		.map((component) =>
			renderComponent(
				component,
				windowDates,
				(snapshot.attachedIncidents ?? []).filter(
					(entry) => entry.component === component.id,
				),
			),
		)
		.join('\n')
	const manual = snapshot.manualIncidents ?? []
	const open = [
		...manual
			.filter((incident) => incident.resolvedAt === null)
			.map(renderManualIncident),
		...snapshot.openIncidents.map(renderIncident),
	]
	const resolved = [
		...manual
			.filter((incident) => incident.resolvedAt !== null)
			.map(renderManualIncident),
		...snapshot.recentIncidents.map(renderIncident),
	]
	const openIncidents =
		open.length > 0 ? `<h2>Open incidents</h2>${open.join('\n')}` : ''
	const providerIncidents = renderProviderIncidentsSection(
		snapshot.providerIncidents,
	)
	const recentIncidents =
		resolved.length > 0
			? `<h2>Past incidents</h2>${resolved.join('\n')}`
			: '<h2>Past incidents</h2><p class="component-meta">No incidents recorded in the last 90 days.</p>'
	const reports = `${renderExecuteHealth(snapshot.executeHealth)}
    ${components}
    ${openIncidents}
    ${providerIncidents}
    ${recentIncidents}`
	return renderStatusDocument(banner, reports, snapshot)
}

function renderStatusDocument(
	banner: ReturnType<typeof bannerFor>,
	reports: string,
	snapshot?: StatusSnapshot,
) {
	const status = snapshot?.overallStatus ?? 'unknown'
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Kody status</title>
<link rel="manifest" href="/status.webmanifest" />
<link rel="apple-touch-icon" href="/status-icon.svg" />
${renderFaviconLinks(status)}
<style>${pageStyles}</style>
<script type="module" src="/status-breakout.js"></script>
<script type="module" src="/ops-notifications.js"></script>
</head>
<body data-overall-status="${status}">
<main>
	<header>
		<h1>kody status</h1>
		<span class="component-meta" data-refresh-part="time">${snapshot ? 'Updated ' + escapeHtml(snapshot.generatedAt) : ''}</span>
      <span class="status-controls">${statusRefreshControl('/', snapshot ? 60 : 30)}</span>
	</header>
	<div class="banner ${banner.kind}" data-refresh-part="banner" data-refresh-summary>${escapeHtml(banner.label)}</div>
	<button type="button" class="play-button" data-breakout-start hidden>Play while you wait</button>
  <div data-refresh-part="reports">${reports}</div>
	<footer>
		<form data-ops-notifications hidden>
			<details>
				<summary>Ops notifications (Kody admins)</summary>
				<p>On iOS, first add this page to your Home Screen and open it from there. Get an enrollment code with <code>adminStatusPushEnrollment</code>.</p>
				<label>Enrollment code <input data-ops-proof type="password" autocomplete="off" required maxlength="128" /></label>
				<button type="submit" value="subscribe">Enable on this browser</button>
				<button type="submit" value="unsubscribe">Disable on this browser</button>
				<p data-ops-result role="status"></p>
			</details>
		</form>
		<span data-refresh-part="commits">${snapshot ? renderProductionCommits(snapshot) : ''}</span>Probes run every minute from an independently deployed worker.
		<a href="https://kody.codes">kody.codes</a> ·
		<a href="/status.json">JSON</a><span data-breakout-footer-start hidden>
		· <button type="button" class="footer-play">Play Breakout</button></span>
	</footer>
</main>
${statusRefreshScript}
<script>${incidentAnchorScript}</script>
</body>
</html>`
}
