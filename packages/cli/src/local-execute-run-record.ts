import {
	assertTokenSafeApiUrl,
	capabilityProxyUrl,
	localRunFetch,
} from './capability-proxy.js'
import { cliApiHeaders } from './client-telemetry.js'
import type { ToolCallResult } from './tool-result.js'

export const localExecuteRunBeginPath = 'v1/local-execute/runs'
export const localExecuteRunHeartbeatPath = 'v1/local-execute/runs/heartbeat'
export const localExecuteRunFinishPath = 'v1/local-execute/runs/finish'

/** A stalled reporting call must not hold up the local command. */
export const localExecuteRunReportTimeoutMs = 10_000

/** Renew the running lease well inside the 3-minute short-lived stale TTL. */
export const localExecuteRunHeartbeatIntervalMs = 60_000

class LocalExecuteRunReportStatusError extends Error {
	readonly status: number
	constructor(path: string, status: number) {
		super(`${path} answered ${status}`)
		this.status = status
	}
}

export type LocalExecuteRunRecordClient = {
	apiUrl: string
	token: string
	org?: string
	fetchFn?: typeof fetch
	conversationId?: string
	/** Called once when reporting fails; the run itself still goes on. */
	onWarning?: (message: string) => void
}

async function post(
	client: LocalExecuteRunRecordClient,
	path: string,
	body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const url = capabilityProxyUrl(client.apiUrl, path)
	if (client.org) url.searchParams.set('org', client.org)
	const controller = new AbortController()
	const timer = setTimeout(
		() => controller.abort(new Error(`${path} timed out`)),
		localExecuteRunReportTimeoutMs,
	)
	try {
		const response = await (client.fetchFn ?? localRunFetch())(url, {
			method: 'POST',
			redirect: 'error',
			headers: {
				accept: 'application/json',
				'content-type': 'application/json',
				authorization: `Bearer ${client.token}`,
				...cliApiHeaders(),
			},
			body: JSON.stringify(body),
			signal: controller.signal,
		})
		const json = (await response.json().catch(() => null)) as Record<
			string,
			unknown
		> | null
		if (controller.signal.aborted) throw controller.signal.reason
		if (!response.ok || !json) {
			throw new LocalExecuteRunReportStatusError(path, response.status)
		}
		return json
	} finally {
		clearTimeout(timer)
	}
}

function resultErrorMessage(result: ToolCallResult): string | undefined {
	const text = result.content.find((part) => typeof part.text === 'string')
	return text?.text?.slice(0, 4000)
}

/**
 * Report local CLI execute as a run that ran on this machine: send the begin
 * of a RunLog record (`ranOn.kind` `local`), run the module without waiting for
 * the answer, and finish the record with the outcome once begin has settled.
 * Reporting is best effort and never changes the result.
 */
export async function withLocalExecuteRunRecord<T extends ToolCallResult>(
	client: LocalExecuteRunRecordClient,
	run: () => Promise<T>,
): Promise<T> {
	assertTokenSafeApiUrl(client.apiUrl)
	let warned = false
	const warn = (error: unknown) => {
		if (warned) return
		warned = true
		try {
			client.onWarning?.(
				`Could not report this local run to Kody Activity (${error instanceof Error ? error.message : String(error)}). The run is unaffected.`,
			)
		} catch {
			// The warning is as optional as the report it is about.
		}
	}
	let heartbeatTimer: ReturnType<typeof setInterval> | null = null
	let heartbeatInFlight = false
	const stopHeartbeat = () => {
		if (!heartbeatTimer) return
		clearInterval(heartbeatTimer)
		heartbeatTimer = null
	}
	const startHeartbeat = (runId: string) => {
		heartbeatTimer = setInterval(() => {
			if (!heartbeatTimer || heartbeatInFlight) return
			heartbeatInFlight = true
			void post(client, localExecuteRunHeartbeatPath, { runId })
				.catch((error) => {
					if (
						error instanceof LocalExecuteRunReportStatusError &&
						(error.status === 400 || error.status === 404)
					) {
						stopHeartbeat()
					}
				})
				.finally(() => {
					heartbeatInFlight = false
				})
		}, localExecuteRunHeartbeatIntervalMs)
		heartbeatTimer.unref?.()
	}
	// Never rejects, so it is safe to leave pending while the module runs.
	const begin = post(
		client,
		localExecuteRunBeginPath,
		client.conversationId !== undefined
			? { conversationId: client.conversationId }
			: {},
	).then(
		(begun) => {
			if (typeof begun.runId !== 'string' || !begun.runId) return null
			startHeartbeat(begun.runId)
			return begun.runId
		},
		(error: unknown) => {
			warn(error)
			return null
		},
	)
	const finish = async (body: Record<string, unknown>) => {
		const runId = await begin
		stopHeartbeat()
		if (!runId) return
		try {
			await post(client, localExecuteRunFinishPath, { runId, ...body })
		} catch (error) {
			warn(error)
		}
	}
	let result: T
	try {
		result = await run()
	} catch (error) {
		await finish({
			status: 'error',
			errorName: error instanceof Error ? error.name.slice(0, 200) : 'Error',
			errorMessage: (error instanceof Error
				? error.message
				: String(error)
			).slice(0, 4000),
		})
		throw error
	}
	const errorMessage = result.isError ? resultErrorMessage(result) : undefined
	await finish(
		result.isError
			? {
					status: 'error',
					...(errorMessage ? { errorMessage } : {}),
				}
			: { status: 'success' },
	)
	return result
}
