import { z } from 'zod'
import { treePhases, workloadChannelName } from './workload-trace.ts'

const id = z.string().uuid()
const org = z
	.string()
	.regex(/^[a-f0-9]{64}$/)
	.nullable()
const count = z.number().int().nonnegative()
const start = z.object({
	attemptId: id,
	isolateId: id,
	workload: z.enum([
		'mcp_listen',
		'mcp_session_get',
		'mcp_tool',
		'mcp_other',
		'repo_browse',
		'repo_raw',
		'repo_readme',
	]),
	colo: z
		.string()
		.regex(/^[A-Z]{3}$/)
		.nullable(),
	workspaceId: org,
	resourceOwnerId: org,
	lane: z.enum(['legacy', 'modern']).nullable(),
})
const update = z.object({
	attemptId: id,
	treePhase: z.enum(treePhases),
	rawSource: z.enum(['artifact_file', 'tree_value', 'native_blob']).optional(),
	fetches: count,
	// Older origin versions can still be serving streams during rollout.
	treeReads: count.optional(),
	blobs: count.optional(),
	blobBytes: count.optional(),
	listedPaths: count.optional(),
	decodedBytes: count,
	decodedFiles: count,
	upstreamError: z.boolean(),
	result: z
		.enum(['file', 'directory', 'empty', 'too_large', 'missing', 'error'])
		.optional(),
	returnedBytes: count.optional(),
})
const outcome = z.enum([
	'ok',
	'canceled',
	'exception',
	'exceededCpu',
	'exceededMemory',
	'responseStreamDisconnected',
	'scriptNotFound',
	'loadShed',
	'unknown',
])
type OriginTrace = Pick<
	TraceItem,
	| 'diagnosticsChannelEvents'
	| 'outcome'
	| 'eventTimestamp'
	| 'event'
	| 'cpuTime'
	| 'wallTime'
	| 'scriptVersion'
	| 'truncated'
>
type Attempt = {
	identity: z.infer<typeof start>
	read?: z.infer<typeof update>
}

function duration(ms: number) {
	return Number.isFinite(ms) && ms >= 0 ? ms : null
}

function logTrace(event: OriginTrace) {
	let attempts: Map<string, Attempt> | undefined
	let omittedAttempts = 0
	for (const marker of event.diagnosticsChannelEvents ?? []) {
		if (marker.channel !== workloadChannelName) continue
		const message: unknown = marker.message
		if (!message || typeof message !== 'object') continue
		if ('isolateId' in message) {
			const parsed = start.safeParse(message)
			if (!parsed.success) continue
			attempts ??= new Map()
			if (attempts.has(parsed.data.attemptId)) continue
			if (attempts.size < 8)
				attempts.set(parsed.data.attemptId, { identity: parsed.data })
			else omittedAttempts++
		} else if (attempts) {
			const parsed = update.safeParse(message)
			if (!parsed.success) continue
			const attempt = attempts.get(parsed.data.attemptId)
			if (attempt) attempt.read = parsed.data
		}
	}
	if (!attempts) return
	const status =
		event.event && 'response' in event.event
			? event.event.response?.status
			: undefined
	const invocationId = attempts.keys().next().value
	for (const { identity, read } of attempts.values()) {
		// CPU belongs to the invocation. Several reads can share a page load.
		const first = invocationId === identity.attemptId
		console.info({
			event: 'kody_workload_end',
			...identity,
			...read,
			invocationId,
			startedAt: event.eventTimestamp,
			version: id.safeParse(event.scriptVersion?.id).data ?? null,
			outcome: outcome.safeParse(event.outcome).data ?? 'unknown',
			truncated: event.truncated,
			omittedAttempts,
			httpStatus:
				typeof status === 'number' && status >= 100 && status <= 599
					? status
					: null,
			cpuMs: first ? duration(event.cpuTime) : null,
			wallMs: first ? duration(event.wallTime) : null,
		})
	}
}

export function logWorkloadTails(events: ReadonlyArray<OriginTrace>) {
	for (const event of events) {
		try {
			logTrace(event)
		} catch {
			// Diagnostics must never interrupt another event or CPU accounting.
		}
	}
}
