import * as Cause from 'effect/Cause'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { withDeadline } from '@kody-internal/shared/with-deadline.ts'
import * as Effect from 'effect/Effect'

type MaintenanceResult = Record<string, unknown> & { ok?: never }

export class MaintenanceFailureError extends Error {
	readonly result: MaintenanceResult

	constructor(message: string, result: MaintenanceResult) {
		super(message)
		this.name = 'MaintenanceFailureError'
		this.result = result
	}
}

export class MaintenanceClientError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'MaintenanceClientError'
	}
}

type SecretMaintenanceRequestInput<Run> = {
	request: Request
	secret: string | null | undefined
	notConfiguredMessage: string
	run: () => Run
}

function readBearerToken(request: Request) {
	const auth = request.headers.get('Authorization')?.trim()
	return auth?.startsWith('Bearer ')
		? auth.slice('Bearer '.length).trim()
		: null
}

export const handleSecretMaintenanceRequest = Effect.fn(
	'maintenance.handleSecretRequest',
)(function* <
	Run extends
		| Promise<MaintenanceResult>
		| Effect.Effect<MaintenanceResult, unknown>,
>(input: SecretMaintenanceRequestInput<Run>) {
	if (input.request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}

	const secret = input.secret?.trim()
	if (!secret) {
		return new Response(input.notConfiguredMessage, { status: 503 })
	}

	const bearer = readBearerToken(input.request)
	if (bearer === null || !(yield* timingSafeEqualString(bearer, secret))) {
		return new Response('Unauthorized', { status: 401 })
	}

	return yield* Effect.suspend(() => {
		const pending:
			| Promise<MaintenanceResult>
			| Effect.Effect<MaintenanceResult, unknown> = input.run()
		return Effect.isEffect(pending)
			? pending
			: withDeadline(
					{ label: 'maintenance.run', timeoutMs: Number.POSITIVE_INFINITY },
					() => pending,
				)
	}).pipe(
		Effect.matchCause({
			onSuccess: (result) => Response.json({ ...result, ok: true }),
			onFailure: (cause) => {
				const error = Cause.squash(cause)
				if (error instanceof MaintenanceClientError) {
					return Response.json(
						{ ok: false, error: error.message },
						{ status: 400 },
					)
				}
				if (error instanceof MaintenanceFailureError) {
					return Response.json(
						{ ...error.result, ok: false, error: error.message },
						{ status: 500 },
					)
				}
				return Response.json(
					{ ok: false, error: getErrorMessage(error) },
					{ status: 500 },
				)
			},
		}),
	)
})
