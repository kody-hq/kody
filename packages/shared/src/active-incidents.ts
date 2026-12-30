import { isolateState } from './isolate-state.ts'
import { apiRoutePathSegments } from './api-route-path.ts'
import { isRecord } from './is-record.ts'
import {
	isStatusComponentId,
	statusComponentName,
} from './status-components.ts'
import { isPublicIncidentCopy } from './status-manual-incident.ts'
import { withDeadline } from './with-deadline.ts'

export type ActiveIncident = {
	components: Array<string>
	startedAt: string
	detail: string
}

function publicIncident(
	value: unknown,
	manual: boolean,
): ActiveIncident | null {
	if (!isRecord(value) || value.resolvedAt !== null) return null
	const { startedAt } = value
	if (typeof startedAt !== 'string' || !Number.isFinite(Date.parse(startedAt)))
		return null
	const ids: unknown = manual ? value.components : [value.component]
	if (!Array.isArray(ids)) return null
	const components: Array<string> = []
	for (const id of ids) {
		if (typeof id !== 'string' || !isStatusComponentId(id)) return null
		components.push(statusComponentName(id))
	}
	const detail = manual ? value.title : value.detail
	if (typeof detail !== 'string' && (manual || detail !== null)) return null
	const copy = detail?.trim() || 'Status checks are failing.'
	if (!isPublicIncidentCopy(copy)) return null
	return {
		components: components.length ? components : ['Kody services'],
		startedAt: new Date(startedAt).toISOString(),
		detail: copy.length > 140 ? copy.slice(0, 139) + '…' : copy,
	}
}

export function parseActiveIncidents(snapshot: unknown): Array<ActiveIncident> {
	if (!isRecord(snapshot) || !Array.isArray(snapshot.openIncidents)) return []
	const incidents: Array<ActiveIncident> = []
	for (const item of snapshot.openIncidents) {
		const incident = publicIncident(item, false)
		if (incident) incidents.push(incident)
	}
	if (Array.isArray(snapshot.manualIncidents)) {
		for (const item of snapshot.manualIncidents) {
			const incident = publicIncident(item, true)
			if (incident) incidents.push(incident)
		}
	}
	return incidents
}

// Keep only the public projection in memory. Bound even a stuck body read,
// and expire failed lookups too so an outage cannot trigger a retry storm.
const cache = isolateState(() => ({
	until: 0,
	incidents: [] as Array<ActiveIncident>,
}))
export async function readActiveIncidents() {
	const now = Date.now()
	if (now < cache.current.until) return cache.current.incidents
	// Do not share a request's pending promise across Worker requests.
	const entry = { until: now + 30_000, incidents: [] as Array<ActiveIncident> }
	cache.current = entry
	const result = await withDeadline(
		{ label: 'public-status', timeoutMs: 350 },
		async (signal) => {
			const response = await fetch('https://status.kody.build/status.json', {
				signal,
				redirect: 'manual',
			})
			if (!response.ok) return []
			return parseActiveIncidents(await response.json())
		},
	).catch(() => ({ ok: false as const }))
	if (Array.isArray(result)) entry.incidents = result
	return entry.incidents
}

export function isExecutePath(pathname: string) {
	const path = apiRoutePathSegments(pathname).join('/')
	return (
		path === 'v1/execute' ||
		path.startsWith('v1/local-execute/') ||
		path.startsWith('v1/capability-proxy/')
	)
}

const prefix = 'Kody has an active incident affecting '
export async function withIncidentNote(message: string) {
	if (message.includes(prefix)) return message
	const incidents = await readActiveIncidents()
	if (!incidents.length) return message
	const names = new Set(incidents.flatMap((incident) => incident.components))
	return (
		message +
		' ' +
		prefix +
		[...names].join(', ') +
		'. See https://status.kody.build.'
	)
}

export async function annotateExecuteFailure(result: {
	content: Array<{ type: string; text?: string }>
	structuredContent?: unknown
}) {
	if (result.content.some((item) => item.text?.includes(prefix))) return
	const part = result.content.find(
		(item) =>
			item.type === 'text' &&
			typeof item.text === 'string' &&
			!item.text.startsWith('conversationId:'),
	)
	const original = part?.text ?? ''
	const message = await withIncidentNote(original)
	if (message === original) return
	const suffix = message.slice(original.length)
	if (part) part.text = message
	else result.content.push({ type: 'text', text: message.trim() })
	const structured = result.structuredContent
	if (!isRecord(structured)) return
	if (typeof structured.error === 'string') structured.error += suffix
	else if (
		isRecord(structured.error) &&
		typeof structured.error.message === 'string'
	) {
		structured.error.message += suffix
	}
}
