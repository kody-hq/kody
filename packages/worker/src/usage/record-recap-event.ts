/**
 * Recap-only activity events for the yearly recap rollups.
 *
 * One Analytics Engine point per action on the dedicated `RECAP_EVENTS`
 * dataset (production `kody_recap_events`, preview
 * `kody_recap_events_preview`). The daily `recap_rollups` lane reads it with
 * the usage events and folds both into `recap_monthly_rollups`. See
 * `docs/contributing/architecture/usage-metering.md#recap-rollups`.
 *
 * Privacy: a point carries only ids and a closed type. Never query text,
 * source, secret values, emails, or conversation text. `entityId` is a
 * saved package id for `package_publish` / `app_open` and an integration app
 * slug for `credential_connect`; `search` has none.
 *
 * Synchronous, nonthrowing, and a no-op without the binding (local dev,
 * tests): recording must never break the action it observes.
 */

import type { RecapEventType } from '#universal/recap-event-types.ts'

export type RecapEventEnv = {
	RECAP_EVENTS?: AnalyticsEngineDataset
}

export type RecapEvent = {
	/** Org the action happened in (AE index1 / blob1). */
	orgId: string
	/** Person who acted (blob3). */
	actorUserId: string
	eventType: RecapEventType
	entityId?: string | null
}

/** Analytics Engine blob positions for `RECAP_EVENTS` data points. */
export const recapEventBlobIndexes = {
	orgId: 0,
	eventType: 1,
	actorUserId: 2,
	entityId: 3,
} as const

const maxRecapEntityIdLength = 200

export function recapEventBlobs(event: RecapEvent): Array<string> {
	return [
		event.orgId,
		event.eventType,
		event.actorUserId,
		(event.entityId ?? '').slice(0, maxRecapEntityIdLength),
	]
}

export function recordRecapEvent(env: RecapEventEnv, event: RecapEvent): void {
	if (!event.orgId || !event.actorUserId) return
	try {
		env.RECAP_EVENTS?.writeDataPoint({
			indexes: [event.orgId],
			blobs: recapEventBlobs(event),
			doubles: [1],
		})
	} catch (error) {
		console.warn('recap-event-write-failed', {
			eventType: event.eventType,
			error,
		})
	}
}
