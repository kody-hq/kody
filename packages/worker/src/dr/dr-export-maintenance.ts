// effect-edge: handleSecretMaintenanceRequest run callback must return a Promise
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import * as Result from 'effect/Result'
import * as Duration from 'effect/Duration'
import { assertBackupDay } from '@kody-internal/shared/backup-staging.ts'
import {
	handleSecretMaintenanceRequest,
	MaintenanceFailureError,
} from '#worker/maintenance-handler.ts'
import type { DrBackupS3Client } from '#worker/dr/backup-s3.ts'
import {
	runDrExportTick,
	type DrExportTickResult,
} from '#worker/dr/exporter.ts'

export const drExportMaintenanceMaxTicks = 10
const defaultTicksPerRequest = 5
const requestBodyTimeout = Duration.infinity

function parseDay(value: unknown): string {
	if (typeof value !== 'string') {
		throw new MaintenanceFailureError('Request body requires day: string', {
			ticks: [],
		})
	}
	if (Result.isFailure(Result.try(() => assertBackupDay(value)))) {
		throw new MaintenanceFailureError('day must be a UTC YYYY-MM-DD day', {
			ticks: [],
		})
	}
	return value
}

function parseMaxTicks(value: unknown): number {
	if (value === undefined) return defaultTicksPerRequest
	if (
		typeof value !== 'number' ||
		!Number.isSafeInteger(value) ||
		value < 1 ||
		value > drExportMaintenanceMaxTicks
	) {
		throw new MaintenanceFailureError(
			`maxTicks must be an integer between 1 and ${drExportMaintenanceMaxTicks}`,
			{ ticks: [] },
		)
	}
	return value
}

/**
 * Operator recovery for a stranded staging day (see the disaster-recovery
 * runbook): runs resume-only exporter ticks for the requested UTC day until
 * its `exporter/summary.json` is written, the tick skips, or `maxTicks` is
 * reached. Repeat the request until `summaryWritten` is true. Reuses the
 * `DR_RESTORE_SECRET` bearer like the other DR maintenance endpoints and the
 * exporter's own lease/If-Match ownership, so racing scheduled catch-up
 * ticks stay safe.
 */
export const handleDrExportRequest = Effect.fn(
	'dr-export-maintenance.handleDrExportRequest',
)(function* (
	request: Request,
	env: Env,
	s3?: DrBackupS3Client,
): Effect.fn.Return<Response, unknown> {
	return yield* legacy('handleSecretMaintenanceRequest', () =>
		handleSecretMaintenanceRequest({
			request,
			secret: env.DR_RESTORE_SECRET,
			notConfiguredMessage: 'DR export maintenance is not configured',
			run: () =>
				runEdge(
					Effect.gen(function* () {
						const body = (yield* outbound(
							'dr-export-maintenance.requestJson',
							() => request.json(),
							{ timeout: requestBodyTimeout },
						).pipe(
							Effect.mapError(
								() =>
									new MaintenanceFailureError('Request body must be JSON', {
										ticks: [],
									}),
							),
						)) as { day?: unknown; maxTicks?: unknown }
						const day = parseDay(body.day)
						const maxTicks = parseMaxTicks(body.maxTicks)
						const ticks: Array<DrExportTickResult> = []
						for (let tick = 0; tick < maxTicks; tick += 1) {
							const result = yield* runDrExportTick({ env, day, s3 })
							ticks.push(result)
							if (result.summaryWritten || result.skipped) break
						}
						const last = ticks[ticks.length - 1]!
						return {
							day,
							summaryWritten: last.summaryWritten,
							phase: last.phase,
							skipped: last.skipped,
							...(last.reason ? { reason: last.reason } : {}),
							ticks,
						}
					}),
				),
		}),
	)
})
