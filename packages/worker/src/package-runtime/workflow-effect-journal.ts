import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { sha256Base64Url } from '@kody-internal/shared/sha256.ts'

/**
 * Effect journal for workflow steps (docs/use/workflows.md, "External writes
 * and step retries"). Each non-idempotent outbound write a workflow step makes
 * through Kody (cloud sandbox fetch, credentialed fetch, credential clients,
 * and the same calls from an execution-context runner) is recorded under
 * workflow id + step + call ordinal. A retry of the step gets the recorded
 * response back instead of sending the write again.
 */
export type WorkflowEffectScope = {
	userId: OwnerId
	workflowId: string
	step: string
	/** One-indexed Cloudflare Workflows step attempt. */
	attempt: number
}

export const workflowEffectRetentionDays = 7
export const workflowEffectBodyMaxBytes = 512 * 1024
/** Request marker: `write` journals a GET, `none` exempts a read-only POST. */
export const workflowEffectMarkerHeader = 'kody-effect'
/** Set on a replayed response: `recorded` or `body-omitted`. */
export const workflowEffectReplayedHeader = 'kody-effect-replayed'

const idempotentMethods = new Set(['GET', 'HEAD', 'OPTIONS'])
const millisecondsPerDay = 24 * 60 * 60 * 1000

export function isWorkflowEffectRequest(request: Request) {
	const marker = request.headers.get(workflowEffectMarkerHeader)?.trim()
	if (marker === 'none') return false
	if (marker === 'write') return true
	return !idempotentMethods.has(request.method.toUpperCase())
}

export function withoutWorkflowEffectMarker(request: Request) {
	if (!request.headers.has(workflowEffectMarkerHeader)) return request
	const headers = new Headers(request.headers)
	headers.delete(workflowEffectMarkerHeader)
	return new Request(request, { headers })
}

export class WorkflowEffectReplayError extends Error {
	override name = 'WorkflowEffectReplayError'
}

type JournalRow = {
	attempt: number
	fingerprint: string
	state: 'pending' | 'completed'
	response_status: number | null
	response_status_text: string | null
	response_headers_json: string | null
	response_body: ArrayBuffer | Uint8Array | Array<number> | null
	response_body_state: 'stored' | 'omitted' | null
}

function expiresAt(now: Date) {
	return new Date(
		now.getTime() + workflowEffectRetentionDays * millisecondsPerDay,
	).toISOString()
}

/** Scheduled retention: deletes one batch of expired rows from one table. */
export async function pruneExpiredWorkflowEffects(input: {
	db: D1Database
	table: 'workflow_effect_journal' | 'workflow_effect_attempts'
	now: Date
	batchSize: number
}) {
	const result = await input.db
		.prepare(
			`DELETE FROM ${input.table} WHERE rowid IN (
				SELECT rowid FROM ${input.table} WHERE expires_at <= ? LIMIT ?
			)`,
		)
		.bind(input.now.toISOString(), input.batchSize)
		.run()
	return Number(result.meta?.changes ?? 0)
}

/** Binds an execution-context run to the workflow step attempt that routed it. */
export async function bindWorkflowEffectRun(input: {
	db: D1Database
	scope: WorkflowEffectScope
	runId: string
	now?: Date
}) {
	const now = input.now ?? new Date()
	await input.db
		.prepare(
			`INSERT INTO workflow_effect_attempts
				(user_id, workflow_id, step, attempt, next_ordinal, run_id, created_at, expires_at)
			VALUES (?, ?, ?, ?, 0, ?, ?, ?)
			ON CONFLICT (user_id, workflow_id, step, attempt)
			DO UPDATE SET run_id = excluded.run_id`,
		)
		.bind(
			input.scope.userId,
			input.scope.workflowId,
			input.scope.step,
			input.scope.attempt,
			input.runId,
			now.toISOString(),
			expiresAt(now),
		)
		.run()
}

export async function readWorkflowEffectScopeForRun(input: {
	db: D1Database
	userId: OwnerId
	runId: string
}): Promise<WorkflowEffectScope | null> {
	const row = await input.db
		.prepare(
			`SELECT workflow_id, step, attempt FROM workflow_effect_attempts
			WHERE run_id = ? AND user_id = ?`,
		)
		.bind(input.runId, input.userId)
		.first<{ workflow_id: string; step: string; attempt: number }>()
	return row
		? {
				userId: input.userId,
				workflowId: row.workflow_id,
				step: row.step,
				attempt: Number(row.attempt),
			}
		: null
}

/**
 * Writes that count as "the step already changed something outside Kody":
 * completed writes the service accepted (status below 400) and writes whose
 * outcome is unknown (still pending).
 */
export async function countWorkflowStepEffects(input: {
	db: D1Database
	userId: OwnerId
	workflowId: string
	step: string
}): Promise<number> {
	const row = await input.db
		.prepare(
			`SELECT COUNT(*) AS count FROM workflow_effect_journal
			WHERE user_id = ? AND workflow_id = ? AND step = ?
				AND (state = 'pending' OR response_status < 400)`,
		)
		.bind(input.userId, input.workflowId, input.step)
		.first<{ count: number }>()
	return Number(row?.count ?? 0)
}

async function allocateOrdinal(
	db: D1Database,
	scope: WorkflowEffectScope,
	now: Date,
) {
	const row = await db
		.prepare(
			`INSERT INTO workflow_effect_attempts
				(user_id, workflow_id, step, attempt, next_ordinal, run_id, created_at, expires_at)
			VALUES (?, ?, ?, ?, 1, NULL, ?, ?)
			ON CONFLICT (user_id, workflow_id, step, attempt)
			DO UPDATE SET next_ordinal = next_ordinal + 1
			RETURNING next_ordinal - 1 AS ordinal`,
		)
		.bind(
			scope.userId,
			scope.workflowId,
			scope.step,
			scope.attempt,
			now.toISOString(),
			expiresAt(now),
		)
		.first<{ ordinal: number }>()
	if (row == null) throw new Error('Workflow effect ordinal was not allocated.')
	return Number(row.ordinal)
}

async function readEntry(
	db: D1Database,
	scope: WorkflowEffectScope,
	ordinal: number,
) {
	return await db
		.prepare(
			`SELECT attempt, fingerprint, state, response_status, response_status_text,
				response_headers_json, response_body, response_body_state
			FROM workflow_effect_journal
			WHERE user_id = ? AND workflow_id = ? AND step = ? AND ordinal = ?`,
		)
		.bind(scope.userId, scope.workflowId, scope.step, ordinal)
		.first<JournalRow>()
}

function bodyBytes(
	value: JournalRow['response_body'],
): Uint8Array<ArrayBuffer> {
	if (value == null) return new Uint8Array()
	return Array.isArray(value) ? Uint8Array.from(value) : new Uint8Array(value)
}

function nullBodyStatus(status: number) {
	return status === 101 || status === 204 || status === 205 || status === 304
}

function replayResponse(row: JournalRow) {
	const status = Number(row.response_status ?? 200)
	const headers = new Headers(
		JSON.parse(row.response_headers_json ?? '[]') as Array<[string, string]>,
	)
	const omitted = row.response_body_state === 'omitted'
	headers.set(
		workflowEffectReplayedHeader,
		omitted ? 'body-omitted' : 'recorded',
	)
	if (omitted) headers.delete('content-length')
	return new Response(
		nullBodyStatus(status) || omitted ? null : bodyBytes(row.response_body),
		{ status, statusText: row.response_status_text ?? '', headers },
	)
}

/**
 * Reads up to {@link workflowEffectBodyMaxBytes} so the journal can replay the
 * body. Event streams and larger bodies pass through untouched and are
 * journaled without a body.
 */
async function captureBody(response: Response): Promise<{
	response: Response
	body: Uint8Array | null
}> {
	if (response.body == null) return { response, body: new Uint8Array() }
	const contentType = response.headers.get('content-type') ?? ''
	const declaredLength = Number(response.headers.get('content-length') ?? NaN)
	if (
		contentType.toLowerCase().includes('text/event-stream') ||
		declaredLength > workflowEffectBodyMaxBytes
	) {
		return { response, body: null }
	}
	const reader = response.body.getReader()
	const chunks: Array<Uint8Array> = []
	let total = 0
	while (total <= workflowEffectBodyMaxBytes) {
		const next = await reader.read()
		if (next.done) {
			const body = new Uint8Array(total)
			let offset = 0
			for (const chunk of chunks) {
				body.set(chunk, offset)
				offset += chunk.byteLength
			}
			return { response: new Response(body, response), body }
		}
		chunks.push(next.value)
		total += next.value.byteLength
	}
	const rest = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk)
		},
		async pull(controller) {
			const next = await reader.read()
			if (next.done) controller.close()
			else controller.enqueue(next.value)
		},
		cancel(reason) {
			return reader.cancel(reason)
		},
	})
	return { response: new Response(rest, response), body: null }
}

function recordedHeaders(headers: Headers) {
	return JSON.stringify(
		[...headers.entries()].filter(([name]) => name !== 'set-cookie'),
	)
}

/** Statuses that say the service did not take the write, so a retry may send it again. */
const unreplayableResponses = new WeakSet<Response>()

/** Keep a response out of the journal when a later attempt cannot reuse it. */
export function markWorkflowEffectUnreplayable(response: Response) {
	unreplayableResponses.add(response)
	return response
}

function retryableStatus(status: number) {
	return status === 429 || status >= 500
}

export async function journaledWorkflowEffectFetch(input: {
	db: D1Database
	scope: WorkflowEffectScope
	request: Request
	perform: (request: Request) => Promise<Response>
	now?: () => Date
}): Promise<Response> {
	const now = input.now ?? (() => new Date())
	const request = withoutWorkflowEffectMarker(input.request)
	const url = new URL(request.url)
	const method = request.method.toUpperCase()
	const fingerprint = await sha256Base64Url(`${method} ${url.href}`)
	const startedAt = now()
	const ordinal = await allocateOrdinal(input.db, input.scope, startedAt)
	const callLabel = `${method} ${url.host} (write ${ordinal + 1} of this step)`
	const existing = await readEntry(input.db, input.scope, ordinal)
	if (existing) {
		if (existing.fingerprint !== fingerprint) {
			throw new WorkflowEffectReplayError(
				`This workflow step retry sent a different write than the earlier attempt at ${callLabel}. Kody did not send it, so the step does not repeat an external write.`,
			)
		}
		if (existing.state !== 'completed') {
			throw new WorkflowEffectReplayError(
				`An earlier attempt of this workflow step sent ${callLabel} and stopped before the response was recorded. Kody did not send it again because the first one may have gone through.`,
			)
		}
		return replayResponse(existing)
	}
	const claimed = await input.db
		.prepare(
			`INSERT INTO workflow_effect_journal
				(user_id, workflow_id, step, ordinal, attempt, method, target_host,
				 fingerprint, state, created_at, expires_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
			ON CONFLICT (user_id, workflow_id, step, ordinal) DO NOTHING
			RETURNING ordinal`,
		)
		.bind(
			input.scope.userId,
			input.scope.workflowId,
			input.scope.step,
			ordinal,
			input.scope.attempt,
			method,
			url.host,
			fingerprint,
			startedAt.toISOString(),
			expiresAt(startedAt),
		)
		.first<{ ordinal: number }>()
	if (claimed == null) {
		throw new WorkflowEffectReplayError(
			`Another attempt of this workflow step is recording ${callLabel}. Kody did not send it twice.`,
		)
	}
	const forget = () =>
		input.db
			.prepare(
				`DELETE FROM workflow_effect_journal
				WHERE user_id = ? AND workflow_id = ? AND step = ? AND ordinal = ?
					AND attempt = ? AND state = 'pending'`,
			)
			.bind(
				input.scope.userId,
				input.scope.workflowId,
				input.scope.step,
				ordinal,
				input.scope.attempt,
			)
			.run()
	let response: Response
	try {
		response = await input.perform(request)
	} catch (error) {
		await forget()
		throw error
	}
	if (retryableStatus(response.status) || unreplayableResponses.has(response)) {
		await forget()
		return response
	}
	const captured = await captureBody(response)
	await input.db
		.prepare(
			`UPDATE workflow_effect_journal
			SET state = 'completed', response_status = ?, response_status_text = ?,
				response_headers_json = ?, response_body = ?, response_body_state = ?,
				completed_at = ?
			WHERE user_id = ? AND workflow_id = ? AND step = ? AND ordinal = ?`,
		)
		.bind(
			response.status,
			response.statusText,
			recordedHeaders(response.headers),
			captured.body,
			captured.body == null ? 'omitted' : 'stored',
			now().toISOString(),
			input.scope.userId,
			input.scope.workflowId,
			input.scope.step,
			ordinal,
		)
		.run()
	return captured.response
}
