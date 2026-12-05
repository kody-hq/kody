import { isRecord } from '@kody-internal/shared/is-record.ts'
import {
	isPublicIncidentCopy,
	manualIncidentBodyLimit,
	manualIncidentImpacts,
	manualIncidentNoteLimit,
	manualIncidentTitleLimit,
	publicStatusComponentIds,
	statusIncidentWindowLimit,
	type AttachedStatusIncident,
	type ManualIncident,
	type ManualIncidentContent,
	type ManualIncidentImpact,
	type PublicStatusComponentId,
	type StatusIncidentWindow,
} from '@kody-internal/shared/status-manual-incident.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { readBoundedBody } from './bounded-body.ts'

// A JSON unicode escape uses six bytes per UTF-16 code unit.
const maxBodyBytes =
	6 *
		(manualIncidentTitleLimit +
			manualIncidentBodyLimit +
			manualIncidentNoteLimit) +
	4096

type MutationNote = { note?: string }
type ManualIncidentWithAttachment = ManualIncident & {
	attachment?: Omit<AttachedStatusIncident, 'incident'>
}
export type ManualIncidentAction =
	| { action: 'list' }
	| ({ action: 'create' } & ManualIncidentContent & MutationNote)
	| ({ action: 'update'; id: number } & Partial<ManualIncidentContent> &
			MutationNote)
	| ({ action: 'resolve'; id: number } & MutationNote)
	| { action: 'exclude'; id: number; reason: string; actor: string }
	| {
			action: 'attach'
			id: number
			component: PublicStatusComponentId
			windows: Array<StatusIncidentWindow>
			actor: string
	  }
export type ManualIncidentResult =
	| {
			ok: true
			incidents: Array<ManualIncidentWithAttachment>
			excludedAttempts?: Array<{ day: string; total: number; failed: number }>
	  }
	| {
			ok: false
			error:
				| 'not-found'
				| 'resolved'
				| 'update-limit'
				| 'conflict'
				| 'samples-unavailable'
	  }

function readWindow(value: unknown): StatusIncidentWindow | null {
	if (!isRecord(value)) return null
	const { startedAt, resolvedAt } = value
	if (typeof startedAt !== 'string' || typeof resolvedAt !== 'string')
		return null
	const start = Date.parse(startedAt)
	const end = Date.parse(resolvedAt)
	if (
		!Number.isFinite(start) ||
		!Number.isFinite(end) ||
		end <= start ||
		new Date(start).toISOString() !== startedAt ||
		new Date(end).toISOString() !== resolvedAt
	)
		return null
	return { startedAt, resolvedAt }
}

function readCopy(value: unknown, limit: number, multiline = false) {
	if (typeof value !== 'string') return null
	const text = value.trim()
	if (!text || text.length > limit || !isPublicIncidentCopy(text)) return null
	if (
		multiline
			? /[^\S ]|\p{Cc}/u.test(text.replace(/[\r\n\t]/g, ''))
			: /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)
	)
		return null
	return text
}

export function parseManualIncidentAction(
	value: unknown,
): ManualIncidentAction | null {
	if (!isRecord(value)) return null
	const { action } = value
	if (action === 'list') return { action }
	if (value.confirmPublic !== true) return null
	if (action === 'exclude' || action === 'attach') {
		const { id, actor } = value
		if (
			typeof id !== 'number' ||
			!Number.isSafeInteger(id) ||
			id < 1 ||
			typeof actor !== 'string' ||
			!/^[\w:-]{1,128}$/.test(actor)
		)
			return null
		if (action === 'exclude') {
			const reason = readCopy(value.reason, manualIncidentNoteLimit)
			return reason ? { action, id, actor, reason } : null
		}
		const component = publicStatusComponentIds.find(
			(id) => id === value.component,
		)
		if (
			!component ||
			!Array.isArray(value.windows) ||
			value.windows.length < 1 ||
			value.windows.length > statusIncidentWindowLimit
		)
			return null
		const windows: Array<StatusIncidentWindow> = []
		for (const entry of value.windows) {
			const window = readWindow(entry)
			if (!window) return null
			windows.push(window)
		}
		windows.sort((a, b) => a.startedAt.localeCompare(b.startedAt))
		if (
			windows.some(
				(window, i) => i > 0 && window.startedAt < windows[i - 1]!.resolvedAt,
			)
		)
			return null
		return { action, id, actor, component, windows }
	}
	if (action !== 'create' && action !== 'update' && action !== 'resolve')
		return null
	const note =
		value.note === undefined
			? undefined
			: readCopy(value.note, manualIncidentNoteLimit)
	if (note === null) return null
	const actionNote = note === undefined ? {} : { note }
	if (action === 'resolve') {
		return typeof value.id === 'number' &&
			Number.isSafeInteger(value.id) &&
			value.id > 0
			? { action, id: value.id, ...actionNote }
			: null
	}
	const content: Partial<ManualIncidentContent> = {}
	if (value.title !== undefined) {
		const title = readCopy(value.title, manualIncidentTitleLimit)
		if (title === null) return null
		content.title = title
	}
	if (value.bodyMarkdown !== undefined) {
		const body = readCopy(value.bodyMarkdown, manualIncidentBodyLimit, true)
		if (body === null) return null
		content.bodyMarkdown = body
	}
	if (value.impact !== undefined) {
		if (!manualIncidentImpacts.includes(value.impact as ManualIncidentImpact))
			return null
		content.impact = value.impact as ManualIncidentImpact
	}
	if (value.components !== undefined) {
		if (
			!Array.isArray(value.components) ||
			value.components.length > publicStatusComponentIds.length ||
			value.components.some(
				(component) => !publicStatusComponentIds.includes(component),
			)
		)
			return null
		content.components = [
			...new Set(value.components),
		] as Array<PublicStatusComponentId>
	}
	if (action === 'create') {
		const { title, bodyMarkdown, impact, components = [] } = content
		return title && bodyMarkdown && impact
			? { action, title, bodyMarkdown, impact, components, ...actionNote }
			: null
	}
	if (
		typeof value.id !== 'number' ||
		!Number.isSafeInteger(value.id) ||
		value.id < 1 ||
		(!Object.keys(content).length && note === undefined)
	)
		return null
	return { action, id: value.id, ...content, ...actionNote }
}

export class ManualIncidents {
	private readonly storage: DurableObjectStorage

	constructor(storage: DurableObjectStorage) {
		this.storage = storage
	}

	initialize() {
		this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS manual_incidents (
			id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL, resolved_at INTEGER, content TEXT NOT NULL
		)`)
		this.storage.sql
			.exec(`CREATE TABLE IF NOT EXISTS manual_incident_attachments (
			incident_id INTEGER PRIMARY KEY, component TEXT NOT NULL, windows TEXT NOT NULL,
			attached_at INTEGER NOT NULL, actor TEXT NOT NULL
		)`)
	}

	private snapshot(row: { id: number; content: string }): ManualIncident {
		return {
			...(JSON.parse(row.content) as Omit<ManualIncident, 'id'>),
			id: row.id,
		}
	}

	list(): Array<ManualIncident> {
		return [
			...this.storage.sql
				.exec<{ id: number; content: string }>(
					`SELECT id, content FROM manual_incidents WHERE resolved_at IS NULL ORDER BY started_at DESC, id DESC`,
				)
				.toArray(),
			...this.storage.sql
				.exec<{ id: number; content: string }>(
					`SELECT id, content FROM manual_incidents WHERE resolved_at IS NOT NULL
						AND id NOT IN (SELECT incident_id FROM manual_incident_attachments)
						ORDER BY resolved_at DESC, id DESC LIMIT 20`,
				)
				.toArray(),
		].map((row) => this.snapshot(row))
	}

	get(id: number): ManualIncidentWithAttachment | null {
		const row = this.storage.sql
			.exec<{
				id: number
				content: string
				component: PublicStatusComponentId | null
				windows: string | null
			}>(
				`SELECT m.id, m.content, a.component, a.windows FROM manual_incidents m
				LEFT JOIN manual_incident_attachments a ON a.incident_id = m.id
				WHERE m.id = ?`,
				id,
			)
			.toArray()[0]
		if (!row) return null
		const incident = this.snapshot(row)
		if (row.component === null || row.windows === null) return incident
		return {
			...incident,
			attachment: {
				component: row.component,
				windows: JSON.parse(row.windows) as Array<StatusIncidentWindow>,
			},
		}
	}

	listAttachments(): Array<AttachedStatusIncident> {
		return this.storage.sql
			.exec<{
				id: number
				content: string
				component: PublicStatusComponentId
				windows: string
			}>(
				`SELECT m.id, m.content, a.component, a.windows
				FROM manual_incident_attachments a JOIN manual_incidents m ON m.id = a.incident_id
				ORDER BY a.attached_at DESC, m.id DESC`,
			)
			.toArray()
			.map((row) => ({
				incident: this.snapshot(row),
				component: row.component,
				windows: JSON.parse(row.windows) as Array<StatusIncidentWindow>,
			}))
	}

	change(
		action: Exclude<ManualIncidentAction, { action: 'exclude' }>,
		now: number,
	): ManualIncidentResult {
		const sql = this.storage.sql
		if (action.action === 'list')
			return {
				ok: true,
				incidents: [
					...this.list(),
					...this.listAttachments().map(({ incident, ...attachment }) => ({
						...incident,
						attachment,
					})),
				],
			}
		if (action.action === 'attach') {
			const row = sql
				.exec<{ id: number; content: string; resolved_at: number | null }>(
					`SELECT id, content, resolved_at FROM manual_incidents WHERE id = ?`,
					action.id,
				)
				.toArray()[0]
			if (!row) return { ok: false, error: 'not-found' }
			if (
				row.resolved_at === null ||
				action.windows.some((window) => Date.parse(window.resolvedAt) > now)
			) {
				return { ok: false, error: 'conflict' }
			}
			const inserted = sql
				.exec<{ incident_id: number }>(
					`INSERT INTO manual_incident_attachments (incident_id, component, windows, attached_at, actor)
				 VALUES (?, ?, ?, ?, ?) ON CONFLICT(incident_id) DO NOTHING RETURNING incident_id`,
					action.id,
					action.component,
					JSON.stringify(action.windows),
					now,
					action.actor,
				)
				.toArray()
			return inserted.length
				? { ok: true, incidents: [this.snapshot(row)] }
				: { ok: false, error: 'conflict' }
		}
		const stamp = {
			at: new Date(now).toISOString(),
			action: action.action,
			note: action.note ?? null,
		}
		if (action.action === 'create') {
			const { title, impact, bodyMarkdown, components } = action
			const content = {
				title,
				impact,
				bodyMarkdown,
				components,
				startedAt: stamp.at,
				resolvedAt: null,
				updates: [stamp],
			}
			const row = sql
				.exec<{ id: number }>(
					`INSERT INTO manual_incidents (started_at, content) VALUES (?, ?) RETURNING id`,
					now,
					JSON.stringify(content),
				)
				.toArray()[0]!
			return { ok: true, incidents: [{ ...content, id: row.id }] }
		}
		const row = sql
			.exec<{ id: number; content: string }>(
				`SELECT id, content FROM manual_incidents WHERE id = ?`,
				action.id,
			)
			.toArray()[0]
		if (!row) return { ok: false, error: 'not-found' }
		const incident = this.snapshot(row)
		if (action.action === 'resolve' && incident.resolvedAt)
			return { ok: false, error: 'resolved' }
		if (action.action === 'update' && incident.updates.length >= 64)
			return { ok: false, error: 'update-limit' }
		if (action.action === 'resolve') {
			incident.resolvedAt = stamp.at
		} else {
			const { title, impact, bodyMarkdown, components } = action
			if (title !== undefined) incident.title = title
			if (impact !== undefined) incident.impact = impact
			if (bodyMarkdown !== undefined) incident.bodyMarkdown = bodyMarkdown
			if (components !== undefined) incident.components = components
		}
		incident.updates.push(stamp)
		sql.exec(
			`UPDATE manual_incidents SET resolved_at = ?, content = ? WHERE id = ?`,
			incident.resolvedAt === null ? null : Date.parse(incident.resolvedAt),
			JSON.stringify(incident),
			incident.id,
		)
		return { ok: true, incidents: [incident] }
	}

	prune(cutoff: number) {
		this.storage.sql.exec(
			`DELETE FROM manual_incidents WHERE resolved_at < ?
			 AND id NOT IN (SELECT incident_id FROM manual_incident_attachments)`,
			cutoff,
		)
	}
}

export async function handleManualIncidents(input: {
	request: Request
	secret?: string
	change: (action: ManualIncidentAction) => Promise<ManualIncidentResult>
}) {
	const { request } = input
	const headers = { 'Cache-Control': 'no-store' }
	if (request.method !== 'POST')
		return new Response(null, {
			status: 405,
			headers: { ...headers, Allow: 'POST' },
		})
	const secret = input.secret?.trim()
	if (!secret) return new Response(null, { status: 503, headers })
	const authorization = request.headers.get('Authorization') ?? ''
	if (
		!authorization.startsWith('Bearer ') ||
		!(await timingSafeEqualString(authorization.slice(7), secret))
	) {
		return new Response(null, { status: 401, headers })
	}
	const bytes = await readBoundedBody(request, maxBodyBytes)
	if (!bytes) return new Response(null, { status: 413, headers })
	let action: ManualIncidentAction | null
	try {
		action = parseManualIncidentAction(
			JSON.parse(new TextDecoder().decode(bytes)),
		)
	} catch {
		action = null
	}
	if (!action)
		return Response.json(
			{ ok: false, error: 'Invalid incident operation or unsafe public text.' },
			{ status: 400, headers },
		)
	const result = await input.change(action)
	return Response.json(result, {
		status: result.ok
			? 200
			: result.error === 'not-found'
				? 404
				: result.error === 'samples-unavailable'
					? 410
					: 409,
		headers,
	})
}
