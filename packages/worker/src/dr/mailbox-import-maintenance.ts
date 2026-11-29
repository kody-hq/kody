// effect-edge: handleSecretMaintenanceRequest run callback must return a Promise
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import * as Duration from 'effect/Duration'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	handleSecretMaintenanceRequest,
	MaintenanceFailureError,
} from '#worker/maintenance-handler.ts'
import {
	runMailboxImportTick,
	type MailboxImportConflictPolicy,
	type MailboxImportOwnerSelection,
} from '#worker/dr/mailbox-importer.ts'

const requestBodyTimeout = Duration.infinity

function failure(message: string): MaintenanceFailureError {
	return new MaintenanceFailureError(message, {
		progress: null,
		warnings: [],
	})
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireExactNonEmptyString(value: unknown, field: string): string {
	if (
		typeof value !== 'string' ||
		value.length === 0 ||
		value !== value.trim()
	) {
		throw failure(`${field} must be an exact non-empty string`)
	}
	return value
}

function parseOwnerSelection(value: unknown): MailboxImportOwnerSelection {
	if (value === 'all-from-index') return value
	if (!Array.isArray(value) || value.length === 0) {
		throw failure('owners must be a non-empty array or "all-from-index"')
	}
	const owners = value.map((owner, index) =>
		requireExactNonEmptyString(owner, `owners[${index}]`),
	)
	if (new Set(owners).size !== owners.length) {
		throw failure('owners must not contain duplicates')
	}
	return owners
}

function assertExactRequestKeys(body: Record<string, unknown>) {
	const allowed = new Set([
		'conflictPolicy',
		'cursor',
		'day',
		'drill',
		'owners',
		'replaceConfirmation',
	])
	for (const key of Object.keys(body)) {
		if (!allowed.has(key)) throw failure(`unknown request field: ${key}`)
	}
}

export const handleMailboxImportRequest = Effect.fn(
	'mailbox-import-maintenance.handleMailboxImportRequest',
)(function* (request: Request, env: Env): Effect.fn.Return<Response, unknown> {
	return yield* legacy('handleSecretMaintenanceRequest', () =>
		handleSecretMaintenanceRequest({
			request,
			secret: env.DR_RESTORE_SECRET,
			notConfiguredMessage: 'Mailbox import is not configured',
			run: () =>
				runEdge(
					Effect.gen(function* () {
						const value: unknown = yield* outbound(
							'mailbox-import-maintenance.requestJson',
							() => request.json(),
							{ timeout: requestBodyTimeout },
						).pipe(
							Effect.mapError(() =>
								failure('Request body must be a JSON object'),
							),
						)
						if (!isRecord(value)) {
							return yield* Effect.fail(
								failure('Request body must be a JSON object'),
							)
						}
						const body = value
						assertExactRequestKeys(body)
						const day = requireExactNonEmptyString(body['day'], 'day')
						const owners = parseOwnerSelection(body['owners'])
						const conflictPolicy =
							body['conflictPolicy'] === undefined
								? undefined
								: body['conflictPolicy']
						if (
							conflictPolicy !== undefined &&
							conflictPolicy !== 'refuse' &&
							conflictPolicy !== 'replace'
						) {
							return yield* Effect.fail(
								failure('conflictPolicy must be "refuse" or "replace"'),
							)
						}
						if (
							body['drill'] !== undefined &&
							typeof body['drill'] !== 'boolean'
						) {
							return yield* Effect.fail(failure('drill must be a boolean'))
						}
						if (
							body['replaceConfirmation'] !== undefined &&
							typeof body['replaceConfirmation'] !== 'string'
						) {
							return yield* Effect.fail(
								failure('replaceConfirmation must be a string'),
							)
						}
						if (
							body['cursor'] !== undefined &&
							typeof body['cursor'] !== 'string'
						) {
							return yield* Effect.fail(failure('cursor must be a string'))
						}
						return yield* runMailboxImportTick({
							env,
							day,
							owners,
							conflictPolicy: conflictPolicy as
								| MailboxImportConflictPolicy
								| undefined,
							replaceConfirmation: body['replaceConfirmation'] as
								| string
								| undefined,
							drill: body['drill'] as boolean | undefined,
							cursor: body['cursor'] as string | undefined,
						})
					}),
				),
		}),
	)
})
