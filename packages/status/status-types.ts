/**
 * Shared types for the kody status worker: probe outcomes, per-component
 * state, and the snapshot shape the public page renders.
 */

import type { ExecuteHealthSnapshot } from './execute-health.ts'
import type { IncidentRetrospective } from './retrospective.ts'
import type { ProviderIncident } from './provider-incidents.ts'
import type {
	AttachedStatusIncident,
	ManualIncident,
} from '@kody-internal/shared/status-manual-incident.ts'

export type { ExecuteHealthSnapshot, ProviderIncident }

import type { StatusComponentId } from '@kody-internal/shared/status-components.ts'
export {
	statusComponents,
	statusComponentIds,
	isStatusComponentId,
	statusComponentName,
	type StatusComponentId,
} from '@kody-internal/shared/status-components.ts'

export type ProbeOutcome = {
	component: StatusComponentId
	ok: boolean
	latencyMs: number | null
	detail: string | null
	/** Independent success for this attempt despite a failed probe response. */
	verifiedSuccess?: boolean
	/** A live run contradicted this failure, without verifying the canary. */
	maskedByLiveEvidence?: boolean
	/**
	 * Origin-level `/health/components` failure (unreachable or non-JSON).
	 * Not per-component evidence — do not record a sample or move incident
	 * state. The App card already covers origin-down.
	 */
	skip?: boolean
}

export type ComponentStatus = 'operational' | 'down' | 'unknown'

export type IncidentView = {
	id: number
	component: StatusComponentId
	componentName: string
	startedAt: string
	resolvedAt: string | null
	detail: string | null
	/** Operator writeup. Null when probes opened/resolved the incident only. */
	retrospective: IncidentRetrospective | null
	excludedReason?: string
}

export type ComponentDayStat = {
	day: string
	total: number
	failed: number
	/** Minutes an opened incident overlapped this UTC day. Isolated probe
	 * failures below the consecutive-failure threshold stay 0. */
	incidentMinutes: number
	declaredOutageMinutes?: number
}

export type ComponentSnapshot = {
	id: StatusComponentId
	name: string
	status: ComponentStatus
	description?: string
	latencyMs: number | null
	uptimePct: number | null
	days: Array<ComponentDayStat>
}

export type StatusSnapshot = {
	generatedAt: string
	overallStatus: ComponentStatus
	components: Array<ComponentSnapshot>
	openIncidents: Array<IncidentView>
	recentIncidents: Array<IncidentView>
	manualIncidents?: Array<ManualIncident>
	attachedIncidents?: Array<AttachedStatusIncident>
	/**
	 * Cloudflare Statuspage incidents that affect products kody runs on.
	 * Null when the feed is unavailable or the cache is too stale — the page
	 * omits the provider section in that case (fail-soft).
	 */
	providerIncidents: Array<ProviderIncident> | null
	/** Latest `commitSha` reported by production `GET /health` (main worker). */
	productionCommit: string | null
	/** Latest `commitSha` from `GET /__runtime/health` on the package origin. */
	runtimeCommit: string | null
	/** Latest `commit` from jobs-worker `GET /health`. */
	jobsCommit: string | null
	/**
	 * Traffic-backed execute evidence. Missing or stale telemetry is
	 * unknown, not an outage, and does not change overallStatus.
	 */
	executeHealth: ExecuteHealthSnapshot
}
