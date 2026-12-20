import type {
	StatusIncidentReference,
	StatusIncidentWindow,
} from '@kody-internal/shared/status-incident-window.ts'
import { DurableObject } from 'cloudflare:workers'
import type { AttachedStatusIncident } from '@kody-internal/shared/status-manual-incident.ts'
import {
	incidentMinutesForDay,
	uptimeWindowDays,
	type IncidentSpan,
} from './day-bars.ts'
import {
	dailyFailedAfterIncidentDelete,
	dailyFailedIncrement,
	daysFromFirstSample,
	daysToClearNonIncidentFailures,
	nonIncidentFailuresRetiredMetaKey,
	utcDaysInSpan,
} from './incident-rollups.ts'
import {
	describeStatusEmail,
	defaultDailyEmailLimit,
	reminderIntervalMs,
	type OpenIncidentSummary,
} from './email-policy.ts'
import {
	deliverOpsChannel,
	type OpsPage,
	type OpsPagingEnv,
} from './ops-paging.ts'
import { OpsOutbox } from './ops-outbox.ts'
import {
	OpsSubscriptions,
	type OpsSubscriptionChange,
} from './ops-subscriptions.ts'
import {
	ManualIncidents,
	type ManualIncidentAction,
	type ManualIncidentResult,
} from './manual-incidents.ts'
import {
	composeGrokBotWakePrompt,
	decideGrokBotWake,
	defaultGrokBotWakeDailyLimit,
	sendGrokBotWake,
	type WakeIncident,
} from './grok-bot-wake.ts'
import {
	applyProbeResult,
	initialComponentProbeState,
	type ComponentProbeState,
} from './incidents.ts'
import {
	buildStatusIncidentOpenedPayload,
	buildStatusIncidentResolvedPayload,
	notifyStatusIncidentEvent,
	type StatusIncidentEventPayload,
} from './incident-events.ts'
import {
	addIncidentRetrospectiveColumnSql,
	incidentRowToView,
	incidentsTableHasRetrospectiveColumn,
	selectIncidentByIdSql,
	serializeIncidentRetrospective,
	updateIncidentRetrospectiveSql,
	type IncidentRetrospective,
	type IncidentRow,
} from './retrospective.ts'
import {
	publicAuditDbRetiredMetaKey,
	retirePublicAuditDbData,
} from './retire-public-audit-db.ts'
import {
	applyExecuteHealthTick,
	deriveExecuteHealthView,
	mergeExecuteLastSuccess,
	readExecuteHealthSyntheticResult,
	resolvePublicExecuteLastSuccess,
	type ExecuteHealthCoordinatorState,
} from './execute-health.ts'
import {
	fetchExecuteEvidenceLastSuccessAt,
	jobsProbeOrigin,
	runAllProbes,
} from './probes.ts'
import {
	fetchRelevantProviderIncidents,
	parseProviderIncidentCache,
	serializeProviderIncidentCache,
	type ProviderIncident,
} from './provider-incidents.ts'
import {
	isStatusComponentId,
	statusComponents,
	statusComponentName,
	type ComponentDayStat,
	type ComponentSnapshot,
	type ComponentStatus,
	type IncidentView,
	type ProbeOutcome,
	type StatusComponentId,
	type StatusSnapshot,
} from './status-types.ts'

const lastProbeScheduleMetaKey = 'last_applied_probe_schedule'
const providerIncidentsMetaKey = 'provider_incidents_cache'
const productionCommitMetaKey = 'production_commit_sha'
const runtimeCommitMetaKey = 'runtime_commit_sha'
const jobsCommitMetaKey = 'jobs_commit_sha'
const executeLastSuccessMetaKey = 'execute_health_last_success_at'
const executeLastKnownLiveSuccessMetaKey =
	'execute_health_last_known_live_success_at'
const executeLastSyntheticAttemptMetaKey =
	'execute_health_last_synthetic_attempt_at'
const executeLastSyntheticSuccessMetaKey =
	'execute_health_last_synthetic_success_at'
const executeLastSyntheticErrorMetaKey = 'execute_health_last_synthetic_error'

export type StatusWorkerEnv = OpsPagingEnv & {
	STATUS_STORE: DurableObjectNamespace<StatusStore>
	JOBS?: Fetcher
	/** Non-public fallback origin for jobs probes when JOBS is unset. */
	JOBS_ORIGIN?: string
	PACKAGE_APP_ORIGIN: string
	STATUS_PACKAGE_EXECUTE_API_ORIGIN?: string
	STATUS_PACKAGE_EXECUTE_CANARY_EXPORT?: string
	STATUS_PACKAGE_EXECUTE_CANARY_TOKEN?: string
	STATUS_PACKAGE_CANARY_CREDENTIAL?: string
	STATUS_PAGE_URL: string
	STATUS_ALERT_DAILY_LIMIT?: string
	BUILD_COMMIT?: string
	STATUS_SENTRY_WEBHOOK_SECRET?: string
	/**
	 * Shared bearer with the main worker `STATUS_INCIDENT_EVENT_SECRET`.
	 * When unset, incident emit is skipped and sweep polling remains the
	 * ingest backstop.
	 */
	STATUS_INCIDENT_EVENT_SECRET?: string
	/** Worker secret: Grok Bot wake webhook URL (full HTTPS URL). */
	STATUS_GROK_BOT_WAKE_URL?: string
	/** Worker secret: bearer sent as `Authorization` on the wake POST. */
	STATUS_GROK_BOT_WAKE_TOKEN?: string
	STATUS_GROK_BOT_ID?: string
	STATUS_GROK_BOT_NAME?: string
	STATUS_GROK_BOT_WAKE_DAILY_LIMIT?: string
}

const sampleRetentionMs = 25 * 60 * 60 * 1000
const dailyStatRetentionDays = 92
const incidentRetentionMs = 90 * 24 * 60 * 60 * 1000
const recentIncidentLimit = 20

type ExcludedDay = { day: string; total: number; failed: number }
type ProbeExclusion = {
	component: string
	counts: string
}

function excludedFailuresByDay(
	exclusions: ReadonlyArray<Pick<ProbeExclusion, 'counts'>>,
) {
	const failures = new Map<string, number>()
	for (const exclusion of exclusions) {
		for (const { day, failed } of JSON.parse(
			exclusion.counts,
		) as Array<ExcludedDay>) {
			failures.set(day, (failures.get(day) ?? 0) + failed)
		}
	}
	return failures
}

function toDay(epochMs: number): string {
	return new Date(epochMs).toISOString().slice(0, 10)
}

export class StatusStore extends DurableObject<StatusWorkerEnv> {
	private readonly pendingProbes = new Map<number, Promise<void>>()
	private readonly opsOutbox: OpsOutbox
	private readonly opsSubscriptions: OpsSubscriptions
	private readonly manualIncidents: ManualIncidents

	constructor(ctx: DurableObjectState, env: StatusWorkerEnv) {
		super(ctx, env)
		this.opsOutbox = new OpsOutbox(ctx.storage.sql)
		this.opsSubscriptions = new OpsSubscriptions(ctx.storage)
		this.manualIncidents = new ManualIncidents(ctx.storage)
		this.ctx.blockConcurrencyWhile(async () => {
			this.initializeSchema()
		})
	}

	private initializeSchema() {
		this.opsOutbox.initialize()
		this.opsSubscriptions.initialize()
		this.manualIncidents.initialize()
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS samples (
				component TEXT NOT NULL,
				checked_at INTEGER NOT NULL,
				ok INTEGER NOT NULL,
				latency_ms INTEGER,
				detail TEXT,
				uptime_failed INTEGER
			)
		`)
		this.ensureSampleUptimeColumn()
		this.ctx.storage.sql.exec(
			`CREATE INDEX IF NOT EXISTS idx_samples_component_time
			ON samples(component, checked_at DESC)`,
		)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS daily_stats (
				component TEXT NOT NULL,
				day TEXT NOT NULL,
				total INTEGER NOT NULL,
				failed INTEGER NOT NULL,
				PRIMARY KEY (component, day)
			)
		`)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS package_canary_attempts (
				nonce TEXT PRIMARY KEY,
				expires_at INTEGER NOT NULL,
				verified INTEGER NOT NULL DEFAULT 0
			)
		`)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS component_state (
				component TEXT PRIMARY KEY,
				status TEXT NOT NULL,
				consecutive_failures INTEGER NOT NULL,
				consecutive_successes INTEGER NOT NULL
			)
		`)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS incidents (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				component TEXT NOT NULL,
				started_at INTEGER NOT NULL,
				resolved_at INTEGER,
				detail TEXT,
				retrospective TEXT
			)
		`)
		this.ensureIncidentRetrospectiveColumn()
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS incident_daily_failures (
				incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
				day TEXT NOT NULL,
				failed INTEGER NOT NULL,
				PRIMARY KEY (incident_id, day)
			)
		`)
		this.ctx.storage.sql
			.exec(`CREATE TABLE IF NOT EXISTS probe_incident_exclusions (
			incident_id INTEGER PRIMARY KEY, component TEXT NOT NULL, reason TEXT NOT NULL,
			excluded_at INTEGER NOT NULL, actor TEXT NOT NULL, counts TEXT NOT NULL
		)`)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS notifications (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				kind TEXT NOT NULL,
				sent_at INTEGER NOT NULL,
				day TEXT NOT NULL,
				subject TEXT NOT NULL,
				delivered INTEGER NOT NULL
			)
		`)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS bot_wakes (
				id INTEGER PRIMARY KEY AUTOINCREMENT,
				kind TEXT NOT NULL,
				sent_at INTEGER NOT NULL,
				day TEXT NOT NULL,
				incident_ids TEXT NOT NULL
			)
		`)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS bot_wake_incidents (
				incident_id INTEGER PRIMARY KEY,
				opened_wake_at INTEGER NOT NULL,
				all_clear_wake_at INTEGER
			)
		`)
		this.ctx.storage.sql.exec(`
			CREATE TABLE IF NOT EXISTS meta (
				key TEXT PRIMARY KEY,
				value TEXT NOT NULL
			)
		`)
		this.maybeResetUnverifiedPackageFailures()
		this.maybeRetirePublicAuditDb()
		this.maybeClearNonIncidentFailures()
	}

	private ensureIncidentRetrospectiveColumn() {
		const columns = this.ctx.storage.sql
			.exec<{ name: string }>(`PRAGMA table_info(incidents)`)
			.toArray()
		if (incidentsTableHasRetrospectiveColumn(columns)) return
		this.ctx.storage.sql.exec(addIncidentRetrospectiveColumnSql)
	}

	private ensureSampleUptimeColumn() {
		const sql = this.ctx.storage.sql
		const columns = sql
			.exec<{ name: string }>('PRAGMA table_info(samples)')
			.toArray()
		if (!columns.some(({ name }) => name === 'uptime_failed')) {
			sql.exec('ALTER TABLE samples ADD COLUMN uptime_failed INTEGER')
		}
	}

	private maybeResetUnverifiedPackageFailures() {
		const key = 'package_canary_verification_enabled'
		if (this.getMeta(key)) return
		this.ctx.storage.sql.exec(
			`UPDATE component_state SET consecutive_failures = 0
			WHERE component = 'package_execution' AND status = 'operational'`,
		)
		this.setMeta(key, '1')
	}

	private maybeRetirePublicAuditDb() {
		if (this.getMeta(publicAuditDbRetiredMetaKey) === '1') return
		retirePublicAuditDbData((query, ...bindings) => {
			this.ctx.storage.sql.exec(query, ...bindings)
		})
		this.setMeta(publicAuditDbRetiredMetaKey, '1')
		if (this.listOpenIncidents().length === 0) {
			this.setMeta('last_notified_state', 'ok')
		}
	}

	private maybeClearNonIncidentFailures() {
		if (this.getMeta(nonIncidentFailuresRetiredMetaKey) === '1') return
		const now = Date.now()
		const stats = this.ctx.storage.sql
			.exec<{ component: string; day: string; failed: number }>(
				`SELECT component, day, failed FROM daily_stats WHERE failed > 0`,
			)
			.toArray()
		const spansByComponent = this.loadIncidentSpans(0, now)
		for (const row of daysToClearNonIncidentFailures(
			stats,
			spansByComponent,
			now,
		)) {
			this.ctx.storage.sql.exec(
				`UPDATE daily_stats SET failed = 0 WHERE component = ? AND day = ?`,
				row.component,
				row.day,
			)
		}
		this.setMeta(nonIncidentFailuresRetiredMetaKey, '1')
	}

	private getMeta(key: string): string | null {
		const rows = this.ctx.storage.sql
			.exec<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, key)
			.toArray()
		return rows[0]?.value ?? null
	}

	private setMeta(key: string, value: string) {
		this.ctx.storage.sql.exec(
			`INSERT INTO meta (key, value) VALUES (?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
			key,
			value,
		)
	}

	private deleteMeta(key: string) {
		this.ctx.storage.sql.exec(`DELETE FROM meta WHERE key = ?`, key)
	}

	private readEpochMeta(key: string): number | null {
		const raw = this.getMeta(key)
		if (!raw) return null
		const value = Number(raw)
		return Number.isFinite(value) ? value : null
	}

	private readExecuteHealthState(
		lastSuccessAt: number | null,
	): ExecuteHealthCoordinatorState {
		const storedSuccessAt = this.readEpochMeta(executeLastSuccessMetaKey)
		return {
			lastSuccessAt: mergeExecuteLastSuccess(lastSuccessAt, storedSuccessAt),
			lastKnownLiveSuccessAt: this.readEpochMeta(
				executeLastKnownLiveSuccessMetaKey,
			),
			lastSyntheticAttemptAt: this.readEpochMeta(
				executeLastSyntheticAttemptMetaKey,
			),
			lastSyntheticSuccessAt: this.readEpochMeta(
				executeLastSyntheticSuccessMetaKey,
			),
			lastSyntheticError: this.getMeta(executeLastSyntheticErrorMetaKey),
			syntheticConfigured: Boolean(
				this.env.STATUS_INCIDENT_EVENT_SECRET?.trim(),
			),
		}
	}

	private rememberLiveExecuteSuccess(at: number) {
		const previous = this.readEpochMeta(executeLastKnownLiveSuccessMetaKey)
		if (previous === null || at > previous) {
			this.setMeta(executeLastKnownLiveSuccessMetaKey, String(at))
		}
	}

	private async refreshExecuteHealth(
		now: number,
		lastSuccessAt: number | null,
	) {
		const previous = this.readExecuteHealthState(lastSuccessAt)
		// Merge organic evidence before yielding, so a later snapshot or tick
		// can advance it while the synthetic request is running.
		if (previous.lastSuccessAt !== null) {
			this.setMeta(executeLastSuccessMetaKey, String(previous.lastSuccessAt))
		}
		const state = await applyExecuteHealthTick({
			now,
			...previous,
			runSynthetic: async () => {
				// Failed attempts also consume the hourly budget. Reserve it
				// before opening the input gate for the paid execute.
				this.setMeta(executeLastSyntheticAttemptMetaKey, String(now))
				try {
					return await this.runExecuteHealthSynthetic()
				} catch (error) {
					return {
						ok: false,
						error:
							error instanceof Error ? error.message.slice(0, 200) : 'error',
					}
				}
			},
		})
		// A tick that skipped the synthetic has no result to publish. An
		// older attempt may finish after another one has claimed the budget.
		if (
			state.lastSyntheticAttemptAt === previous.lastSyntheticAttemptAt ||
			this.readEpochMeta(executeLastSyntheticAttemptMetaKey) !== now
		)
			return
		if (state.lastSyntheticSuccessAt !== null) {
			this.setMeta(
				executeLastSyntheticSuccessMetaKey,
				String(state.lastSyntheticSuccessAt),
			)
		}
		if (state.lastSyntheticError) {
			this.setMeta(executeLastSyntheticErrorMetaKey, state.lastSyntheticError)
		} else {
			this.deleteMeta(executeLastSyntheticErrorMetaKey)
		}
	}

	private async runExecuteHealthSynthetic(): Promise<{
		ok: boolean
		error?: string | null
	}> {
		const secret = this.env.STATUS_INCIDENT_EVENT_SECRET?.trim()
		if (!secret) {
			return { ok: false, error: 'not-configured' }
		}
		const response = await fetch(
			`${this.env.PRIMARY_ORIGIN}/__maintenance/mcp-execute-health`,
			{
				method: 'POST',
				headers: {
					Authorization: `Bearer ${secret}`,
					'User-Agent': 'kody-status-prober',
				},
				redirect: 'manual',
				signal: AbortSignal.timeout(15_000),
			},
		)
		let body: { ok?: unknown; reason?: unknown; error?: unknown } | null = null
		try {
			body = (await response.json()) as {
				ok?: unknown
				reason?: unknown
				error?: unknown
			}
		} catch {
			body = null
		}
		const result = readExecuteHealthSyntheticResult({
			status: response.status,
			body,
		})
		if (!result.ok) {
			console.warn(
				'execute-health-synthetic-failed',
				result.error ?? `HTTP ${String(response.status)}`,
			)
		}
		return result
	}

	private loadComponentState(
		component: StatusComponentId,
	): ComponentProbeState {
		const rows = this.ctx.storage.sql
			.exec<{
				status: string
				consecutive_failures: number
				consecutive_successes: number
			}>(
				`SELECT status, consecutive_failures, consecutive_successes
				FROM component_state WHERE component = ?`,
				component,
			)
			.toArray()
		const row = rows[0]
		if (!row) return initialComponentProbeState
		return {
			status: row.status === 'down' ? 'down' : 'operational',
			consecutiveFailures: row.consecutive_failures,
			consecutiveSuccesses: row.consecutive_successes,
		}
	}

	private saveComponentState(
		component: StatusComponentId,
		state: ComponentProbeState,
	) {
		this.ctx.storage.sql.exec(
			`INSERT INTO component_state
			(component, status, consecutive_failures, consecutive_successes)
			VALUES (?, ?, ?, ?)
			ON CONFLICT(component) DO UPDATE SET
				status = excluded.status,
				consecutive_failures = excluded.consecutive_failures,
				consecutive_successes = excluded.consecutive_successes`,
			component,
			state.status,
			state.consecutiveFailures,
			state.consecutiveSuccesses,
		)
	}

	private recordOutcome(
		outcome: ProbeOutcome,
		now: number,
		events: Array<StatusIncidentEventPayload>,
	) {
		if (outcome.skip) return
		const verifiedOk = outcome.ok || outcome.verifiedSuccess === true
		const previous = this.loadComponentState(outcome.component)
		const masked = outcome.maskedByLiveEvidence === true
		const { state, transition } = masked
			? {
					state: {
						...previous,
						consecutiveFailures: 0,
						consecutiveSuccesses: 0,
					},
					transition: null,
				}
			: applyProbeResult(previous, verifiedOk)
		const uptimeFailed = dailyFailedIncrement(
			verifiedOk || masked,
			state.status,
		)
		this.ctx.storage.sql.exec(
			`INSERT INTO samples (component, checked_at, ok, latency_ms, detail, uptime_failed)
			VALUES (?, ?, ?, ?, ?, ?)`,
			outcome.component,
			now,
			outcome.ok ? 1 : 0,
			outcome.latencyMs,
			outcome.detail,
			uptimeFailed,
		)
		this.saveComponentState(outcome.component, state)
		this.ctx.storage.sql.exec(
			`INSERT INTO daily_stats (component, day, total, failed)
			VALUES (?, ?, 1, ?)
			ON CONFLICT(component, day) DO UPDATE SET
				total = total + 1,
				failed = failed + excluded.failed`,
			outcome.component,
			toDay(now),
			uptimeFailed,
		)
		if (transition === 'opened') {
			this.ctx.storage.sql.exec(
				`INSERT INTO incidents (component, started_at, resolved_at, detail)
				VALUES (?, ?, NULL, ?)`,
				outcome.component,
				now,
				outcome.detail,
			)
			console.warn(
				'status-incident-opened',
				JSON.stringify({
					component: outcome.component,
					detail: outcome.detail,
				}),
			)
			events.push(
				buildStatusIncidentOpenedPayload({
					component: outcome.component,
					detail: outcome.detail,
					startedAt: now,
					statusUrl: this.env.STATUS_PAGE_URL,
				}),
			)
			this.enqueueProbePage(outcome.component, now, 'incident_opened')
		}
		if (uptimeFailed) {
			this.ctx.storage.sql.exec(
				`INSERT INTO incident_daily_failures (incident_id, day, failed)
				SELECT id, ?, 1 FROM incidents
				WHERE component = ? AND resolved_at IS NULL AND (
					? OR EXISTS (SELECT 1 FROM incident_daily_failures WHERE incident_id = incidents.id)
				)
				ON CONFLICT(incident_id, day) DO UPDATE SET failed = failed + 1`,
				toDay(now),
				outcome.component,
				transition === 'opened' ? 1 : 0,
			)
		}
		if (transition === 'resolved') {
			const open = this.loadOpenIncident(outcome.component)
			this.ctx.storage.sql.exec(
				`UPDATE incidents SET resolved_at = ?
				WHERE component = ? AND resolved_at IS NULL`,
				now,
				outcome.component,
			)
			console.info(
				'status-incident-resolved',
				JSON.stringify({ component: outcome.component }),
			)
			if (open) {
				events.push(
					buildStatusIncidentResolvedPayload({
						component: outcome.component,
						detail: open.detail,
						startedAt: open.startedAt,
						resolvedAt: now,
						statusUrl: this.env.STATUS_PAGE_URL,
					}),
				)
				this.enqueueProbePage(
					outcome.component,
					open.startedAt,
					'incident_resolved',
				)
			}
		}
	}

	private enqueueProbePage(
		component: StatusComponentId,
		startedAt: number,
		kind: 'incident_opened' | 'incident_resolved',
	) {
		const opened = kind === 'incident_opened'
		const label = statusComponentName(component)
		this.enqueueOpsPage({
			id: `probe:${component}:${startedAt}:${kind}`,
			...(opened
				? {}
				: { openedPageId: `probe:${component}:${startedAt}:incident_opened` }),
			kind,
			title: opened
				? `[kody status] Incident: ${label}`
				: `[kody status] Resolved: ${label}`,
			body: opened
				? `${label} is experiencing an outage.`
				: `${label} has recovered.`,
			url: this.env.STATUS_PAGE_URL,
			severity: opened ? 'critical' : 'info',
		})
	}

	private opsEmailLimit() {
		const configured = Number(this.env.STATUS_ALERT_DAILY_LIMIT)
		return Number.isSafeInteger(configured) && configured > 0
			? configured
			: defaultDailyEmailLimit
	}

	private enqueueOpsPage(page: OpsPage) {
		this.opsOutbox.enqueue(page, Date.now(), this.opsEmailLimit())
	}

	async pageOps(page: OpsPage) {
		this.enqueueOpsPage(page)
		this.ctx.waitUntil(this.deliverOpsPages())
	}

	private deliverOpsPages() {
		return this.opsOutbox.drain(Date.now(), (channel, page) =>
			deliverOpsChannel({
				channel,
				page,
				env: this.env,
				getSubscriptions: () => this.opsSubscriptions.list(),
				removeSubscription: (endpoint) =>
					this.opsSubscriptions.remove(endpoint),
			}),
		)
	}

	async updateOpsSubscription(change: OpsSubscriptionChange) {
		return this.opsSubscriptions.change(change, Date.now())
	}

	async changeManualIncident(
		action: ManualIncidentAction,
	): Promise<ManualIncidentResult> {
		const result = this.ctx.storage.transactionSync(() => {
			if (action.action === 'exclude')
				return this.excludeProbeIncident(action, Date.now())
			if (action.action === 'attach' && this.attachmentHasProbeData(action)) {
				return { ok: false, error: 'conflict' } as const
			}
			const result = this.manualIncidents.change(action, Date.now())
			const incident = result.ok ? result.incidents[0] : null
			if (
				incident &&
				(action.action === 'create' || action.action === 'resolve')
			) {
				const opened = action.action === 'create'
				const url = new URL(this.env.STATUS_PAGE_URL)
				url.hash = `manual-incident-${incident.id}`
				this.enqueueOpsPage({
					id: `manual:${incident.id}:${action.action}`,
					...(opened ? {} : { openedPageId: `manual:${incident.id}:create` }),
					kind: opened ? 'incident_opened' : 'incident_resolved',
					title: `[kody status] ${opened ? 'Incident' : 'Resolved'}: ${incident.title}`,
					body: opened
						? incident.bodyMarkdown.slice(0, 1000)
						: `${incident.title} has been resolved.`,
					...(opened && incident.bodyMarkdown.length > 1000
						? { emailBodyMarkdown: incident.bodyMarkdown }
						: {}),
					url: url.href,
					severity: !opened
						? 'info'
						: incident.impact === 'major_outage'
							? 'critical'
							: 'warning',
				})
			}
			return result
		})
		if (
			result.ok &&
			(action.action === 'create' || action.action === 'resolve')
		) {
			this.ctx.waitUntil(this.deliverOpsPages())
		}
		return result
	}

	private attachmentHasProbeData(
		action: Extract<ManualIncidentAction, { action: 'attach' }>,
	) {
		return action.windows.some(
			({ startedAt, resolvedAt }) =>
				this.ctx.storage.sql
					.exec(
						`SELECT 1 FROM daily_stats WHERE component = ? AND day BETWEEN ? AND ? AND total > 0 LIMIT 1`,
						action.component,
						toDay(Date.parse(startedAt)),
						toDay(Date.parse(resolvedAt) - 1),
					)
					.toArray().length > 0,
		)
	}

	private excludeProbeIncident(
		action: Extract<ManualIncidentAction, { action: 'exclude' }>,
		now: number,
	): ManualIncidentResult {
		const sql = this.ctx.storage.sql
		const incident = sql
			.exec<IncidentRow>(selectIncidentByIdSql, action.id)
			.toArray()[0]
		if (!incident) return { ok: false, error: 'not-found' } as const
		if (
			incident.resolved_at === null ||
			sql
				.exec(
					`SELECT 1 FROM probe_incident_exclusions WHERE incident_id = ?`,
					action.id,
				)
				.toArray().length > 0
		)
			return { ok: false, error: 'conflict' } as const
		if (incident.started_at < now - sampleRetentionMs) {
			return { ok: false, error: 'samples-unavailable' } as const
		}
		const counts = sql
			.exec<ExcludedDay>(
				`SELECT strftime('%Y-%m-%d', checked_at / 1000, 'unixepoch') AS day,
			        COUNT(*) AS total, SUM(COALESCE(uptime_failed, 1 - ok)) AS failed
			   FROM samples WHERE component = ? AND checked_at >= ? AND checked_at < ?
			   GROUP BY day ORDER BY day`,
				incident.component,
				incident.started_at,
				incident.resolved_at,
			)
			.toArray()
		const dailyStats = sql
			.exec<ExcludedDay>(
				`SELECT day, total, failed FROM daily_stats WHERE component = ? AND day BETWEEN ? AND ?`,
				incident.component,
				toDay(incident.started_at),
				toDay(incident.resolved_at),
			)
			.toArray()
		const dailyByDate = new Map(dailyStats.map((day) => [day.day, day]))
		const priorFailures = excludedFailuresByDay(
			sql
				.exec<Pick<ProbeExclusion, 'counts'>>(
					`SELECT counts FROM probe_incident_exclusions WHERE component = ?`,
					incident.component,
				)
				.toArray(),
		)
		if (
			!counts.some((day) => day.failed > 0) ||
			counts.some((day) => {
				const rollup = dailyByDate.get(day.day)
				return (
					!rollup ||
					day.total > rollup.total ||
					day.failed > rollup.failed - (priorFailures.get(day.day) ?? 0)
				)
			})
		)
			return { ok: false, error: 'samples-unavailable' } as const
		sql.exec(
			`INSERT INTO probe_incident_exclusions (incident_id, component, reason, excluded_at, actor, counts)
			 VALUES (?, ?, ?, ?, ?, ?)`,
			action.id,
			incident.component,
			action.reason,
			now,
			action.actor,
			JSON.stringify(counts),
		)
		return { ok: true, incidents: [], excludedAttempts: counts }
	}

	private loadOpenIncident(component: StatusComponentId) {
		const row = this.ctx.storage.sql
			.exec<{ started_at: number; detail: string | null }>(
				`SELECT started_at, detail FROM incidents
				WHERE component = ? AND resolved_at IS NULL`,
				component,
			)
			.toArray()[0]
		if (!row) return null
		return { startedAt: row.started_at, detail: row.detail }
	}

	private enqueueIncidentEvent(payload: StatusIncidentEventPayload) {
		this.ctx.waitUntil(
			notifyStatusIncidentEvent({
				primaryOrigin: this.env.PRIMARY_ORIGIN,
				secret: this.env.STATUS_INCIDENT_EVENT_SECRET,
				payload,
			}).then((result) => {
				if (!result.ok) {
					console.warn(
						'status-incident-event-failed',
						JSON.stringify({
							event: payload.event,
							component: payload.incident.component,
							error: result.error,
						}),
					)
				}
			}),
		)
	}

	private listOpenIncidents(): Array<OpenIncidentSummary> {
		// Rows for retired component ids stay in SQLite; they must not page.
		return this.ctx.storage.sql
			.exec<{ component: string; started_at: number; detail: string | null }>(
				`SELECT component, started_at, detail FROM incidents
				WHERE resolved_at IS NULL ORDER BY started_at ASC`,
			)
			.toArray()
			.flatMap((row) => {
				if (!isStatusComponentId(row.component)) return []
				return [
					{
						component: row.component,
						startedAt: row.started_at,
						detail: row.detail,
					},
				]
			})
	}

	private listOpenWakeIncidents(): Array<WakeIncident> {
		return this.ctx.storage.sql
			.exec<{
				id: number
				component: string
				started_at: number
				detail: string | null
			}>(
				`SELECT id, component, started_at, detail FROM incidents
				WHERE resolved_at IS NULL ORDER BY started_at ASC, id ASC`,
			)
			.toArray()
			.flatMap((row) => {
				if (!isStatusComponentId(row.component)) return []
				return [
					{
						id: row.id,
						component: row.component,
						startedAt: row.started_at,
						detail: row.detail,
					},
				]
			})
	}

	/**
	 * Decides and records at most one Grok Bot wake per probe tick. The record
	 * is written before the POST so a slow or failed webhook never resends for
	 * the same incident ids; the POST itself runs in `waitUntil` so it never
	 * stalls probes or the alert email.
	 */
	private maybeWakeGrokBot(now: number) {
		const openIncidents = this.listOpenWakeIncidents()
		const wokenIncidentIds = new Set(
			this.ctx.storage.sql
				.exec<{ incident_id: number }>(
					`SELECT incident_id FROM bot_wake_incidents`,
				)
				.toArray()
				.map((row) => row.incident_id),
		)
		const pendingAllClear = this.ctx.storage.sql
			.exec<{
				id: number
				component: string
				started_at: number
				resolved_at: number | null
				detail: string | null
			}>(
				`SELECT i.id, i.component, i.started_at, i.resolved_at, i.detail
				FROM bot_wake_incidents w JOIN incidents i ON i.id = w.incident_id
				WHERE w.all_clear_wake_at IS NULL AND i.resolved_at IS NOT NULL
				ORDER BY i.started_at ASC, i.id ASC`,
			)
			.toArray()
			.flatMap((row): Array<WakeIncident> => {
				if (!isStatusComponentId(row.component)) return []
				return [
					{
						id: row.id,
						component: row.component,
						startedAt: row.started_at,
						resolvedAt: row.resolved_at,
						detail: row.detail,
					},
				]
			})
		const day = toDay(now)
		const wakesSentToday =
			this.ctx.storage.sql
				.exec<{ count: number }>(
					`SELECT COUNT(*) AS count FROM bot_wakes WHERE day = ?`,
					day,
				)
				.toArray()[0]?.count ?? 0
		const dailyLimitRaw = Number(this.env.STATUS_GROK_BOT_WAKE_DAILY_LIMIT)
		const dailyLimit =
			Number.isInteger(dailyLimitRaw) && dailyLimitRaw > 0
				? dailyLimitRaw
				: defaultGrokBotWakeDailyLimit
		const decision = decideGrokBotWake({
			openIncidents,
			wokenIncidentIds,
			pendingAllClear,
			wakesSentToday,
			dailyLimit,
		})
		if (!decision) {
			if (wakesSentToday >= dailyLimit) {
				const fresh = openIncidents.some(
					(incident) => !wokenIncidentIds.has(incident.id),
				)
				if (fresh) {
					console.warn(
						'status-grok-bot-wake-capped',
						JSON.stringify({ wakesSentToday, dailyLimit }),
					)
				}
			}
			return
		}
		const incidentIds = decision.incidents.map((incident) => incident.id)
		this.ctx.storage.transactionSync(() => {
			this.ctx.storage.sql.exec(
				`INSERT INTO bot_wakes (kind, sent_at, day, incident_ids)
				VALUES (?, ?, ?, ?)`,
				decision.kind,
				now,
				day,
				JSON.stringify(incidentIds),
			)
			for (const id of incidentIds) {
				if (decision.kind === 'opened') {
					this.ctx.storage.sql.exec(
						`INSERT OR IGNORE INTO bot_wake_incidents (incident_id, opened_wake_at)
						VALUES (?, ?)`,
						id,
						now,
					)
				} else {
					this.ctx.storage.sql.exec(
						`UPDATE bot_wake_incidents SET all_clear_wake_at = ?
						WHERE incident_id = ?`,
						now,
						id,
					)
				}
			}
		})
		const prompt = composeGrokBotWakePrompt({
			decision,
			openIncidents,
			statusPageUrl: this.env.STATUS_PAGE_URL,
			now,
		})
		this.ctx.waitUntil(
			sendGrokBotWake({
				url: this.env.STATUS_GROK_BOT_WAKE_URL,
				token: this.env.STATUS_GROK_BOT_WAKE_TOKEN,
				botId: this.env.STATUS_GROK_BOT_ID,
				botName: this.env.STATUS_GROK_BOT_NAME,
				prompt,
			}).then((result) => {
				const summary = { kind: decision.kind, incidentIds }
				if (!result.ok) {
					console.warn(
						'status-grok-bot-wake-failed',
						JSON.stringify({ ...summary, error: result.error }),
					)
				} else if (result.skipped) {
					console.warn(
						'status-grok-bot-wake-skipped',
						JSON.stringify({ ...summary, reason: result.reason }),
					)
				} else {
					console.info('status-grok-bot-wake-sent', JSON.stringify(summary))
				}
			}),
		)
	}

	private maybeEnqueueReminder(now: number) {
		const openIncidents = this.listOpenIncidents()
		if (!openIncidents.length) return
		const lastEmail = this.opsOutbox.lastIncidentEmailAt()
		const latest = Math.max(
			lastEmail ?? 0,
			...openIncidents.map((incident) => incident.startedAt),
		)
		if (now - latest < reminderIntervalMs) return
		const content = describeStatusEmail({
			kind: 'daily_reminder',
			openIncidents,
			now,
			providerIncidents: this.readProviderIncidents(now),
		})
		this.opsOutbox.enqueue(
			{
				id: `reminder:${toDay(now)}`,
				kind: 'incident_reminder',
				title: content.subject,
				body: content.bodyMarkdown,
				url: this.env.STATUS_PAGE_URL,
				severity: 'warning',
			},
			now,
			this.opsEmailLimit(),
			['email'],
		)
	}

	private prune(now: number) {
		this.opsOutbox.prune(now)
		this.opsSubscriptions.prune(now)
		this.manualIncidents.prune(now - incidentRetentionMs)
		this.ctx.storage.sql.exec(
			`DELETE FROM samples WHERE checked_at < ?`,
			now - sampleRetentionMs,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM package_canary_attempts WHERE expires_at < ?`,
			now,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM daily_stats WHERE day < ?`,
			toDay(now - dailyStatRetentionDays * 24 * 60 * 60 * 1000),
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM incidents WHERE resolved_at IS NOT NULL AND resolved_at < ?`,
			now - incidentRetentionMs,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM notifications WHERE sent_at < ?`,
			now - incidentRetentionMs,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM bot_wakes WHERE sent_at < ?`,
			now - incidentRetentionMs,
		)
		this.ctx.storage.sql.exec(
			`DELETE FROM bot_wake_incidents WHERE opened_wake_at < ?
			AND incident_id NOT IN (SELECT id FROM incidents WHERE resolved_at IS NULL)`,
			now - incidentRetentionMs,
		)
	}

	private readProviderIncidents(now: number): Array<ProviderIncident> | null {
		return parseProviderIncidentCache(
			this.getMeta(providerIncidentsMetaKey),
			now,
		)
	}

	private async refreshProviderIncidents(now: number, scheduledTime: number) {
		const result = await fetchRelevantProviderIncidents()
		if (this.readEpochMeta(lastProbeScheduleMetaKey) !== scheduledTime) return
		if (!result.ok) {
			// Keep any still-fresh cache so a hammered Statuspage API does not
			// blank the section mid-incident. Stale entries age out via
			// parseProviderIncidentCache.
			return
		}
		this.setMeta(
			providerIncidentsMetaKey,
			serializeProviderIncidentCache({
				fetchedAt: now,
				incidents: result.incidents,
			}),
		)
	}

	async recordPackageCanaryVerification(nonce: string): Promise<void> {
		this.ctx.storage.sql.exec(
			`UPDATE package_canary_attempts SET verified = 1
			WHERE nonce = ? AND expires_at >= ?`,
			nonce,
			Date.now(),
		)
	}

	private alreadyAppliedProbe(scheduledTime: number) {
		const latest = this.readEpochMeta(lastProbeScheduleMetaKey)
		return latest !== null && latest >= scheduledTime
	}

	async runProbes(scheduledTime = Date.now()): Promise<void> {
		const pending = this.pendingProbes.get(scheduledTime)
		if (pending) return pending
		if (this.alreadyAppliedProbe(scheduledTime)) return
		const run = this.runProbeTick(scheduledTime)
		this.pendingProbes.set(scheduledTime, run)
		try {
			await run
		} finally {
			this.pendingProbes.delete(scheduledTime)
		}
	}

	private async runProbeTick(scheduledTime: number) {
		const sql = this.ctx.storage.sql
		const jobsFetcher = this.env.JOBS
			? (this.env.JOBS.fetch.bind(this.env.JOBS) as typeof fetch)
			: undefined
		const {
			outcomes,
			productionCommitSha,
			runtimeCommitSha,
			jobsCommitSha,
			executeLastSuccessAt,
			executeLastSuccessIsLive,
		} = await runAllProbes({
			primaryOrigin: this.env.PRIMARY_ORIGIN,
			packageAppOrigin: this.env.PACKAGE_APP_ORIGIN,
			jobsOrigin: this.env.JOBS_ORIGIN ?? jobsProbeOrigin,
			jobsFetcher,
			packageExecution: {
				apiOrigin:
					this.env.STATUS_PACKAGE_EXECUTE_API_ORIGIN ??
					'https://api.kody.codes',
				statusUrl: this.env.STATUS_PAGE_URL,
				token: this.env.STATUS_PACKAGE_EXECUTE_CANARY_TOKEN,
				credential: this.env.STATUS_PACKAGE_CANARY_CREDENTIAL,
				packageExport: this.env.STATUS_PACKAGE_EXECUTE_CANARY_EXPORT,
				evidenceSecret: this.env.STATUS_INCIDENT_EVENT_SECRET,
				verification: {
					begin: (nonce, expiresAt) => {
						sql.exec(
							'INSERT INTO package_canary_attempts (nonce, expires_at) VALUES (?, ?)',
							nonce,
							expiresAt,
						)
					},
					succeeded: (nonce) =>
						sql
							.exec(
								'SELECT 1 FROM package_canary_attempts WHERE nonce = ? AND verified = 1',
								nonce,
							)
							.toArray().length > 0,
					end: (nonce) => {
						sql.exec(
							'DELETE FROM package_canary_attempts WHERE nonce = ?',
							nonce,
						)
					},
				},
			},
		})
		// The canary verifier must be able to enter this object during the
		// fetches above. A newer tick can finish in that window, too.
		if (this.alreadyAppliedProbe(scheduledTime)) return
		const now = Date.now()
		const events: Array<StatusIncidentEventPayload> = []
		this.ctx.storage.transactionSync(() => {
			if (productionCommitSha) {
				this.setMeta(productionCommitMetaKey, productionCommitSha)
			}
			if (runtimeCommitSha) {
				this.setMeta(runtimeCommitMetaKey, runtimeCommitSha)
			}
			if (jobsCommitSha) {
				this.setMeta(jobsCommitMetaKey, jobsCommitSha)
			}
			for (const outcome of outcomes) {
				this.recordOutcome(outcome, now, events)
			}
			this.setMeta(lastProbeScheduleMetaKey, String(scheduledTime))
		})
		for (const event of events) this.enqueueIncidentEvent(event)
		this.maybeWakeGrokBot(now)
		this.maybeEnqueueReminder(now)
		this.ctx.waitUntil(this.deliverOpsPages())
		if (executeLastSuccessAt !== null && executeLastSuccessIsLive) {
			this.rememberLiveExecuteSuccess(executeLastSuccessAt)
		}
		await this.refreshExecuteHealth(now, executeLastSuccessAt)
		if (this.readEpochMeta(lastProbeScheduleMetaKey) !== scheduledTime) return
		await this.refreshProviderIncidents(now, scheduledTime)
		this.prune(now)
	}

	async setIncidentRetrospective(
		id: number,
		retrospective: IncidentRetrospective,
	): Promise<
		| { ok: true; incident: IncidentView }
		| { ok: false; error: 'not-found' | 'not-resolved' }
	> {
		const existing = this.loadIncidentById(id)
		if (!existing) return { ok: false, error: 'not-found' }
		if (existing.resolvedAt === null)
			return { ok: false, error: 'not-resolved' }
		this.ctx.storage.sql.exec(
			updateIncidentRetrospectiveSql,
			serializeIncidentRetrospective(retrospective),
			id,
		)
		const updated = this.loadIncidentById(id)
		if (!updated) return { ok: false, error: 'not-found' }
		return { ok: true, incident: updated }
	}

	async deleteIncident(
		id: number,
	): Promise<
		| { ok: true; incident: IncidentView }
		| { ok: false; error: 'not-found' | 'not-resolved' | 'excluded' }
	> {
		const row = this.ctx.storage.sql
			.exec<IncidentRow>(selectIncidentByIdSql, id)
			.toArray()[0]
		const incident = row ? incidentRowToView(row) : null
		if (!row || !incident) return { ok: false, error: 'not-found' }
		if (row.resolved_at === null) return { ok: false, error: 'not-resolved' }
		if (
			this.ctx.storage.sql
				.exec(
					`SELECT 1 FROM probe_incident_exclusions WHERE incident_id = ?`,
					id,
				)
				.toArray().length > 0
		)
			return { ok: false, error: 'excluded' }
		const resolvedAt = row.resolved_at
		const now = Date.now()
		this.ctx.storage.transactionSync(() => {
			const retainedFailures = this.ctx.storage.sql
				.exec<{ day: string; failed: number }>(
					`SELECT day, failed FROM incident_daily_failures WHERE incident_id = ?`,
					id,
				)
				.toArray()
			this.ctx.storage.sql.exec(`DELETE FROM incidents WHERE id = ?`, id)
			const days = utcDaysInSpan(row.started_at, resolvedAt)
			const placeholders = days.map(() => '?').join(', ')
			const stats = this.ctx.storage.sql
				.exec<{ day: string; failed: number }>(
					`SELECT day, failed FROM daily_stats
					WHERE component = ? AND day IN (${placeholders})`,
					row.component,
					...days,
				)
				.toArray()
			const exclusions = excludedFailuresByDay(
				this.ctx.storage.sql
					.exec<Pick<ProbeExclusion, 'counts'>>(
						`SELECT counts FROM probe_incident_exclusions WHERE component = ?`,
						row.component,
					)
					.toArray(),
			)
			const deletedSpan = { startedAt: row.started_at, resolvedAt }
			const removedFailedSamplesByDay = retainedFailures.length
				? new Map(retainedFailures.map(({ day, failed }) => [day, failed]))
				: row.started_at >= now - sampleRetentionMs
					? this.countFailedSamplesByDay(row.component, deletedSpan)
					: null
			const remainingSpans =
				this.loadIncidentSpans(0, now, true).get(incident.component) ?? []
			for (const stat of dailyFailedAfterIncidentDelete({
				stats: stats.map(({ day, failed }) => ({
					day,
					failed: Math.max(0, failed - (exclusions.get(day) ?? 0)),
				})),
				deletedSpan,
				removedFailedSamplesByDay,
				remainingSpans,
				now,
			})) {
				this.ctx.storage.sql.exec(
					`UPDATE daily_stats SET failed = ? WHERE component = ? AND day = ?`,
					stat.failed + (exclusions.get(stat.day) ?? 0),
					row.component,
					stat.day,
				)
			}
		})
		console.info(
			'status-incident-deleted',
			JSON.stringify({ id, component: row.component }),
		)
		return { ok: true, incident }
	}

	private countFailedSamplesByDay(
		component: string,
		span: { startedAt: number; resolvedAt: number },
	): Map<string, number> {
		const byDay = new Map<string, number>()
		for (const sample of this.ctx.storage.sql
			.exec<{ checked_at: number }>(
				`SELECT checked_at FROM samples
				WHERE component = ? AND COALESCE(uptime_failed, 1 - ok) = 1
				AND checked_at >= ? AND checked_at < ?`,
				component,
				span.startedAt,
				span.resolvedAt,
			)
			.toArray()) {
			const day = toDay(sample.checked_at)
			byDay.set(day, (byDay.get(day) ?? 0) + 1)
		}
		return byDay
	}

	async getSnapshot(): Promise<StatusSnapshot> {
		const storedLastSuccessAt = this.readEpochMeta(executeLastSuccessMetaKey)
		const resolvedLastSuccess = await resolvePublicExecuteLastSuccess({
			now: Date.now(),
			storedLastSuccessAt,
			fetchLive: () =>
				fetchExecuteEvidenceLastSuccessAt({
					primaryOrigin: this.env.PRIMARY_ORIGIN,
					onLiveSuccess: (at) => this.rememberLiveExecuteSuccess(at),
				}),
			readStoredAfterFetch: () => this.readEpochMeta(executeLastSuccessMetaKey),
		})
		if (
			resolvedLastSuccess.persist &&
			resolvedLastSuccess.lastSuccessAt !== null
		) {
			this.setMeta(
				executeLastSuccessMetaKey,
				String(resolvedLastSuccess.lastSuccessAt),
			)
		}
		const now = Date.now()
		const windowStartMs = Date.parse(
			`${toDay(now - (uptimeWindowDays - 1) * 24 * 60 * 60 * 1000)}T00:00:00.000Z`,
		)
		const incidentSpans = this.loadIncidentSpans(windowStartMs, now, true)
		const attachedIncidents = this.manualIncidents.listAttachments()
		const exclusions = this.ctx.storage.sql
			.exec<ProbeExclusion>(
				`SELECT component, counts FROM probe_incident_exclusions
			 WHERE incident_id IN (SELECT id FROM incidents WHERE resolved_at >= ?)`,
				windowStartMs,
			)
			.toArray()
		const components = statusComponents.map((component) =>
			this.buildComponentSnapshot(
				component.id,
				component.name,
				now,
				incidentSpans.get(component.id) ?? [],
				attachedIncidents.filter((entry) => entry.component === component.id),
				exclusions.filter((entry) => entry.component === component.id),
			),
		)
		const manualIncidents = this.manualIncidents.list()
		const overallStatus: ComponentStatus =
			manualIncidents.some((incident) => incident.resolvedAt === null) ||
			components.some((component) => component.status === 'down')
				? 'down'
				: components.every((component) => component.status === 'unknown')
					? 'unknown'
					: 'operational'
		return {
			generatedAt: new Date(now).toISOString(),
			overallStatus,
			components,
			openIncidents: this.listIncidents('open'),
			recentIncidents: this.listIncidents('resolved'),
			manualIncidents,
			attachedIncidents,
			providerIncidents: this.readProviderIncidents(now),
			productionCommit: this.getMeta(productionCommitMetaKey),
			runtimeCommit: this.getMeta(runtimeCommitMetaKey),
			jobsCommit: this.getMeta(jobsCommitMetaKey),
			executeHealth: deriveExecuteHealthView({
				now,
				...this.readExecuteHealthState(resolvedLastSuccess.lastSuccessAt),
			}),
		}
	}

	private loadIncidentSpans(
		windowStartMs: number,
		now: number,
		omitExcluded = false,
	): Map<StatusComponentId, Array<IncidentSpan>> {
		const rows = this.ctx.storage.sql
			.exec<{
				component: string
				started_at: number
				resolved_at: number | null
			}>(
				`SELECT component, started_at, resolved_at FROM incidents
				WHERE started_at < ? AND (resolved_at IS NULL OR resolved_at >= ?)
					${omitExcluded ? 'AND id NOT IN (SELECT incident_id FROM probe_incident_exclusions)' : ''}`,
				now,
				windowStartMs,
			)
			.toArray()
		const byComponent = new Map<StatusComponentId, Array<IncidentSpan>>()
		for (const row of rows) {
			if (!isStatusComponentId(row.component)) continue
			const spans = byComponent.get(row.component) ?? []
			spans.push({
				startedAt: row.started_at,
				resolvedAt: row.resolved_at,
			})
			byComponent.set(row.component, spans)
		}
		return byComponent
	}

	private buildComponentSnapshot(
		id: StatusComponentId,
		name: string,
		now: number,
		spans: ReadonlyArray<IncidentSpan>,
		attachments: ReadonlyArray<AttachedStatusIncident>,
		exclusions: ReadonlyArray<ProbeExclusion>,
	): ComponentSnapshot {
		const stateRows = this.ctx.storage.sql
			.exec<{ status: string }>(
				`SELECT status FROM component_state WHERE component = ?`,
				id,
			)
			.toArray()
		const latestSample = this.ctx.storage.sql
			.exec<{ latency_ms: number | null }>(
				`SELECT latency_ms FROM samples WHERE component = ?
				ORDER BY checked_at DESC LIMIT 1`,
				id,
			)
			.toArray()[0]
		const status: ComponentStatus =
			stateRows.length === 0
				? 'unknown'
				: stateRows[0]?.status === 'down'
					? 'down'
					: 'operational'
		const statRows = this.ctx.storage.sql
			.exec<{ day: string; total: number; failed: number }>(
				`SELECT day, total, failed FROM daily_stats
				WHERE component = ? AND day >= ? ORDER BY day ASC`,
				id,
				toDay(now - (uptimeWindowDays - 1) * 24 * 60 * 60 * 1000),
			)
			.toArray()
		const statsByDay = new Map(statRows.map((row) => [row.day, row]))
		const excludedByDay = excludedFailuresByDay(exclusions)
		const declaredSpans = mergeIncidentWindows(
			attachments.flatMap((entry) => entry.windows),
		)
		const incidentSpans = [...spans, ...declaredSpans]
		const days: Array<ComponentDayStat> = []
		for (let offset = uptimeWindowDays - 1; offset >= 0; offset -= 1) {
			const day = toDay(now - offset * 24 * 60 * 60 * 1000)
			const stat = statsByDay.get(day)
			const excluded = excludedByDay.get(day) ?? 0
			const declaredOutageMinutes = incidentMinutesForDay(
				day,
				declaredSpans,
				now,
			)
			days.push({
				day,
				total: (stat?.total ?? 0) - excluded + declaredOutageMinutes,
				failed: (stat?.failed ?? 0) - excluded + declaredOutageMinutes,
				incidentMinutes: incidentMinutesForDay(day, incidentSpans, now),
				...(declaredOutageMinutes ? { declaredOutageMinutes } : {}),
			})
		}
		const visibleDays = daysFromFirstSample(days)
		const total = visibleDays.reduce((sum, day) => sum + day.total, 0)
		const failed = visibleDays.reduce((sum, day) => sum + day.failed, 0)
		const uptimePct = total === 0 ? null : ((total - failed) / total) * 100
		return {
			id,
			name,
			status,
			...(id === 'package_execution'
				? {
						description:
							this.env.STATUS_PACKAGE_EXECUTE_CANARY_TOKEN?.trim() &&
							this.env.STATUS_PACKAGE_CANARY_CREDENTIAL?.trim()
								? 'Runs a real package with a stored credential every minute.'
								: 'Package execution check is not configured.',
					}
				: {}),
			latencyMs: latestSample?.latency_ms ?? null,
			uptimePct,
			days: visibleDays,
		}
	}

	private listIncidents(kind: 'open' | 'resolved'): Array<IncidentView> {
		const where =
			kind === 'open' ? 'resolved_at IS NULL' : 'resolved_at IS NOT NULL'
		const order = kind === 'open' ? 'started_at ASC' : 'started_at DESC'
		return this.ctx.storage.sql
			.exec<IncidentRow & { excluded_reason: string | null }>(
				`SELECT id, component, started_at, resolved_at, detail, retrospective,
					(SELECT reason FROM probe_incident_exclusions WHERE incident_id = incidents.id) AS excluded_reason
				FROM incidents WHERE ${where} ORDER BY ${order} LIMIT ?`,
				recentIncidentLimit,
			)
			.toArray()
			.flatMap((row) => {
				const incident = incidentRowToView(row)
				if (!incident) return []
				return [
					row.excluded_reason
						? { ...incident, excludedReason: row.excluded_reason }
						: incident,
				]
			})
	}

	private loadIncidentById(id: number): IncidentView | null {
		const row = this.ctx.storage.sql
			.exec<IncidentRow>(selectIncidentByIdSql, id)
			.toArray()[0]
		if (!row) return null
		return incidentRowToView(row)
	}

	async getIncidentWindow(
		reference: StatusIncidentReference,
	): Promise<StatusIncidentWindow | null> {
		if (reference.kind === 'manual') {
			const incident = this.manualIncidents.get(reference.id)
			if (!incident) return null
			const { attachment, components, startedAt, resolvedAt } = incident
			const windows = attachment ? mergeIncidentWindows(attachment.windows) : []
			const first = windows[0]
			const last = windows.at(-1)
			return {
				...reference,
				startedAt: first ? new Date(first.startedAt).toISOString() : startedAt,
				resolvedAt: last ? new Date(last.resolvedAt).toISOString() : resolvedAt,
				components: attachment
					? [...new Set([...components, attachment.component])]
					: components,
			}
		}
		const incident = this.loadIncidentById(reference.id)
		return incident
			? {
					...reference,
					startedAt: incident.startedAt,
					resolvedAt: incident.resolvedAt,
					components: [incident.component],
				}
			: null
	}
}

function mergeIncidentWindows(
	windows: ReadonlyArray<{ startedAt: string; resolvedAt: string }>,
) {
	const ordered = windows
		.map((window) => ({
			startedAt: Date.parse(window.startedAt),
			resolvedAt: Date.parse(window.resolvedAt),
		}))
		.sort((a, b) => a.startedAt - b.startedAt)
	const merged: typeof ordered = []
	for (const span of ordered) {
		const last = merged.at(-1)
		if (last && span.startedAt <= last.resolvedAt) {
			last.resolvedAt = Math.max(last.resolvedAt, span.resolvedAt)
		} else merged.push(span)
	}
	return merged
}
