/**
 * What the hub does with a connected server beyond plain tool calls:
 * prompts, resources, input requests, tasks, events and change notices.
 * It lives outside `hub.ts` so the protocol work can be tested against a
 * real MCP server. Every entry point runs through the host's ready check,
 * which is the same gate a tool call passes.
 */
import {
	decodeMcpResumeToken,
	encodeMcpResumeToken,
	mcpCallEnvelope,
	McpResumeTokenError,
	toMcpCallInputRequests,
	toMcpInputResponses,
	type McpCallEnvelope,
	type McpCallTaskHandle,
	type McpResumeTarget,
	type McpResumeToken,
} from './call-envelope.ts'
import {
	addMcpResourceWatch,
	appendMcpChange,
	fingerprintMcpValue,
	mcpChangeCursor,
	mcpChangeStateKey,
	observeMcpListFingerprint,
	observeMcpResourceFingerprint,
	pollMcpChanges,
	pruneMcpResourceWatches,
	readMcpChangeState,
	removeMcpResourceWatch,
	watchedMcpResourceUris,
	writeMcpChangeState,
	type McpChangeListKind,
	type McpChangeRow,
	type McpChangeState,
} from './change-log.ts'
import {
	McpFeatureUnavailableError,
	McpTaskHandleError,
	mcpHubOperationMethods,
	mcpInputUrlPlaceholder,
	type McpHubCaller,
	type McpHubOperation,
	type McpHubOperationResult,
	type McpHubResume,
} from './hub-operations.ts'
import {
	isModernMcpClient,
	isTerminalMcpTask,
	mcpEventsExtensionId,
	mcpServerDeclaresExtension,
	mcpTasksExtensionId,
	pollMcpTask,
	runMcpRemoteCall,
	type McpRemoteCallOutcome,
	type McpRemoteClient,
	type McpRemoteTask,
	type McpRemoteTasks,
} from './remote-call.ts'
import {
	generateWebhookSecret,
	verifyWebhookRequest,
} from '@modelcontextprotocol/client/ext/events'
import { recordMcpClientEvent } from './telemetry.ts'

const mcpInlineTaskWaitMs = 20_000
const mcpTaskHandleMaxAgeMs = 24 * 60 * 60 * 1000
const mcpParkedInputMaxAgeMs = 5 * 60 * 1000
const mcpInputUrlMaxAgeMs = 30 * 60 * 1000
const mcpResourceListPageSize = 200
const mcpChangeAlarmFloorMs = 60_000
const mcpChangeAlarmCeilingMs = 5 * 60_000
const maxChangeWaitMs = 25_000
const maxTaskWaitMs = 60_000
const maxEventsPerPoll = 100
const packageWatchStaleMs = 10 * 60_000

export const mcpPackageTopics = {
	event: 'mcp.server.event',
	catalog: 'mcp.server.catalog.changed',
	resource: 'mcp.server.resource.updated',
} as const

export type McpPackageTopic =
	(typeof mcpPackageTopics)[keyof typeof mcpPackageTopics]

/** One package subscription to a remote-server topic, already access-checked. */
export type McpPackageWatch = {
	packageId: string
	topic: McpPackageTopic
	/** Server id or name, as the manifest filter gives it. */
	server: string
	kinds?: Array<McpChangeListKind>
	uri?: string
	event?: string
	arguments?: Record<string, unknown>
}

/** How the hub reaches packages. The worker supplies the real one. */
export type McpHubPackageDelivery = {
	load(): Promise<{ complete: boolean; watches: Array<McpPackageWatch> }>
	/** Returns false when the invoke should be tried again later. */
	invoke(input: {
		packageId: string
		topic: McpPackageTopic
		payload: Record<string, unknown>
		idempotencyKey: string
	}): Promise<boolean>
}

type EventOccurrence = {
	eventId: string
	name: string
	timestamp?: string
	data?: unknown
}

type EventSubscriptionLike = AsyncIterable<EventOccurrence> & {
	readonly cursor: string | null
	cancel(): Promise<void>
}

export type McpRemoteEvents = {
	readonly supported: boolean
	list(): Promise<{ events: Array<Record<string, unknown>> }>
	subscribe(options: {
		name: string
		arguments?: Record<string, unknown>
		delivery?: 'poll' | 'webhook' | 'push'
		cursor?: string | null
		onGap?: (cursor: string | null) => void
	}): Promise<EventSubscriptionLike>
}

type ListenHandle = { close(): Promise<void> }

export type McpFeatureClient = Omit<
	McpRemoteClient,
	'getServerCapabilities'
> & {
	listen?: (filter: Record<string, unknown>) => Promise<ListenHandle>
	request?: (
		request: { method: string; params?: Record<string, unknown> },
		resultSchema: unknown,
	) => Promise<unknown>
	subscribeResource?: (params: { uri: string }) => Promise<unknown>
	unsubscribeResource?: (params: { uri: string }) => Promise<unknown>
	setNotificationHandler?: (
		method: string,
		handler: (notification: { params?: { uri?: unknown } }) => void,
	) => void
	getServerCapabilities?: () =>
		| {
				extensions?: Record<string, unknown>
				tools?: { listChanged?: boolean }
				prompts?: { listChanged?: boolean }
				resources?: { listChanged?: boolean; subscribe?: boolean }
		  }
		| undefined
}

export type McpFeatureConnection = {
	client?: McpFeatureClient
	tools?: ReadonlyArray<unknown>
	prompts?: ReadonlyArray<unknown>
	resources?: ReadonlyArray<unknown>
	resourceTemplates?: ReadonlyArray<unknown>
	onListChanged?: (listener: () => void) => unknown
}

type LegacyManager = {
	callTool(params: {
		serverId: string
		name: string
		arguments: Record<string, unknown>
	}): Promise<unknown>
	getPrompt(params: {
		serverId: string
		name: string
		arguments?: Record<string, unknown>
	}): Promise<unknown>
	readResource(params: { serverId: string; uri: string }): Promise<unknown>
	discoverIfConnected?(serverId: string): Promise<unknown>
}

export type McpHubFeatureHost = {
	storage: DurableObjectStorage
	env: { MCP_PROTOCOL_EVENTS?: AnalyticsEngineDataset }
	manager: LegacyManager
	/**
	 * Runs `fn` on the ready connection after the same checks a tool call
	 * passes. Without `toolName`, a tool-limited connection is refused
	 * unless `internal` is set, which only the hub's own compare uses.
	 */
	run<T>(
		serverId: string,
		gate: { toolName?: string; internal?: boolean },
		fn: (connection: McpFeatureConnection) => Promise<T>,
	): Promise<T>
	toolLimit(serverId: string): ReadonlySet<string> | undefined
	servers(): Array<{ id: string; name: string }>
	isReady(serverId: string): boolean
	rearmAlarm(): Promise<void> | void
	onCatalogChanged?(): Promise<void> | void
	delivery?: McpHubPackageDelivery
	/** Where a remote server may post events, and how its secrets rest. */
	webhook?: {
		url(serverId: string): string | null
		seal(serverId: string, secret: string): Promise<string>
		open(serverId: string, sealed: string): Promise<string>
	}
	sleep?: (ms: number) => Promise<void>
	now?: () => number
}

type TaskRow = {
	taskId: string
	serverId: string
	registration: string
	toolName: string
	scope: string
	expiresAt: number
}

type ElicitResponse = { action: string; content?: unknown }

type LegacyCall = {
	scope: string
	target: McpResumeTarget
	settled: Promise<
		{ kind: 'result'; result: unknown } | { kind: 'error'; error: unknown }
	>
	waiter: ((elicit: PendingElicit) => void) | null
	queued: Array<PendingElicit>
}

type PendingElicit = {
	request: unknown
	resolve: (response: ElicitResponse) => void
}

type ParkedCall = {
	call: LegacyCall
	serverId: string
	pending: PendingElicit
	timer: ReturnType<typeof setTimeout>
}

type EventSubRow = {
	packageId: string
	name: string
	arguments?: Record<string, unknown>
	cursor: string | null
	gap: boolean
	/**
	 * Set once the server accepted webhook delivery for this row. `refused`
	 * means it did not, so the row is polled until the next reconcile.
	 */
	webhook?:
		| 'refused'
		| {
				subscriptionId: string
				/** Sealed. The server signs each delivery with it. */
				secret: string
				refreshBefore: number | null
		  }
}

type StoredPackageWatches = {
	syncedAt: number
	watches: Array<McpPackageWatch>
}

type AlarmState = { nextAt: number; intervalMs: number }

const registrationKey = (serverId: string) => `mcp-registration:${serverId}`
const taskKeyPrefix = (serverId: string) => `mcp-task:${serverId}:`
const inputUrlKeyPrefix = (serverId: string) => `mcp-input-url:${serverId}:`
const eventSubsKey = (serverId: string) => `mcp-event-subs:${serverId}`
const eventWebhookPendingPrefix = (serverId: string) =>
	`mcp-event-webhook-pending:${serverId}:`
const eventWebhookPendingKey = (
	serverId: string,
	row: { packageId: string; name: string },
) => `${eventWebhookPendingPrefix(serverId)}${row.packageId}:${row.name}`
/** Renew a webhook grant this long before the server would drop it. */
const eventWebhookRefreshLeadMs = 10 * 60 * 1000
/** Extension results are read by shape here, not by an SDK schema. */
const anyResultSchema = {
	'~standard': {
		version: 1 as const,
		vendor: 'kody',
		validate: (value: unknown) => ({ value }),
	},
}
const packageWatchesKey = 'mcp-package-watches'
const alarmKey = 'mcp-feature-alarm'

function scopeOf(caller: McpHubCaller) {
	return caller.packageId?.trim() ?? ''
}

function sameTarget(a: McpResumeTarget, b: McpResumeTarget) {
	return a.method === b.method && a.name === b.name
}

function taskHandle(task: McpRemoteTask): McpCallTaskHandle {
	return {
		id: task.taskId,
		pollIntervalMs: task.pollIntervalMs ?? null,
		ttlMs: task.ttlMs ?? null,
	}
}

function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
	if (value && typeof value === 'object') {
		const record = value as Record<string, unknown>
		return `{${Object.keys(record)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
			.join(',')}}`
	}
	return JSON.stringify(value) ?? 'null'
}

export class McpHubFeatures {
	private readonly tasksByServer = new Map<string, McpRemoteTasks>()
	private readonly eventsByServer = new Map<string, McpRemoteEvents>()
	private readonly legacyCalls = new Map<string, Set<LegacyCall>>()
	private readonly parked = new Map<string, ParkedCall>()
	private readonly listens = new Map<string, ListenHandle>()
	private readonly hooked = new WeakSet<object>()
	private readonly legacySubscribed = new Map<string, Set<string>>()
	private idleTimer: ReturnType<typeof setTimeout> | null = null

	private readonly host: McpHubFeatureHost

	constructor(host: McpHubFeatureHost) {
		this.host = host
	}

	private now() {
		return this.host.now?.() ?? Date.now()
	}

	private sleep(ms: number) {
		return (
			this.host.sleep?.(ms) ??
			new Promise<void>((resolve) => setTimeout(resolve, ms))
		)
	}

	/** Extensions bind to one client, so each new connection gets its own. */
	rememberExtensions(
		serverId: string,
		extensions: { tasks: McpRemoteTasks; events: McpRemoteEvents },
	) {
		this.tasksByServer.set(serverId, extensions.tasks)
		this.eventsByServer.set(serverId, extensions.events)
	}

	// ---- registration identity -------------------------------------------

	/** Durable id of this registration. Re-adding a server changes it. */
	async registration(serverId: string) {
		const key = registrationKey(serverId)
		const stored = await this.host.storage.get<string>(key)
		if (stored) return stored
		const created = crypto.randomUUID()
		await this.host.storage.put(key, created)
		return created
	}

	async resetRegistration(serverId: string) {
		await this.forgetServer(serverId)
		await this.host.storage.put(registrationKey(serverId), crypto.randomUUID())
	}

	/** Drops every stored and in-memory trace of a server's feature state. */
	async forgetServer(serverId: string) {
		await this.closeListen(serverId)
		this.tasksByServer.delete(serverId)
		this.eventsByServer.delete(serverId)
		this.legacySubscribed.delete(serverId)
		for (const [id, park] of this.parked) {
			if (park.serverId === serverId) this.expirePark(id)
		}
		const keys = [
			registrationKey(serverId),
			mcpChangeStateKey(serverId),
			eventSubsKey(serverId),
		]
		for (const prefix of [
			taskKeyPrefix(serverId),
			inputUrlKeyPrefix(serverId),
		]) {
			const entries = await this.host.storage.list({ prefix })
			keys.push(...entries.keys())
		}
		await this.host.storage.delete(keys)
		await this.scheduleAlarm()
	}

	// ---- calls -----------------------------------------------------------

	async callTool(input: {
		serverId: string
		toolName: string
		args: Record<string, unknown>
		caller?: McpHubCaller
		resume?: string
		responses?: unknown
	}): Promise<unknown> {
		const target: McpResumeTarget = {
			method: 'tools/call',
			name: input.toolName,
		}
		return this.host.run(
			input.serverId,
			{ toolName: input.toolName },
			(connection) =>
				this.invoke({
					serverId: input.serverId,
					connection,
					target,
					args: input.args,
					caller: input.caller ?? { packageId: null },
					resume: input.resume,
					responses: input.responses,
				}),
		)
	}

	private async invoke(input: {
		serverId: string
		connection: McpFeatureConnection
		target: McpResumeTarget
		args?: Record<string, unknown>
		caller: McpHubCaller
		resume?: string
		responses?: unknown
	}): Promise<unknown> {
		const { serverId, connection, target } = input
		const client = connection.client
		const scope = scopeOf(input.caller)
		this.touch()
		let token: McpResumeToken | null = null
		if (input.resume !== undefined) {
			token = decodeMcpResumeToken(input.resume)
			if (
				token.registration !== (await this.registration(serverId)) ||
				!sameTarget(token.target, target)
			) {
				throw new McpResumeTokenError()
			}
			await this.dropInputUrls(serverId, token.urls)
		}
		const inputResponses =
			token && input.responses !== undefined
				? toMcpInputResponses(input.responses)
				: token
					? {}
					: undefined
		if (token?.kind === 'parked') {
			return this.resumeParked(serverId, token.parkId, scope, inputResponses)
		}
		if (token?.kind === 'task') {
			const row = await this.taskRow(serverId, token.taskId, scope)
			const tasks = this.requireTasks(serverId, client)
			await tasks.update(row.taskId, inputResponses ?? {})
			return this.settleTask(serverId, row, tasks, mcpInlineTaskWaitMs)
		}
		if (!isModernMcpClient(client) || !client) {
			return this.startLegacyCall(serverId, target, input.args ?? {}, scope)
		}
		const tasks =
			target.method === 'tools/call' &&
			mcpServerDeclaresExtension(client, mcpTasksExtensionId)
				? (this.tasksByServer.get(serverId) ?? null)
				: null
		const outcome = await runMcpRemoteCall({
			client,
			tasks,
			target,
			args: input.args,
			...(inputResponses ? { inputResponses } : {}),
			...(token?.kind === 'state' && token.requestState !== undefined
				? { requestState: token.requestState }
				: {}),
		})
		return this.fromOutcome(serverId, target, scope, outcome)
	}

	private async fromOutcome(
		serverId: string,
		target: McpResumeTarget,
		scope: string,
		outcome: McpRemoteCallOutcome,
	): Promise<unknown> {
		if (outcome.kind === 'result') return outcome.result
		if (outcome.kind === 'input_required') {
			return this.inputEnvelope(serverId, target, outcome.inputRequests, {
				kind: 'state',
				...(outcome.requestState !== undefined
					? { requestState: outcome.requestState }
					: {}),
			})
		}
		const tasks = this.tasksByServer.get(serverId)
		if (!tasks) throw new McpFeatureUnavailableError('tasks')
		const now = this.now()
		const row: TaskRow = {
			taskId: outcome.task.taskId,
			serverId,
			registration: await this.registration(serverId),
			toolName: target.name,
			scope,
			expiresAt:
				now +
				Math.min(
					outcome.task.ttlMs ?? mcpTaskHandleMaxAgeMs,
					mcpTaskHandleMaxAgeMs,
				),
		}
		await this.pruneTasks(serverId)
		await this.host.storage.put(taskKeyPrefix(serverId) + row.taskId, row)
		recordMcpClientEvent(this.host.env, { kind: 'task', detail: 'created' })
		return this.settleTask(
			serverId,
			row,
			tasks,
			mcpInlineTaskWaitMs,
			outcome.task,
		)
	}

	private async inputEnvelope(
		serverId: string,
		target: McpResumeTarget,
		inputRequests: Record<string, unknown>,
		rest:
			| { kind: 'state'; requestState?: string }
			| { kind: 'parked'; parkId: string }
			| { kind: 'task'; taskId: string },
		task?: McpCallTaskHandle,
	): Promise<McpCallEnvelope> {
		const { requests, urls } = await toMcpCallInputRequests(
			inputRequests,
			async ({ url, message }) => {
				const id = crypto.randomUUID()
				await this.host.storage.put(inputUrlKeyPrefix(serverId) + id, {
					url,
					message,
					expiresAt: this.now() + mcpInputUrlMaxAgeMs,
				})
				return { id, pageUrl: mcpInputUrlPlaceholder(serverId, id) }
			},
		)
		recordMcpClientEvent(this.host.env, {
			kind: 'input_required',
			detail: target.method,
			outcome: rest.kind,
		})
		return mcpCallEnvelope({
			status: 'input_required',
			requests,
			resume: encodeMcpResumeToken({
				registration: await this.registration(serverId),
				target,
				...(urls.length > 0 ? { urls } : {}),
				...rest,
			}),
			...(task ? { task } : {}),
		})
	}

	private async dropInputUrls(serverId: string, ids?: Array<string>) {
		if (!ids || ids.length === 0) return
		await this.host.storage.delete(
			ids.map((id) => inputUrlKeyPrefix(serverId) + id),
		)
	}

	/** The provider URL behind a URL-mode request, for the Kody page only. */
	async readInputUrl(input: { serverId: string; id: string }) {
		const key = inputUrlKeyPrefix(input.serverId) + input.id
		const stored = await this.host.storage.get<{
			url: string
			message: string
			expiresAt: number
		}>(key)
		if (!stored) return null
		if (stored.expiresAt <= this.now()) {
			await this.host.storage.delete(key)
			return null
		}
		recordMcpClientEvent(this.host.env, { kind: 'input_url_opened' })
		const name =
			this.host.servers().find((server) => server.id === input.serverId)
				?.name ?? input.serverId
		return { url: stored.url, message: stored.message, serverName: name }
	}

	// ---- 2025-era elicitation: the call stays open in this hub -----------

	/**
	 * Called by the SDK when a 2025-era server asks for input mid-call. The
	 * request names no call, so it is only attributed when exactly one call
	 * is open on that server. Otherwise it is cancelled, never guessed.
	 */
	handleLegacyElicitation(
		request: unknown,
		serverId: string,
	): Promise<ElicitResponse> {
		const calls = this.legacyCalls.get(serverId)
		if (!calls || calls.size !== 1) {
			return Promise.resolve({ action: 'cancel' })
		}
		const [call] = calls
		return new Promise<ElicitResponse>((resolve) => {
			const pending = { request, resolve }
			if (call!.waiter) {
				const waiter = call!.waiter
				call!.waiter = null
				waiter(pending)
			} else call!.queued.push(pending)
		})
	}

	private startLegacyCall(
		serverId: string,
		target: McpResumeTarget,
		args: Record<string, unknown>,
		scope: string,
	) {
		const limited = this.host.toolLimit(serverId)
		const run =
			target.method === 'tools/call'
				? this.host.manager.callTool({
						serverId,
						// The SDK removes the first "serverId." when dispatching.
						// Give it the explicit namespace so the approved name stays literal.
						name: limited ? serverId + '.' + target.name : target.name,
						arguments: args,
					})
				: target.method === 'prompts/get'
					? this.host.manager.getPrompt({
							serverId,
							name: target.name,
							arguments: args,
						})
					: this.host.manager.readResource({ serverId, uri: target.name })
		const calls = this.legacyCalls.get(serverId) ?? new Set<LegacyCall>()
		this.legacyCalls.set(serverId, calls)
		const call: LegacyCall = {
			scope,
			target,
			waiter: null,
			queued: [],
			settled: Promise.resolve(run).then(
				(result) => ({ kind: 'result' as const, result }),
				(error: unknown) => ({ kind: 'error' as const, error }),
			),
		}
		calls.add(call)
		// oxlint-disable-next-line kody-custom/no-floating-promise -- settled never rejects and its owner awaits it; this observer only clears the bookkeeping.
		void call.settled.then(() => {
			calls.delete(call)
			for (const pending of call.queued) pending.resolve({ action: 'cancel' })
		})
		return this.settleLegacyCall(serverId, call)
	}

	private async settleLegacyCall(
		serverId: string,
		call: LegacyCall,
	): Promise<unknown> {
		const queued = call.queued.shift()
		const next = queued
			? { kind: 'elicit' as const, pending: queued }
			: await Promise.race([
					call.settled,
					new Promise<{ kind: 'elicit'; pending: PendingElicit }>((resolve) => {
						call.waiter = (pending) => resolve({ kind: 'elicit', pending })
					}),
				])
		if (next.kind !== 'elicit') call.waiter = null
		if (next.kind === 'result') return next.result
		if (next.kind === 'error') throw next.error
		const parkId = crypto.randomUUID()
		this.parked.set(parkId, {
			call,
			serverId,
			pending: next.pending,
			timer: setTimeout(() => this.expirePark(parkId), mcpParkedInputMaxAgeMs),
		})
		return this.inputEnvelope(
			serverId,
			call.target,
			{
				input: {
					method: 'elicitation/create',
					params: next.pending.request,
				},
			},
			{ kind: 'parked', parkId },
		)
	}

	private expirePark(parkId: string) {
		const park = this.parked.get(parkId)
		if (!park) return
		clearTimeout(park.timer)
		this.parked.delete(parkId)
		park.pending.resolve({ action: 'cancel' })
		recordMcpClientEvent(this.host.env, { kind: 'input_expired' })
	}

	private resumeParked(
		serverId: string,
		parkId: string,
		scope: string,
		responses: Record<string, ElicitResponse> | undefined,
	) {
		const park = this.parked.get(parkId)
		if (!park || park.serverId !== serverId || park.call.scope !== scope) {
			return mcpCallEnvelope({
				status: 'expired',
				message: 'This input request is no longer open. Start the call again.',
			})
		}
		clearTimeout(park.timer)
		this.parked.delete(parkId)
		park.pending.resolve(responses?.input ?? { action: 'cancel' })
		return this.settleLegacyCall(serverId, park.call)
	}

	// ---- tasks -----------------------------------------------------------

	private requireTasks(serverId: string, client: McpFeatureClient | undefined) {
		const tasks = this.tasksByServer.get(serverId)
		if (!tasks || !mcpServerDeclaresExtension(client, mcpTasksExtensionId)) {
			throw new McpFeatureUnavailableError('tasks')
		}
		return tasks
	}

	private async pruneTasks(serverId: string) {
		const rows = await this.host.storage.list<TaskRow>({
			prefix: taskKeyPrefix(serverId),
		})
		const now = this.now()
		const expired = [...rows]
			.filter(([, row]) => row.expiresAt <= now)
			.map(([key]) => key)
		if (expired.length > 0) {
			await this.host.storage.delete(expired)
			recordMcpClientEvent(this.host.env, {
				kind: 'task',
				detail: 'expired',
				count: expired.length,
			})
		}
	}

	/** A handle is only good for the caller scope and registration that made it. */
	private async taskRow(serverId: string, taskId: string, scope: string) {
		const key = taskKeyPrefix(serverId) + taskId
		const row = await this.host.storage.get<TaskRow>(key)
		if (
			!row ||
			row.scope !== scope ||
			row.registration !== (await this.registration(serverId))
		) {
			throw new McpTaskHandleError()
		}
		if (row.expiresAt <= this.now()) {
			await this.host.storage.delete(key)
			throw new McpTaskHandleError()
		}
		return row
	}

	private async settleTask(
		serverId: string,
		row: TaskRow,
		tasks: McpRemoteTasks,
		timeoutMs: number,
		first?: McpRemoteTask,
	): Promise<unknown> {
		const task = await pollMcpTask({
			tasks,
			taskId: row.taskId,
			timeoutMs,
			first,
			sleep: (ms) => this.sleep(ms),
			now: () => this.now(),
		})
		if (task.status === 'input_required') {
			return this.inputEnvelope(
				serverId,
				{ method: 'tools/call', name: row.toolName },
				task.inputRequests ?? {},
				{ kind: 'task', taskId: row.taskId },
				taskHandle(task),
			)
		}
		if (!isTerminalMcpTask(task)) {
			return mcpCallEnvelope({ status: 'working', task: taskHandle(task) })
		}
		await this.host.storage.delete(taskKeyPrefix(serverId) + row.taskId)
		recordMcpClientEvent(this.host.env, { kind: 'task', detail: task.status })
		if (task.status === 'completed') return task.result
		return mcpCallEnvelope({
			status: task.status === 'cancelled' ? 'cancelled' : 'failed',
			task: taskHandle(task),
			message:
				task.error?.message ??
				task.statusMessage ??
				(task.status === 'cancelled'
					? 'The task was cancelled.'
					: 'The task failed.'),
		})
	}

	// ---- operations ------------------------------------------------------

	async operate(input: {
		serverId: string
		caller: McpHubCaller
		operation: McpHubOperation
	}): Promise<McpHubOperationResult> {
		const { serverId, operation } = input
		const scope = scopeOf(input.caller)
		this.touch()
		if (
			operation.type === 'tasks.get' ||
			operation.type === 'tasks.wait' ||
			operation.type === 'tasks.cancel'
		) {
			// The stored tool name puts the follow-up through the tool limit.
			const row = await this.taskRow(serverId, operation.taskId, scope)
			return this.host.run(
				serverId,
				{ toolName: row.toolName },
				async (connection) => {
					const tasks = this.requireTasks(serverId, connection.client)
					if (operation.type === 'tasks.cancel') {
						await tasks.cancel(row.taskId)
					}
					const timeoutMs =
						operation.type === 'tasks.wait'
							? Math.min(
									Math.max(operation.timeoutMs ?? mcpInlineTaskWaitMs, 0),
									maxTaskWaitMs,
								)
							: 0
					return (await this.settleTask(
						serverId,
						row,
						tasks,
						timeoutMs,
					)) as McpHubOperationResult
				},
			)
		}
		return this.host.run(serverId, {}, async (connection) => {
			switch (operation.type) {
				case 'prompts.list':
					return { prompts: [...(connection.prompts ?? [])] }
				case 'prompts.get':
					return this.invokeOperation(serverId, connection, input.caller, {
						target: { method: 'prompts/get', name: operation.name },
						args: operation.args ?? {},
						resume: operation.resume,
						responses: operation.responses,
					})
				case 'resources.list': {
					const all = connection.resources ?? []
					const start = Math.max(Number(operation.cursor ?? 0) || 0, 0)
					const end = start + mcpResourceListPageSize
					return {
						resources: all.slice(start, end),
						...(end < all.length ? { cursor: String(end) } : {}),
					}
				}
				case 'resources.templates':
					return {
						resource_templates: [...(connection.resourceTemplates ?? [])],
					}
				case 'resources.read':
					return this.invokeOperation(serverId, connection, input.caller, {
						target: { method: 'resources/read', name: operation.uri },
						resume: operation.resume,
						responses: operation.responses,
					})
				case 'resources.watch':
					return this.watch(serverId, connection, scope, operation)
				case 'resources.unwatch':
					return this.unwatch(serverId, connection, scope, operation.uri)
				case 'changes.poll':
					return this.pollChanges(serverId, connection, scope, operation)
				case 'events.list':
					return {
						events: (await this.requireEvents(serverId, connection).list())
							.events,
					}
				case 'events.poll': {
					const polled = await this.pollEvents(serverId, connection, {
						name: operation.name,
						arguments: operation.arguments,
						cursor: operation.cursor ?? null,
					})
					return {
						events: polled.events.map((event) => ({
							id: event.eventId,
							name: event.name,
							data: event.data ?? null,
							...(event.timestamp ? { timestamp: event.timestamp } : {}),
						})),
						cursor: polled.cursor,
						gap: polled.gap,
					}
				}
				default:
					throw new Error(
						`Unknown MCP operation "${(operation as { type: string }).type}". Known operations: ${Object.keys(mcpHubOperationMethods).join(', ')}.`,
					)
			}
		})
	}

	private async invokeOperation(
		serverId: string,
		connection: McpFeatureConnection,
		caller: McpHubCaller,
		input: {
			target: McpResumeTarget
			args?: Record<string, unknown>
		} & McpHubResume,
	) {
		return (await this.invoke({
			serverId,
			connection,
			caller,
			...input,
		})) as McpHubOperationResult
	}

	// ---- events ----------------------------------------------------------

	private requireEvents(serverId: string, connection: McpFeatureConnection) {
		const events = this.eventsByServer.get(serverId)
		if (
			!events ||
			!mcpServerDeclaresExtension(connection.client, mcpEventsExtensionId)
		) {
			throw new McpFeatureUnavailableError('events')
		}
		return events
	}

	/**
	 * One poll round. The SDK only exposes a running subscription, so this
	 * opens one in poll mode, takes what the first exchange brought, and
	 * cancels it. The cursor covers only events that were handed over.
	 */
	private async pollEvents(
		serverId: string,
		connection: McpFeatureConnection,
		input: {
			name: string
			arguments?: Record<string, unknown>
			cursor: string | null
		},
	) {
		const events = this.requireEvents(serverId, connection)
		let gap = false
		const subscription = await events.subscribe({
			name: input.name,
			...(input.arguments ? { arguments: input.arguments } : {}),
			delivery: 'poll',
			cursor: input.cursor,
			onGap: () => {
				gap = true
			},
		})
		const taken: Array<EventOccurrence> = []
		const iterator = subscription[Symbol.asyncIterator]()
		try {
			while (taken.length < maxEventsPerPoll) {
				const next = iterator.next()
				const settled = await Promise.race([
					next,
					new Promise<null>((resolve) => setTimeout(() => resolve(null), 50)),
				])
				if (!settled) {
					// The abandoned read ends when the subscription is cancelled below.
					next.catch(() => {})
					break
				}
				if (settled.done) break
				taken.push(settled.value)
			}
		} finally {
			// Best effort: an uncancelled poll subscription lapses on the server.
			await subscription.cancel().catch(() => {})
		}
		recordMcpClientEvent(this.host.env, {
			kind: 'event_poll',
			count: taken.length,
		})
		if (gap) recordMcpClientEvent(this.host.env, { kind: 'event_gap' })
		return {
			events: taken,
			cursor: subscription.cursor ?? input.cursor,
			gap,
		}
	}

	// ---- change notices --------------------------------------------------

	private async changeState(serverId: string) {
		const state = await readMcpChangeState(
			this.host.storage,
			serverId,
			await this.registration(serverId),
		)
		this.listChangeTimes.set(serverId, state.listChangedAt)
		return state
	}

	private readonly listChangeTimes = new Map<
		string,
		McpChangeState['listChangedAt']
	>()

	/** When each list last changed, as far as this hub instance has read. */
	listChangedAt(serverId: string) {
		return this.listChangeTimes.get(serverId) ?? {}
	}

	/** Wires the connection's notices into the change log, once per connection. */
	private hook(serverId: string, connection: McpFeatureConnection) {
		if (this.hooked.has(connection)) return
		this.hooked.add(connection)
		connection.onListChanged?.(() => {
			void this.compare(serverId, connection, { source: 'notice' }).catch(
				// Best effort: the compare on the next wake covers a failure here.
				() => {},
			)
		})
		try {
			connection.client?.setNotificationHandler?.(
				'notifications/resources/updated',
				(notification) => {
					const uri = notification.params?.uri
					if (typeof uri !== 'string') return
					// Best effort: the compare on the next wake covers a failure here.
					void this.noteResourceUpdated(serverId, uri).catch(() => {})
				},
			)
		} catch {
			// A client that cannot take the handler still gets compare on wake.
		}
	}

	private async noteResourceUpdated(serverId: string, uri: string) {
		const state = await this.changeState(serverId)
		if (!watchedMcpResourceUris(state, this.now()).includes(uri)) return
		appendMcpChange(state, { kind: 'resource', uri, source: 'notice' })
		// The next compare re-reads this resource and sets a new baseline
		// without reporting the same update a second time.
		delete state.resources[uri]
		await writeMcpChangeState(this.host.storage, serverId, state)
		recordMcpClientEvent(this.host.env, {
			kind: 'change',
			detail: 'resource',
			outcome: 'notice',
		})
		await this.deliverChanges(serverId)
	}

	/**
	 * Compares the lists, and with `resources` each watched resource, with
	 * the last fingerprints. Differences become change rows.
	 */
	private async compare(...args: Parameters<McpHubFeatures['compareNow']>) {
		// One compare per server at a time, so two never log the same change.
		const serverId = args[0]
		const previous = this.compares.get(serverId)
		let release = () => {}
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		this.compares.set(serverId, gate)
		let result: Awaited<ReturnType<McpHubFeatures['compareNow']>>
		try {
			await previous
			result = await this.compareNow(...args)
		} finally {
			release()
			if (this.compares.get(serverId) === gate) this.compares.delete(serverId)
		}
		// Handlers run after the gate opens: one may poll this same server.
		if (result.rows.some((row) => row.kind !== 'resource')) {
			await this.host.onCatalogChanged?.()
		}
		if (result.rows.length > 0 && args[2].deliver !== false) {
			await this.deliverChanges(serverId)
		}
		return result
	}

	private readonly compares = new Map<string, Promise<void>>()

	private async compareNow(
		serverId: string,
		connection: McpFeatureConnection,
		options: {
			source: 'notice' | 'compare'
			resources?: boolean
			deliver?: boolean
		},
	): Promise<{ rows: Array<McpChangeRow>; remoteCalls: number }> {
		this.hook(serverId, connection)
		let remoteCalls = 0
		// Remote reads come first and touch no state. A watch saved while
		// they run is then still there when the state is read and written.
		const reads = new Map<string, string | null>()
		if (options.resources) {
			const watched = watchedMcpResourceUris(
				await this.changeState(serverId),
				this.now(),
			)
			for (const uri of watched) {
				remoteCalls += 1
				try {
					reads.set(
						uri,
						await fingerprintMcpValue(
							await this.readForCompare(serverId, connection, uri),
						),
					)
				} catch (error) {
					console.warn('mcp-resource-compare-read-failed', error)
					reads.set(uri, null)
				}
			}
		}
		// The lists are taken after the reads. A newer catalog logged while
		// they ran is then compared, not reported a second time.
		const lists: Record<McpChangeListKind, unknown> = {
			tools: connection.tools ?? [],
			prompts: connection.prompts ?? [],
			resources: [
				connection.resources ?? [],
				connection.resourceTemplates ?? [],
			],
		}
		const listPrints = {
			tools: await fingerprintMcpValue(lists.tools),
			prompts: await fingerprintMcpValue(lists.prompts),
			resources: await fingerprintMcpValue(lists.resources),
		}
		const state = await this.changeState(serverId)
		const before = canonical([state.lists, state.resources, state.watches])
		const rows: Array<McpChangeRow> = []
		for (const kind of ['tools', 'prompts', 'resources'] as const) {
			const row = observeMcpListFingerprint(
				state,
				kind,
				listPrints[kind],
				options.source,
				this.now(),
			)
			if (row) rows.push(row)
		}
		pruneMcpResourceWatches(state, this.now())
		const stillWatched = new Set(watchedMcpResourceUris(state, this.now()))
		for (const [uri, fingerprint] of reads) {
			if (!stillWatched.has(uri)) continue
			if (fingerprint === null) {
				for (const watch of state.watches) {
					if (watch.uri === uri) {
						watch.error = 'The resource could not be read for comparison.'
					}
				}
				continue
			}
			const row = observeMcpResourceFingerprint(
				state,
				uri,
				fingerprint,
				'compare',
				this.now(),
			)
			if (row) rows.push(row)
			for (const watch of state.watches) {
				if (watch.uri === uri) delete watch.error
			}
		}
		if (
			rows.length > 0 ||
			before !== canonical([state.lists, state.resources, state.watches])
		) {
			await writeMcpChangeState(this.host.storage, serverId, state)
		}
		for (const row of rows) {
			recordMcpClientEvent(this.host.env, {
				kind: 'change',
				detail: row.kind,
				outcome: row.source,
			})
		}
		return { rows, remoteCalls }
	}

	private async readForCompare(
		serverId: string,
		connection: McpFeatureConnection,
		uri: string,
	) {
		const result = (await (connection.client
			? connection.client.readResource({ uri })
			: this.host.manager.readResource({ serverId, uri }))) as {
			contents?: unknown
		}
		return result?.contents ?? null
	}

	/** Compare when a caller or snapshot touches the server. Never throws. */
	async compareOnWake(serverId: string, connection: McpFeatureConnection) {
		try {
			await this.compare(serverId, connection, { source: 'compare' })
		} catch (error) {
			console.warn('mcp-change-compare-failed', error)
		}
	}

	private async openListen(serverId: string, connection: McpFeatureConnection) {
		const client = connection.client
		if (!client) return
		const state = await this.changeState(serverId)
		const uris = watchedMcpResourceUris(state, this.now())
		const capabilities = client.getServerCapabilities?.()
		if (!isModernMcpClient(client)) {
			if (!capabilities?.resources?.subscribe || !client.subscribeResource) {
				return
			}
			const subscribed =
				this.legacySubscribed.get(serverId) ?? new Set<string>()
			this.legacySubscribed.set(serverId, subscribed)
			for (const uri of uris) {
				if (subscribed.has(uri)) continue
				await client
					.subscribeResource({ uri })
					.then(() => subscribed.add(uri))
					// Best effort: the compare on the next wake covers a failure here.
					.catch(() => {})
			}
			return
		}
		if (!client.listen) return
		const filter = {
			...(capabilities?.tools?.listChanged ? { toolsListChanged: true } : {}),
			...(capabilities?.prompts?.listChanged
				? { promptsListChanged: true }
				: {}),
			...(capabilities?.resources?.listChanged
				? { resourcesListChanged: true }
				: {}),
			...(capabilities?.resources?.subscribe && uris.length > 0
				? { resourceSubscriptions: uris }
				: {}),
		}
		await this.closeListen(serverId)
		if (Object.keys(filter).length === 0) return
		try {
			this.listens.set(serverId, await client.listen(filter))
			recordMcpClientEvent(this.host.env, { kind: 'listen_open' })
		} catch (error) {
			// Compare on wake still finds what a refused stream would have said.
			console.warn('mcp-listen-open-failed', error)
		}
	}

	private async closeListen(serverId: string) {
		const listen = this.listens.get(serverId)
		if (!listen) return
		this.listens.delete(serverId)
		// Best effort: the compare on the next wake covers a failure here.
		await listen.close().catch(() => {})
		recordMcpClientEvent(this.host.env, { kind: 'listen_close' })
	}

	/** Streams close shortly after the last use; nothing keeps the hub awake. */
	private touch() {
		if (this.idleTimer) clearTimeout(this.idleTimer)
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null
			void this.closeAllListens().catch((error: unknown) => {
				console.warn('mcp-listen-close-failed', error)
			})
		}, 30_000)
	}

	async closeAllListens() {
		for (const serverId of [...this.listens.keys()]) {
			await this.closeListen(serverId)
		}
	}

	private async watch(
		serverId: string,
		connection: McpFeatureConnection,
		scope: string,
		operation: { uri: string; ttlMs?: number },
	) {
		const state = await this.changeState(serverId)
		const watch = addMcpResourceWatch(
			state,
			{
				uri: operation.uri,
				scope,
				origin: 'execute',
				ttlMs: operation.ttlMs,
			},
			this.now(),
		)
		if (state.resources[operation.uri] === undefined) {
			state.resources[operation.uri] = await fingerprintMcpValue(
				await this.readForCompare(serverId, connection, operation.uri),
			)
		}
		await writeMcpChangeState(this.host.storage, serverId, state)
		this.hook(serverId, connection)
		await this.openListen(serverId, connection)
		await this.scheduleAlarm()
		return {
			uri: watch.uri,
			expires_at: new Date(watch.expiresAt ?? this.now()).toISOString(),
			cursor: mcpChangeCursor(state),
		}
	}

	private async unwatch(
		serverId: string,
		connection: McpFeatureConnection,
		scope: string,
		uri: string,
	) {
		const state = await this.changeState(serverId)
		const removed = removeMcpResourceWatch(state, {
			uri,
			scope,
			origin: 'execute',
		})
		if (removed) {
			await writeMcpChangeState(this.host.storage, serverId, state)
			if (!watchedMcpResourceUris(state, this.now()).includes(uri)) {
				this.legacySubscribed.get(serverId)?.delete(uri)
				if (!isModernMcpClient(connection.client)) {
					await connection.client
						?.unsubscribeResource?.({ uri })
						// Best effort: the compare on the next wake covers a failure here.
						.catch(() => {})
				}
			}
			await this.scheduleAlarm()
		}
		return { uri, removed }
	}

	private async pollChanges(
		serverId: string,
		connection: McpFeatureConnection,
		scope: string,
		operation: { cursor?: string; waitMs?: number },
	) {
		// Listen first, then compare, so nothing falls between the two.
		await this.openListen(serverId, connection)
		// A server that sends no notices only shows a new list when asked.
		await this.host.manager.discoverIfConnected?.(serverId)
		await this.compare(serverId, connection, {
			source: 'compare',
			resources: true,
		})
		const deadline =
			this.now() + Math.min(Math.max(operation.waitMs ?? 0, 0), maxChangeWaitMs)
		for (;;) {
			const result = pollMcpChanges(
				await this.changeState(serverId),
				{ cursor: operation.cursor, scope },
				this.now(),
			)
			if (
				result.changes.length > 0 ||
				result.gap ||
				operation.cursor === undefined ||
				this.now() >= deadline
			) {
				return result
			}
			await this.sleep(Math.min(1000, Math.max(deadline - this.now(), 1)))
		}
	}

	// ---- package delivery and the alarm ----------------------------------

	private resolveServerId(server: string) {
		const servers = this.host.servers()
		return (
			servers.find((entry) => entry.id === server)?.id ??
			servers.find((entry) => entry.name === server)?.id ??
			null
		)
	}

	private async packageWatches(): Promise<Array<McpPackageWatch>> {
		return (
			(await this.host.storage.get<StoredPackageWatches>(packageWatchesKey))
				?.watches ?? []
		)
	}

	/**
	 * Reads which packages subscribe to remote-server topics and stores the
	 * answer, so the alarm knows whether anybody is waiting. An incomplete
	 * read keeps the previous answer rather than dropping watchers.
	 */
	async reconcilePackageWatches(options: { ifStale?: boolean } = {}) {
		const delivery = this.host.delivery
		if (!delivery) return
		const stored =
			await this.host.storage.get<StoredPackageWatches>(packageWatchesKey)
		if (
			options.ifStale &&
			stored &&
			this.now() - stored.syncedAt < packageWatchStaleMs
		) {
			return
		}
		let loaded: Awaited<ReturnType<McpHubPackageDelivery['load']>>
		try {
			loaded = await delivery.load()
		} catch (error) {
			console.warn('mcp-package-watch-load-failed', error)
			return
		}
		if (!loaded.complete && stored) {
			await this.host.storage.put(packageWatchesKey, {
				...stored,
				syncedAt: this.now(),
			})
			return
		}
		// A tool-limited connection is tools-only: no events, no resources.
		const watches = loaded.watches.filter((watch) => {
			const serverId = this.resolveServerId(watch.server)
			if (!serverId) return false
			return (
				watch.topic === mcpPackageTopics.catalog ||
				!this.host.toolLimit(serverId)
			)
		})
		await this.host.storage.put(packageWatchesKey, {
			syncedAt: this.now(),
			watches,
		} satisfies StoredPackageWatches)
		for (const server of this.host.servers()) {
			await this.syncServerPackageState(server.id, watches)
		}
		await this.scheduleAlarm()
	}

	private async syncServerPackageState(
		serverId: string,
		watches: Array<McpPackageWatch>,
	) {
		const mine = watches.filter(
			(watch) => this.resolveServerId(watch.server) === serverId,
		)
		const state = await this.changeState(serverId)
		const before = canonical(state.watches)
		// Rebuilding the package watches must not drop the baseline of a
		// resource that stays watched.
		const baselines = { ...state.resources }
		state.watches = state.watches.filter((watch) => watch.origin !== 'package')
		for (const watch of mine) {
			if (watch.topic !== mcpPackageTopics.resource || !watch.uri) continue
			try {
				addMcpResourceWatch(state, {
					uri: watch.uri,
					scope: watch.packageId,
					origin: 'package',
				})
			} catch {
				// Over the per-server limit: the watch is not kept.
			}
		}
		pruneMcpResourceWatches(state, this.now())
		for (const uri of watchedMcpResourceUris(state, this.now())) {
			const baseline = baselines[uri]
			if (baseline !== undefined && state.resources[uri] === undefined) {
				state.resources[uri] = baseline
			}
		}
		if (before !== canonical(state.watches)) {
			await writeMcpChangeState(this.host.storage, serverId, state)
		}
		const wanted = mine.filter(
			(watch) => watch.topic === mcpPackageTopics.event && watch.event,
		)
		const key = eventSubsKey(serverId)
		const stored = (await this.host.storage.get<Array<EventSubRow>>(key)) ?? []
		const next = wanted.map((watch) => {
			const existing = stored.find(
				(row) =>
					row.packageId === watch.packageId &&
					row.name === watch.event &&
					canonical(row.arguments ?? {}) === canonical(watch.arguments ?? {}),
			)
			return (
				existing ?? {
					packageId: watch.packageId,
					name: watch.event!,
					...(watch.arguments ? { arguments: watch.arguments } : {}),
					cursor: null,
					gap: false,
				}
			)
		})
		if (canonical(stored) !== canonical(next)) {
			if (next.length === 0) await this.host.storage.delete(key)
			else await this.host.storage.put(key, next)
		}
	}

	private async hasWatchers(serverId: string, watches: Array<McpPackageWatch>) {
		if (
			watches.some((watch) => this.resolveServerId(watch.server) === serverId)
		) {
			return true
		}
		const state = await this.host.storage.get<McpChangeState>(
			mcpChangeStateKey(serverId),
		)
		return !!state && watchedMcpResourceUris(state, this.now()).length > 0
	}

	/** Sets or clears the alarm time. No watchers means no alarm at all. */
	private async scheduleAlarm(options: { quiet?: boolean } = {}) {
		const watches = await this.packageWatches()
		let needed = false
		for (const server of this.host.servers()) {
			if (await this.hasWatchers(server.id, watches)) {
				needed = true
				break
			}
		}
		const stored = await this.host.storage.get<AlarmState>(alarmKey)
		if (!needed) {
			if (stored) await this.host.storage.delete(alarmKey)
		} else if (options.quiet !== undefined || !stored) {
			const intervalMs =
				options.quiet && stored
					? Math.min(stored.intervalMs * 2, mcpChangeAlarmCeilingMs)
					: mcpChangeAlarmFloorMs
			await this.host.storage.put(alarmKey, {
				nextAt: this.now() + intervalMs,
				intervalMs,
			} satisfies AlarmState)
		}
		await this.host.rearmAlarm()
	}

	async nextAlarm(): Promise<number | null> {
		return (await this.host.storage.get<AlarmState>(alarmKey))?.nextAt ?? null
	}

	/**
	 * The wake that stands in for a held stream: re-list, compare, read the
	 * watched resources, poll package event subscriptions, and deliver.
	 */
	async onAlarm() {
		const due = await this.host.storage.get<AlarmState>(alarmKey)
		if (!due || due.nextAt > this.now()) return
		recordMcpClientEvent(this.host.env, { kind: 'alarm_wake' })
		await this.reconcilePackageWatches()
		const watches = await this.packageWatches()
		let remoteCalls = 0
		let active = false
		for (const server of this.host.servers()) {
			if (!this.host.isReady(server.id)) continue
			if (!(await this.hasWatchers(server.id, watches))) continue
			try {
				await this.host.run(
					server.id,
					{ internal: true },
					async (connection) => {
						await this.openListen(server.id, connection)
						await this.host.manager.discoverIfConnected?.(server.id)
						remoteCalls += 1
						const compared = await this.compare(server.id, connection, {
							source: 'compare',
							resources: true,
							deliver: false,
						})
						remoteCalls += compared.remoteCalls
						if (compared.rows.length > 0) active = true
						if (await this.pollPackageEvents(server.id, connection)) {
							active = true
						}
						remoteCalls += 1
					},
				)
			} catch (error) {
				console.warn('mcp-feature-alarm-server-failed', error)
			}
			await this.deliverChanges(server.id)
			await this.pruneTasks(server.id)
		}
		recordMcpClientEvent(this.host.env, {
			kind: 'alarm_remote_calls',
			count: remoteCalls,
		})
		await this.closeAllListens()
		await this.scheduleAlarm({ quiet: !active })
	}

	/** Sends change rows not yet delivered to the packages that asked. */
	private async deliverChanges(serverId: string) {
		const delivery = this.host.delivery
		if (!delivery) return
		const watches = (await this.packageWatches()).filter(
			(watch) =>
				watch.topic !== mcpPackageTopics.event &&
				this.resolveServerId(watch.server) === serverId,
		)
		const state = await this.changeState(serverId)
		const from = state.deliveredSeq ?? 0
		const head = state.nextSeq - 1
		if (from >= head) return
		const rows = state.rows.filter((row) => row.seq > from)
		const gap = from + 1 < state.floorSeq && from > 0
		const name =
			this.host.servers().find((server) => server.id === serverId)?.name ??
			serverId
		const limited = !!this.host.toolLimit(serverId)
		let complete = true
		for (const row of rows) {
			for (const watch of watches) {
				const isResource = row.kind === 'resource'
				if (isResource !== (watch.topic === mcpPackageTopics.resource)) continue
				if (isResource && watch.uri !== row.uri) continue
				if (!isResource) {
					if (limited && row.kind !== 'tools') continue
					if (watch.kinds && !watch.kinds.includes(row.kind as never)) continue
				}
				const eventId = `${state.registration}:${row.seq}`
				const ok = await delivery
					.invoke({
						packageId: watch.packageId,
						topic: watch.topic,
						idempotencyKey: `mcp-server:${watch.topic}:${serverId}:${eventId}:${watch.packageId}`,
						payload: {
							event: watch.topic,
							event_id: eventId,
							server: { id: serverId, name },
							...(isResource ? { uri: row.uri } : { kind: row.kind }),
							observed_at: row.observedAt,
							gap,
						},
					})
					.catch((error: unknown) => {
						console.warn('mcp-package-delivery-failed', error)
						return false
					})
				if (!ok) complete = false
			}
		}
		if (!complete) return
		const latest = await this.changeState(serverId)
		latest.deliveredSeq = head
		await writeMcpChangeState(this.host.storage, serverId, latest)
	}

	private async pollPackageEvents(
		serverId: string,
		connection: McpFeatureConnection,
	) {
		const delivery = this.host.delivery
		const key = eventSubsKey(serverId)
		const rows = await this.host.storage.get<Array<EventSubRow>>(key)
		if (!delivery || !rows || rows.length === 0) return false
		const name =
			this.host.servers().find((server) => server.id === serverId)?.name ??
			serverId
		let delivered = false
		for (const row of rows) {
			// A row the server posts to needs only its grant kept alive.
			if (await this.keepEventWebhook(serverId, connection, row)) continue
			let polled: Awaited<ReturnType<McpHubFeatures['pollEvents']>>
			try {
				polled = await this.pollEvents(serverId, connection, row)
			} catch (error) {
				console.warn('mcp-package-event-poll-failed', error)
				continue
			}
			let gap = row.gap || polled.gap
			let complete = true
			for (const event of polled.events) {
				const ok = await delivery
					.invoke({
						packageId: row.packageId,
						topic: mcpPackageTopics.event,
						idempotencyKey: `mcp-server:${mcpPackageTopics.event}:${serverId}:${event.eventId}:${row.packageId}`,
						payload: {
							event: mcpPackageTopics.event,
							event_id: event.eventId,
							server: { id: serverId, name },
							name: event.name,
							data: event.data ?? null,
							cursor: polled.cursor,
							gap,
							observed_at:
								event.timestamp ?? new Date(this.now()).toISOString(),
						},
					})
					.catch((error: unknown) => {
						console.warn('mcp-package-delivery-failed', error)
						return false
					})
				if (!ok) {
					complete = false
					break
				}
				delivered = true
				gap = false
				recordMcpClientEvent(this.host.env, { kind: 'event_delivery' })
			}
			// A failed invoke keeps the old cursor, so the events come again
			// and the idempotency key drops the ones that already ran.
			if (complete) {
				row.cursor = polled.cursor
				row.gap = gap
			}
		}
		await this.host.storage.put(key, rows)
		return delivered
	}

	/**
	 * Asks the server to post this row's events to Kody, or renews that
	 * grant when it is close to lapsing. False means the row is polled.
	 */
	private async keepEventWebhook(
		serverId: string,
		connection: McpFeatureConnection,
		row: EventSubRow,
	) {
		const webhook = this.host.webhook
		const url = webhook?.url(serverId)
		const request = connection.client?.request
		if (!webhook || !url || !request || row.webhook === 'refused') return false
		this.requireEvents(serverId, connection)
		const held = row.webhook
		if (
			held &&
			(held.refreshBefore === null ||
				held.refreshBefore - this.now() > eventWebhookRefreshLeadMs)
		) {
			return true
		}
		try {
			const secret = held
				? await webhook.open(serverId, held.secret)
				: generateWebhookSecret()
			const sealed = held ? held.secret : await webhook.seal(serverId, secret)
			if (!held) {
				// The server may challenge the URL before it answers, so the
				// secret must be readable by the receiver first.
				await this.host.storage.put(
					eventWebhookPendingKey(serverId, row),
					sealed,
				)
			}
			const result = (await request.call(
				connection.client,
				{
					method: 'events/subscribe',
					params: {
						name: row.name,
						...(row.arguments ? { arguments: row.arguments } : {}),
						delivery: { mode: 'webhook', url, secret },
						cursor: row.cursor,
					},
				},
				anyResultSchema,
			)) as { id?: unknown; refreshBefore?: unknown }
			if (typeof result.id !== 'string') throw new Error('No subscription id.')
			const refreshBefore =
				typeof result.refreshBefore === 'string'
					? Date.parse(result.refreshBefore)
					: Number.NaN
			row.webhook = {
				subscriptionId: result.id,
				secret: sealed,
				refreshBefore: Number.isNaN(refreshBefore) ? null : refreshBefore,
			}
			recordMcpClientEvent(this.host.env, { kind: 'event_webhook_subscribed' })
			return true
		} catch (error) {
			console.warn('mcp-event-webhook-subscribe-failed', error)
			row.webhook = 'refused'
			return false
		} finally {
			await this.host.storage.delete(eventWebhookPendingKey(serverId, row))
		}
	}

	/**
	 * A remote server posted to the events webhook. Nothing is trusted
	 * until the signature checks out against a secret this hub issued, and
	 * the answer is 2xx only once the package handler has run.
	 */
	async receiveEventWebhook(input: { serverId: string; request: Request }) {
		const { serverId } = input
		const webhook = this.host.webhook
		const key = eventSubsKey(serverId)
		const rows = (await this.host.storage.get<Array<EventSubRow>>(key)) ?? []
		if (!webhook) return new Response(null, { status: 404 })
		const held = (row: EventSubRow) =>
			typeof row.webhook === 'object' ? row.webhook : null
		let verified: Awaited<ReturnType<typeof verifyWebhookRequest>>
		try {
			verified = await verifyWebhookRequest(input.request, {
				forSubscription: async (id) => {
					const secrets = await Promise.all(
						rows
							.filter((row) => held(row)?.subscriptionId === id)
							.map((row) => webhook.open(serverId, held(row)!.secret)),
					)
					return secrets.length > 0 ? secrets : undefined
				},
				pending: async () => {
					const pending = await this.host.storage.list<string>({
						prefix: eventWebhookPendingPrefix(serverId),
					})
					return await Promise.all(
						[...pending.values()].map((sealed) =>
							webhook.open(serverId, sealed),
						),
					)
				},
			})
		} catch (error) {
			console.warn('mcp-event-webhook-verify-failed', error)
			return new Response(null, { status: 400 })
		}
		if (verified.kind === 'rejected') {
			if (verified.response.status === 401) {
				recordMcpClientEvent(this.host.env, {
					kind: 'event_webhook_signature_failed',
				})
			}
			return verified.response
		}
		if (verified.kind === 'verification') return verified.response
		const matching = rows.filter(
			(row) => held(row)?.subscriptionId === verified.subscriptionId,
		)
		if (verified.kind === 'terminated') {
			// The server dropped the subscription; polling takes over.
			for (const row of matching) row.webhook = 'refused'
			await this.host.storage.put(key, rows)
			await this.host.rearmAlarm()
			return new Response(null, { status: 204 })
		}
		if (verified.kind === 'gap') {
			for (const row of matching) {
				row.gap = true
				if (verified.cursor !== null) row.cursor = verified.cursor
			}
			recordMcpClientEvent(this.host.env, { kind: 'event_gap' })
			await this.host.storage.put(key, rows)
			return new Response(null, { status: 204 })
		}
		const delivery = this.host.delivery
		if (!delivery) return new Response(null, { status: 503 })
		const event = verified.event
		const name =
			this.host.servers().find((server) => server.id === serverId)?.name ??
			serverId
		for (const row of matching) {
			const cursor = event.cursor ?? row.cursor
			const ok = await delivery
				.invoke({
					packageId: row.packageId,
					topic: mcpPackageTopics.event,
					idempotencyKey: `mcp-server:${mcpPackageTopics.event}:${serverId}:${event.eventId}:${row.packageId}`,
					payload: {
						event: mcpPackageTopics.event,
						event_id: event.eventId,
						server: { id: serverId, name },
						name: event.name,
						data: event.data ?? null,
						cursor,
						gap: row.gap,
						observed_at: event.timestamp ?? new Date(this.now()).toISOString(),
					},
				})
				.catch((error: unknown) => {
					console.warn('mcp-package-delivery-failed', error)
					return false
				})
			// Not delivered: the server retries, and the key drops repeats.
			if (!ok) return new Response(null, { status: 503 })
			row.cursor = cursor
			row.gap = false
			recordMcpClientEvent(this.host.env, { kind: 'event_delivery' })
		}
		await this.host.storage.put(key, rows)
		return new Response(null, { status: 204 })
	}

	/**
	 * Called when a snapshot is read. Package watchers are not re-read
	 * here: saving a package or changing a server's usage does that, so a
	 * snapshot never loads the package runtime.
	 */
	async onSnapshot(
		connections: Array<{ serverId: string; connection: McpFeatureConnection }>,
	) {
		for (const { serverId, connection } of connections) {
			await this.compareOnWake(serverId, connection)
		}
	}
}
