import { CloudflareRestClient } from '#mcp/cloudflare/cloudflare-rest-client.ts'

export const previewWorkerScriptNamePattern = /^kody-pr-\d+$/

export const previewWorkerLogsWindowMinutesDefault = 15
export const previewWorkerLogsWindowMinutesMin = 1
export const previewWorkerLogsWindowMinutesMax = 180

export const previewWorkerLogsLimitDefault = 100
export const previewWorkerLogsLimitMin = 1
export const previewWorkerLogsLimitMax = 200

export const previewWorkerLogsMessageContainsMaxLength = 200
const maxEventMessageLength = 2_000

export const previewWorkerLogsNotConfiguredError =
	'not configured: needs CLOUDFLARE_OBSERVABILITY_READ_TOKEN (Account > Workers Observability: Read)'

export const previewWorkerLogLevels = [
	'debug',
	'info',
	'log',
	'warn',
	'error',
] as const

export type PreviewWorkerLogLevel = (typeof previewWorkerLogLevels)[number]

export type PreviewWorkerLogEvent = {
	timestamp: string | null
	level: string | null
	message: string
	requestId: string | null
	outcome: string | null
	statusCode: number | null
}

export type PreviewWorkerLogsQueryResult = {
	ok: boolean
	configured: boolean
	error: string | null
	scriptName: string
	window: {
		from: string
		to: string
	}
	totalReturned: number
	truncated: boolean
	events: Array<PreviewWorkerLogEvent>
}

export function assertPreviewWorkerScriptName(scriptName: string): string {
	const trimmed = scriptName.trim()
	if (!previewWorkerScriptNamePattern.test(trimmed)) {
		throw new Error(
			`Invalid preview Worker scriptName "${scriptName}". Only PR preview Workers matching ^kody-pr-\\d+$ are allowed.`,
		)
	}
	return trimmed
}

function clampBoundedInt(
	value: number | undefined,
	fallback: number,
	min: number,
	max: number,
): number {
	const resolved = value ?? fallback
	if (!Number.isInteger(resolved) || resolved < min || resolved > max) {
		throw new Error(`Expected an integer between ${min} and ${max}.`)
	}
	return resolved
}

function asRecord(value: unknown): Record<string, unknown> | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	return value as Record<string, unknown>
}

function asString(value: unknown): string | null {
	return typeof value === 'string' && value.length > 0 ? value : null
}

function asNumber(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function formatEventTimestamp(value: unknown): string | null {
	if (typeof value === 'string' && value.length > 0) return value
	if (typeof value === 'number' && Number.isFinite(value)) {
		const date = new Date(value)
		return Number.isNaN(date.getTime()) ? null : date.toISOString()
	}
	return null
}

function truncateMessage(message: string): string {
	if (message.length <= maxEventMessageLength) return message
	return `${message.slice(0, maxEventMessageLength)}...`
}

function normalizeObservabilityEvent(raw: unknown): PreviewWorkerLogEvent {
	const record = asRecord(raw)
	const metadata = asRecord(record?.$metadata)
	const workers = asRecord(record?.$workers)
	const workersEvent = asRecord(workers?.event)
	const workersResponse = asRecord(workersEvent?.response)

	const rawMessage =
		asString(metadata?.message) ??
		asString(record?.message) ??
		(record ? JSON.stringify(record) : String(raw))

	return {
		timestamp:
			formatEventTimestamp(record?.timestamp) ??
			formatEventTimestamp(metadata?.timestamp),
		level: asString(metadata?.level) ?? asString(record?.level),
		message: truncateMessage(rawMessage),
		requestId:
			asString(metadata?.requestId) ??
			asString(workers?.requestId) ??
			asString(record?.requestId),
		outcome: asString(workers?.outcome) ?? asString(metadata?.outcome),
		statusCode:
			asNumber(workersResponse?.status) ??
			asNumber(metadata?.statusCode) ??
			asNumber(record?.statusCode),
	}
}

function extractRawEvents(body: unknown): Array<unknown> {
	const root = asRecord(body)
	const result = asRecord(root?.result)
	const eventsContainer = asRecord(result?.events)
	if (Array.isArray(eventsContainer?.events)) return eventsContainer.events
	return []
}

function extractCloudflareErrorMessage(body: unknown, status: number): string {
	const root = asRecord(body)
	const errors = Array.isArray(root?.errors) ? root.errors : []
	const firstError = asRecord(errors[0])
	const message = asString(firstError?.message)
	return message
		? `Cloudflare Observability query failed (HTTP ${status}): ${message}`
		: `Cloudflare Observability query failed (HTTP ${status}).`
}

/**
 * Fetch recent Cloudflare Observability events for one PR preview Worker.
 *
 * See `docs/contributing/preview-manual-testing.md` for filters and setup.
 */
export async function queryPreviewWorkerLogs(input: {
	env: Partial<
		Pick<
			Env,
			| 'CLOUDFLARE_ACCOUNT_ID'
			| 'CLOUDFLARE_OBSERVABILITY_READ_TOKEN'
			| 'CLOUDFLARE_API_BASE_URL'
		>
	>
	scriptName: string
	windowMinutes?: number
	limit?: number
	messageContains?: string
	level?: PreviewWorkerLogLevel
	now?: Date
	fetcher?: Fetcher
}): Promise<PreviewWorkerLogsQueryResult> {
	const scriptName = assertPreviewWorkerScriptName(input.scriptName)
	const windowMinutes = clampBoundedInt(
		input.windowMinutes,
		previewWorkerLogsWindowMinutesDefault,
		previewWorkerLogsWindowMinutesMin,
		previewWorkerLogsWindowMinutesMax,
	)
	const limit = clampBoundedInt(
		input.limit,
		previewWorkerLogsLimitDefault,
		previewWorkerLogsLimitMin,
		previewWorkerLogsLimitMax,
	)
	const messageContains = input.messageContains?.trim()
	if (
		messageContains &&
		messageContains.length > previewWorkerLogsMessageContainsMaxLength
	) {
		throw new Error(
			`messageContains exceeds maximum length of ${previewWorkerLogsMessageContainsMaxLength} characters.`,
		)
	}

	const now = input.now ?? new Date()
	const toMs = now.getTime()
	const fromMs = toMs - windowMinutes * 60_000
	const window = {
		from: new Date(fromMs).toISOString(),
		to: new Date(toMs).toISOString(),
	}

	const token = input.env.CLOUDFLARE_OBSERVABILITY_READ_TOKEN?.trim()
	if (!token) {
		return {
			ok: false,
			configured: false,
			error: previewWorkerLogsNotConfiguredError,
			scriptName,
			window,
			totalReturned: 0,
			truncated: false,
			events: [],
		}
	}

	const accountId = input.env.CLOUDFLARE_ACCOUNT_ID?.trim()
	if (!accountId) {
		return {
			ok: false,
			configured: false,
			error:
				'not configured: needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_OBSERVABILITY_READ_TOKEN (Account > Workers Observability: Read)',
			scriptName,
			window,
			totalReturned: 0,
			truncated: false,
			events: [],
		}
	}

	const client = new CloudflareRestClient({
		apiToken: token,
		baseUrl: input.env.CLOUDFLARE_API_BASE_URL,
		fetcher: input.fetcher,
	})

	const filters: Array<{
		key: string
		operation: 'eq' | 'includes'
		type: 'string'
		value: string
	}> = [
		{
			key: '$metadata.service',
			operation: 'eq',
			type: 'string',
			value: scriptName,
		},
	]
	if (input.level) {
		filters.push({
			key: '$metadata.level',
			operation: 'eq',
			type: 'string',
			value: input.level,
		})
	}
	if (messageContains) {
		filters.push({
			key: '$metadata.message',
			operation: 'includes',
			type: 'string',
			value: messageContains,
		})
	}

	const response = await client.rawRequest({
		method: 'POST',
		path: `/client/v4/accounts/${encodeURIComponent(accountId)}/workers/observability/telemetry/query`,
		body: {
			queryId: `admin-preview-logs-${scriptName}-${toMs}`,
			timeframe: { from: fromMs, to: toMs },
			view: 'events',
			dry: true,
			limit: limit + 1,
			parameters: {
				datasets: ['cloudflare-workers'],
				filters,
				orderBy: { value: 'timestamp', order: 'desc' },
			},
		},
	})

	if (response.status < 200 || response.status >= 300) {
		return {
			ok: false,
			configured: true,
			error: extractCloudflareErrorMessage(response.body, response.status),
			scriptName,
			window,
			totalReturned: 0,
			truncated: false,
			events: [],
		}
	}

	const rawEvents = extractRawEvents(response.body)
	const truncated = rawEvents.length > limit
	const events = rawEvents.slice(0, limit).map(normalizeObservabilityEvent)

	return {
		ok: true,
		configured: true,
		error: null,
		scriptName,
		window,
		totalReturned: events.length,
		truncated,
		events,
	}
}
