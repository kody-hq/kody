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
	--bg: #fafbfc;
	--card: #ffffff;
	--text: #18232e;
	--muted: #526171;
	--border: #dfe5eb;
	--ok: #08785b;
	--down: #bf3441;
	--unknown: #586574;
	--partial: #c77b0e;
	--healthy: #228b71;
	--fault: var(--down);
	--gutter: clamp(0.875rem, 3vw, 1.5rem);
}
@media (prefers-color-scheme: dark) {
	:root {
		--bg: #101418;
		--card: #171d23;
		--text: #eef3f7;
		--muted: #abb8c6;
		--border: #303941;
		--healthy: #4dbb97;
		--fault: #ff808a;
		--partial: #edb358;
	}
}
* { box-sizing: border-box; }
html { scrollbar-gutter: stable; scroll-padding-top: 1rem; }
body {
	margin: 0;
	font-family: system-ui, sans-serif;
	font-variant-numeric: tabular-nums;
	background: var(--bg);
	color: var(--text);
	line-height: 1.5;
	overflow-wrap: anywhere;
}
main { max-width: 50rem; margin: auto; padding: 0 1rem 4rem; }
a { color: inherit; text-underline-offset: 0.2em; }
:focus-visible { outline: 2px solid light-dark(#2360bf, #89bdff); outline-offset: 3px; border-radius: 3px; }
[data-refresh-part="reports"], .status-controls { display: contents; }
header:has(.status-controls) {
	display: grid;
	grid-template-columns: 1fr auto 8.5rem;
	align-items: center;
	gap: 0.5rem;
	padding-block: 1.75rem;
	border-bottom: 1px solid var(--border);
}
h1 { display: flex; align-items: center; gap: 0.6rem; font-size: 1.25rem; letter-spacing: -0.04em; margin: 0; }
h1 img { border-radius: 24%; }
.status-controls :is(a, button) {
	display: inline-grid;
	place-items: center;
	height: 2.375rem;
	background: var(--card);
	border: 1px solid var(--border);
	border-radius: 0.55rem;
	color: inherit;
	font: 500 0.8125rem system-ui, sans-serif;
	padding: 0 0.75rem;
	text-decoration: none;
	cursor: pointer;
}
.status-controls a { grid-column: 2; }
.status-controls button { grid-column: 3; width: 8.5rem; }
.status-controls :is(a, button):hover { border-color: var(--muted); }
.overview { display: grid; grid-template-columns: 1fr 16rem; align-items: center; gap: 0.4rem 1rem; padding-block: 2rem; }
.banner {
	display: flex;
	align-items: center;
	gap: 1rem;
	font-size: clamp(1.15rem, 4vw, 1.75rem);
	font-weight: 650;
	letter-spacing: -0.035em;
	--signal: var(--muted);
}
main > header:not(:has(.status-controls)) { padding-top: 2rem; }
main > .banner { margin-block: 1.5rem; }
.banner.ok { --signal: var(--healthy); }
.banner.down { --signal: var(--fault); }
.banner::before {
	content: "";
	flex: none;
	width: 0.875rem;
	height: 0.875rem;
	margin-left: 0.375rem;
	border-radius: 50%;
	background: var(--signal);
	box-shadow: 0 0 0 0.375rem color-mix(in srgb, var(--signal) 14%, transparent);
}
.overview a { justify-self: end; font-size: 0.875rem; font-weight: 550; }
body[data-overall-status="down"] .overview a { color: var(--fault); }
[data-refresh-part="time"], .feedback { color: var(--muted); font-size: 0.8125rem; }
[data-refresh-part="time"] { padding-left: 2.25rem; }
.feedback { display: grid; text-align: right; }
.feedback > * { grid-area: 1 / 1; }
.feedback:not(:has([aria-live]:empty)) .cadence { visibility: hidden; }
.feedback [aria-live] { color: var(--text); }
.card {
	background: var(--card);
	border: 1px solid var(--border);
	border-radius: 0.875rem;
	padding: 1.125rem var(--gutter);
	min-width: 0;
}
.component { display: flex; flex-direction: column; gap: 0.5rem; }
.component p { margin: 0; }
.service:has(+ .service) { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
.service + .service { border-top: none; border-top-left-radius: 0; border-top-right-radius: 0; }
.component-header, .section-title { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
.component-name { font-weight: 600; letter-spacing: -0.015em; }
.component-meta, .section-title span { color: var(--muted); font-size: 0.8125rem; }
.dot { display: inline-block; width: 0.5rem; height: 0.5rem; border-radius: 50%; margin-right: 0.5rem; vertical-align: 0.1em; background: var(--muted); }
.dot.operational { background: var(--healthy); }
.dot.down { background: var(--fault); }
.component-header:has(.down) .component-meta { color: var(--fault); font-weight: 600; }
.section-title { margin-bottom: 0.75rem; }
.section-title h2 { margin: 0; }
@media (max-width: 43rem) {
	.overview { grid-template-columns: 1fr; padding-block: 1.5rem; gap: 0.25rem; }
	.overview a { grid-row: 4; justify-self: start; }
	.feedback { text-align: left; }
	[data-refresh-part="time"] { padding: 0; }
}
@media (max-width: 30rem) {
	header:has(.status-controls) { padding-block: 1rem; grid-template-columns: auto 1fr; }
	h1 { grid-column: 1 / -1; margin-bottom: 0.375rem; }
	.status-controls a { grid-column: 1; }
	.status-controls button { grid-column: 2; justify-self: start; }
}
@media (max-width: 26rem) {
	.section-title { flex-wrap: wrap; }
	.component-header { flex-direction: column; align-items: start; gap: 0.125rem; }
}
/* 90 day bars: allow shrink below 2px so the row fits phone content widths
 * (iPhone ~321px after padding; min-width:2px + gaps overflowed). */
.bars {
	display: grid;
	grid-template-columns: repeat(${uptimeWindowDays}, minmax(0, 1fr));
	gap: clamp(1px, 0.25vw, 2px);
	height: 1.375rem;
	min-width: 0;
	overflow: hidden;
}
.bar {
	border-radius: 2px;
	background: var(--healthy);
	min-width: 0;
}
.bar-vacant, .bar.empty { background: var(--border); }
.bar.partial { background: var(--partial); }
.bar.bad { background: var(--fault); }
.daily-history { font-size: 0.8125rem; }
summary { cursor: pointer; }
summary:hover { text-decoration: underline; text-underline-offset: 0.2em; }
.daily-history > summary { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; min-height: 1.5rem; color: var(--muted); }
.daily-history > summary::before { content: ""; width: 0.35rem; height: 0.35rem; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); margin-right: 0.25rem; }
.daily-history[open] > summary::before { transform: rotate(45deg); }
.daily-history > summary span { margin-left: auto; color: var(--text); font-weight: 500; }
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
.incident { padding: 0.875rem 0; border-bottom: 1px solid var(--border); font-size: 0.9375rem; }
.incident-title { font-weight: 600; }
.incident-meta { color: var(--muted); font-size: 0.8125rem; }
.incident > summary::marker { color: var(--muted); }
.incident:not(.resolved) .incident-title { color: var(--fault); }
.incident > summary .incident-meta { display: block; padding-left: 1rem; margin-top: 0.25rem; }
.incident-history-title { margin: 0.5rem 0 0; font-size: 0.875rem; }
.incident-history .incident:last-child { border: 0; padding-bottom: 0; }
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
	border: 1px solid var(--border);
	border-radius: 0.75rem;
	background: color-mix(in srgb, var(--card) 95%, var(--partial));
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
footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid var(--border); color: var(--muted); font-size: 0.8125rem; }
footer > * { display: block; margin-bottom: 0.5rem; }
footer form[hidden] { display: none; }
footer input { max-width: 100%; }
footer nav { min-height: 1.5rem; }
.play-button { margin-left: 0.75rem; }
.play-button,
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
html.breakout-active main > :is(header, .overview, .section-title, #incident-log, h2, footer, p, .provider-section) { grid-column: 1 / -1; }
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
			return { label: 'Service disruption', kind: 'down' }
		case 'unknown':
			return { label: 'Status not available yet', kind: 'unknown' }
		default: {
			snapshot.overallStatus satisfies never
			throw new Error(
				`Unknown overall status: ${String(snapshot.overallStatus)}`,
			)
		}
	}
}

const utcDate = new Intl.DateTimeFormat('en-US', {
	timeZone: 'UTC',
	month: 'short',
	day: 'numeric',
	year: 'numeric',
})

function renderTime(value: string) {
	const date = new Date(value)
	if (!Number.isFinite(date.getTime())) return escapeHtml(value)
	return `<time datetime="${escapeHtml(value)}">${utcDate.format(date)} · ${date.toISOString().slice(11, 19)} UTC</time>`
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
	uptime: string,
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
	<summary>Daily history <span>${escapeHtml(uptime)}</span></summary>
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
			: `Last verified ${renderTime(executeHealth.lastVerifiedAt)}`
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
	return `<div class="card component service">
	<div class="component-header">
		<span class="component-name"><span class="dot ${component.status}"></span>${escapeHtml(component.name)}</span>
		<span class="component-meta">${escapeHtml(statusLabel)}${latency}</span>
	</div>
	${component.description ? `<p class="component-meta component-description">${escapeHtml(component.description)}</p>` : ''}
	${renderDayBars(records)}
	${renderDailyHistory(component, records, uptime)}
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
				`<li><span class="incident-meta">${renderTime(entry.at)}</span>: ${escapeHtml(entry.note)}</li>`,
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
		? `${renderTime(incident.startedAt)} → ${renderTime(incident.resolvedAt ?? '')}`
		: `since ${renderTime(incident.startedAt)}`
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
				`<li>${renderTime(at)}: ${action === 'create' ? 'Opened' : action === 'resolve' ? 'Resolved' : 'Updated'}${note ? `: ${escapeHtml(note)}` : ''}</li>`,
		)
		.join('')
	return `${renderIncidentMarkdown(incident.bodyMarkdown)}
	<h3>Incident updates</h3><ol>${timeline}</ol>`
}

function renderAttachedIncident(attachment: AttachedStatusIncident): string {
	const { incident, windows } = attachment
	const timing = windows
		.map(
			({ startedAt, resolvedAt }) =>
				`${renderTime(startedAt)} → ${renderTime(resolvedAt)}`,
		)
		.join(' · ')
	return `<details class="incident resolved" id="manual-incident-${incident.id}">
	<summary><span class="incident-title">${escapeHtml(incident.title)}</span>
	<span class="incident-meta">${manualIncidentImpact(incident.impact)} · ${timing}</span></summary>
	${renderManualIncidentContent(incident)}
</details>`
}

function renderManualIncident(incident: ManualIncident): string {
	const resolved = incident.resolvedAt !== null
	const components = incident.components.map(statusComponentName).join(', ')
	const timing = resolved
		? `${renderTime(incident.startedAt)} → ${renderTime(incident.resolvedAt ?? '')}`
		: `since ${renderTime(incident.startedAt)}`
	return `<details class="incident${resolved ? ' resolved' : ''}" id="manual-incident-${incident.id}">
	<summary><span class="incident-title">${escapeHtml(incident.title)}</span>
	<span class="incident-meta">${manualIncidentImpact(incident.impact)}${resolved ? ' (resolved)' : ''}${components ? ` · ${escapeHtml(components)}` : ''} · ${timing}</span></summary>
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
	<div class="provider-incident-meta"><a href="${escapeHtml(href)}">Cloudflare status</a> · updated ${renderTime(incident.updatedAt)}</div>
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
	return `Production ${parts.join(' · ')}`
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
		open.length > 0
			? `<h2 id="open-incidents">Open incidents</h2>${open.join('\n')}`
			: ''
	const providerIncidents = renderProviderIncidentsSection(
		snapshot.providerIncidents,
	)
	const recentIncidents =
		resolved.length > 0
			? `<h2>Past incidents</h2>${resolved.join('\n')}`
			: '<h2>Past incidents</h2><p class="component-meta">No incidents recorded in the last 90 days.</p>'
	const reports = `<div class="section-title"><h2>Services</h2><span>${utcDate.formatRange(new Date(windowDates[0]!), new Date(windowDates.at(-1)!))} · UTC</span></div>
    ${components}
    <h2>Execution activity</h2>
    ${renderExecuteHealth(snapshot.executeHealth)}
    <section id="incident-log">${openIncidents}
    ${providerIncidents}
    ${recentIncidents}</section>`
	return renderStatusDocument(banner, reports, snapshot, open.length)
}

function renderStatusDocument(
	banner: ReturnType<typeof bannerFor>,
	reports: string,
	snapshot?: StatusSnapshot,
	openCount = 0,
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
		<h1><img src="/status-icon.svg" alt="" width="30" height="30">kody status</h1>
		<span class="status-controls">${statusRefreshControl('/', snapshot ? 60 : 30)}</span>
	</header>
	<div class="overview">
		<div class="banner ${banner.kind}" data-refresh-part="banner" data-refresh-summary>${escapeHtml(banner.label)}</div>
		<a href="#incident-log"><span data-refresh-part="incident-link">${openCount ? `${openCount} open incident${openCount === 1 ? '' : 's'}` : 'Incident history'} ↓</span></a>
		<span data-refresh-part="time">${snapshot ? 'Updated ' + renderTime(snapshot.generatedAt) : 'Waiting for status data'}</span>
		<span class="feedback"><span class="cadence" data-refresh-part="cadence">Updates every ${snapshot ? 'minute' : '30 seconds'}</span><span data-refresh-notice="Could not refresh. Data may be stale."></span></span>
	</div>
	<div data-refresh-part="reports">${reports || '<p id="incident-log" class="component-meta">Incident history is temporarily unavailable.</p>'}</div>
	<footer>
		<span data-refresh-part="commits">${snapshot ? renderProductionCommits(snapshot) : ''}</span>
		<span>Probes run every minute from an independently deployed worker.</span>
		<nav><a href="https://kody.codes">kody.codes</a> · <a href="/status.json">JSON</a>
		<span data-breakout-footer-start hidden> · <button type="button" class="footer-play">Play Breakout</button></span>
		<button type="button" class="play-button" data-breakout-start hidden>Play while you wait</button></nav>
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
	</footer>
</main>
${statusRefreshScript}
<script>${incidentAnchorScript}</script>
</body>
</html>`
}
