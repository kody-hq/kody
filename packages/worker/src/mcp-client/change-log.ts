/**
 * Durable record of what a remote MCP server said changed: its tool,
 * prompt and resource lists, and resources somebody watches. A listen
 * stream has no replay, and a notice carries no content, so a notice the
 * hub missed while asleep is rebuilt by comparing a stored fingerprint
 * with the current state. Only hashes are stored, never contents.
 */
export type McpChangeListKind = 'tools' | 'prompts' | 'resources'
export type McpChangeKind = McpChangeListKind | 'resource'
export type McpChangeSource = 'notice' | 'compare'

export type McpChangeRow = {
	seq: number
	kind: McpChangeKind
	uri?: string
	observedAt: string
	source: McpChangeSource
}

/** `scope` is the package id, or '' for an execute caller. */
export type McpResourceWatch = {
	uri: string
	scope: string
	origin: 'execute' | 'package'
	expiresAt: number | null
	error?: string
}

export type McpChangeState = {
	registration: string
	nextSeq: number
	/** Lowest sequence a reader can still be sure it has not missed. */
	floorSeq: number
	rows: Array<McpChangeRow>
	lists: Partial<Record<McpChangeListKind, string>>
	listChangedAt: Partial<Record<McpChangeListKind, string>>
	resources: Record<string, string>
	watches: Array<McpResourceWatch>
	/** Highest sequence already handed to subscribed packages. */
	deliveredSeq?: number
}

export type McpChangeStorage = Pick<
	DurableObjectStorage,
	'get' | 'put' | 'delete'
>

export const mcpChangeLogMaxRows = 500
export const mcpChangeLogMaxAgeMs = 7 * 24 * 60 * 60 * 1000
export const mcpResourceWatchMaxPerServer = 50
export const mcpResourceWatchMaxTtlMs = 24 * 60 * 60 * 1000

const changeStateKeyPrefix = 'mcp-changes:'

export function mcpChangeStateKey(serverId: string) {
	return changeStateKeyPrefix + serverId
}

function emptyState(registration: string): McpChangeState {
	return {
		registration,
		nextSeq: 1,
		floorSeq: 1,
		rows: [],
		lists: {},
		listChangedAt: {},
		resources: {},
		watches: [],
	}
}

/** A re-added server starts a new log: old cursors and watches are gone. */
export async function readMcpChangeState(
	storage: McpChangeStorage,
	serverId: string,
	registration: string,
): Promise<McpChangeState> {
	const stored = await storage.get<McpChangeState>(mcpChangeStateKey(serverId))
	if (!stored || stored.registration !== registration) {
		return emptyState(registration)
	}
	return stored
}

export async function writeMcpChangeState(
	storage: McpChangeStorage,
	serverId: string,
	state: McpChangeState,
) {
	await storage.put(mcpChangeStateKey(serverId), state)
}

export async function deleteMcpChangeState(
	storage: McpChangeStorage,
	serverId: string,
) {
	await storage.delete(mcpChangeStateKey(serverId))
}

export async function fingerprintMcpValue(value: unknown): Promise<string> {
	const bytes = new TextEncoder().encode(stableJson(value))
	const digest = await crypto.subtle.digest('SHA-256', bytes)
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('')
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>
		return `{${Object.keys(record)
			.sort()
			.filter((key) => record[key] !== undefined)
			.map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
			.join(',')}}`
	}
	return JSON.stringify(value) ?? 'null'
}

function trim(state: McpChangeState, now: number) {
	const oldest = now - mcpChangeLogMaxAgeMs
	let rows = state.rows.filter((row) => Date.parse(row.observedAt) >= oldest)
	if (rows.length > mcpChangeLogMaxRows) {
		rows = rows.slice(rows.length - mcpChangeLogMaxRows)
	}
	if (rows.length !== state.rows.length) {
		state.floorSeq = rows[0]?.seq ?? state.nextSeq
		state.rows = rows
	}
}

export function appendMcpChange(
	state: McpChangeState,
	change: { kind: McpChangeKind; uri?: string; source: McpChangeSource },
	now = Date.now(),
): McpChangeRow {
	const row: McpChangeRow = {
		seq: state.nextSeq,
		kind: change.kind,
		...(change.uri ? { uri: change.uri } : {}),
		observedAt: new Date(now).toISOString(),
		source: change.source,
	}
	state.nextSeq += 1
	state.rows.push(row)
	if (change.kind !== 'resource') {
		state.listChangedAt[change.kind] = row.observedAt
	}
	trim(state, now)
	return row
}

/**
 * Records a list's current fingerprint. The first sighting sets the
 * baseline and reports nothing. A notice that changed nothing reports
 * nothing either, so a compare after it cannot report the change twice.
 */
export function observeMcpListFingerprint(
	state: McpChangeState,
	kind: McpChangeListKind,
	fingerprint: string,
	source: McpChangeSource,
	now = Date.now(),
): McpChangeRow | null {
	const previous = state.lists[kind]
	state.lists[kind] = fingerprint
	if (previous === undefined || previous === fingerprint) return null
	return appendMcpChange(state, { kind, source }, now)
}

/** As above for one watched resource. `null` clears a baseline. */
export function observeMcpResourceFingerprint(
	state: McpChangeState,
	uri: string,
	fingerprint: string,
	source: McpChangeSource,
	now = Date.now(),
): McpChangeRow | null {
	const previous = state.resources[uri]
	state.resources[uri] = fingerprint
	if (previous === undefined || previous === fingerprint) return null
	return appendMcpChange(state, { kind: 'resource', uri, source }, now)
}

/** Drops expired watches and the fingerprints nobody watches any more. */
export function pruneMcpResourceWatches(
	state: McpChangeState,
	now = Date.now(),
) {
	const before = state.watches.length
	state.watches = state.watches.filter(
		(watch) => watch.expiresAt === null || watch.expiresAt > now,
	)
	const watched = new Set(state.watches.map((watch) => watch.uri))
	for (const uri of Object.keys(state.resources)) {
		if (!watched.has(uri)) delete state.resources[uri]
	}
	return before !== state.watches.length
}

export class McpResourceWatchLimitError extends Error {
	constructor() {
		super(
			`This connection already watches ${mcpResourceWatchMaxPerServer} resources. Remove a watch before adding another.`,
		)
		this.name = 'McpResourceWatchLimitError'
	}
}

export function addMcpResourceWatch(
	state: McpChangeState,
	input: {
		uri: string
		scope: string
		origin: McpResourceWatch['origin']
		ttlMs?: number | null
	},
	now = Date.now(),
): McpResourceWatch {
	pruneMcpResourceWatches(state, now)
	const expiresAt =
		input.origin === 'package'
			? null
			: now +
				Math.min(
					Math.max(input.ttlMs ?? mcpResourceWatchMaxTtlMs, 1000),
					mcpResourceWatchMaxTtlMs,
				)
	const existing = state.watches.find(
		(watch) =>
			watch.uri === input.uri &&
			watch.scope === input.scope &&
			watch.origin === input.origin,
	)
	if (existing) {
		existing.expiresAt = expiresAt
		delete existing.error
		return existing
	}
	const uris = new Set(state.watches.map((watch) => watch.uri))
	if (!uris.has(input.uri) && uris.size >= mcpResourceWatchMaxPerServer) {
		throw new McpResourceWatchLimitError()
	}
	const watch: McpResourceWatch = {
		uri: input.uri,
		scope: input.scope,
		origin: input.origin,
		expiresAt,
	}
	state.watches.push(watch)
	return watch
}

export function removeMcpResourceWatch(
	state: McpChangeState,
	input: { uri: string; scope: string; origin: McpResourceWatch['origin'] },
) {
	const before = state.watches.length
	state.watches = state.watches.filter(
		(watch) =>
			!(
				watch.uri === input.uri &&
				watch.scope === input.scope &&
				watch.origin === input.origin
			),
	)
	pruneMcpResourceWatches(state)
	return before !== state.watches.length
}

export function watchedMcpResourceUris(
	state: McpChangeState,
	now = Date.now(),
) {
	return [
		...new Set(
			state.watches
				.filter((watch) => watch.expiresAt === null || watch.expiresAt > now)
				.map((watch) => watch.uri),
		),
	]
}

export type McpChangePollResult = {
	changes: Array<{
		kind: McpChangeKind
		uri?: string
		observed_at: string
	}>
	cursor: string
	gap: boolean
}

/**
 * Changes after `cursor` that this caller may see: every list change, and
 * updates to resources the caller's own scope watches. No cursor starts
 * from now. A cursor older than the kept log reports `gap`.
 */
export function pollMcpChanges(
	state: McpChangeState,
	input: {
		cursor?: string | null
		scope: string
		listKinds?: ReadonlyArray<McpChangeListKind>
	},
	now = Date.now(),
): McpChangePollResult {
	const head = String(state.nextSeq - 1)
	if (input.cursor === undefined || input.cursor === null) {
		return { changes: [], cursor: `${state.registration}:${head}`, gap: false }
	}
	const [registration, rawSeq] = input.cursor.split(':')
	const after = Number(rawSeq)
	if (registration !== state.registration || !Number.isInteger(after)) {
		return { changes: [], cursor: `${state.registration}:${head}`, gap: true }
	}
	const mine = new Set(
		state.watches
			.filter(
				(watch) =>
					watch.scope === input.scope &&
					(watch.expiresAt === null || watch.expiresAt > now),
			)
			.map((watch) => watch.uri),
	)
	const kinds = input.listKinds ?? ['tools', 'prompts', 'resources']
	const changes = state.rows
		.filter((row) => row.seq > after)
		.filter((row) =>
			row.kind === 'resource'
				? row.uri !== undefined && mine.has(row.uri)
				: kinds.includes(row.kind),
		)
		.map((row) => ({
			kind: row.kind,
			...(row.uri ? { uri: row.uri } : {}),
			observed_at: row.observedAt,
		}))
	return {
		changes,
		cursor: `${state.registration}:${head}`,
		gap: after + 1 < state.floorSeq,
	}
}

export function mcpChangeCursor(state: McpChangeState) {
	return `${state.registration}:${state.nextSeq - 1}`
}
