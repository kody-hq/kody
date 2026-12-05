import { isRecord } from '@kody-internal/shared/is-record.ts'
import {
	isPublicIncidentCopy,
	manualIncidentBodyLimit,
	manualIncidentImpacts,
	manualIncidentNoteLimit,
	manualIncidentTitleLimit,
	publicStatusComponentIds,
	type ManualIncident,
	type ManualIncidentContent,
	type ManualIncidentImpact,
	type PublicStatusComponentId,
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
export type ManualIncidentAction =
	| { action: 'list' }
	| ({ action: 'create' } & ManualIncidentContent & MutationNote)
	| ({ action: 'update'; id: number } & Partial<ManualIncidentContent> &
			MutationNote)
	| ({ action: 'resolve'; id: number } & MutationNote)
type ManualIncidentResult =
	| { ok: true; incidents: Array<ManualIncident> }
	| { ok: false; error: 'not-found' | 'resolved' | 'update-limit' }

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
	if (action !== 'create' && action !== 'update' && action !== 'resolve')
		return null
	if (value.confirmPublic !== true) return null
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
					`SELECT id, content FROM manual_incidents WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC, id DESC LIMIT 20`,
				)
				.toArray(),
		].map((row) => this.snapshot(row))
	}

	get(id: number): ManualIncident | null {
		const row = this.storage.sql
			.exec<{ id: number; content: string }>(
				`SELECT id, content FROM manual_incidents WHERE id = ?`,
				id,
			)
			.toArray()[0]
		return row ? this.snapshot(row) : null
	}

	change(action: ManualIncidentAction, now: number): ManualIncidentResult {
		const sql = this.storage.sql
		if (action.action === 'list') return { ok: true, incidents: this.list() }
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
		const incident = this.get(action.id)
		if (!incident) return { ok: false, error: 'not-found' }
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
			`DELETE FROM manual_incidents WHERE resolved_at < ?`,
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
		status: result.ok ? 200 : result.error === 'not-found' ? 404 : 409,
		headers,
	})
}
