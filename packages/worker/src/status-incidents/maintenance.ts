// effect-edge: Worker waitUntil background dispatch
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import { dispatchStatusIncidentSubscriptionEvent } from './package-subscriptions.ts'
import { parseStatusIncidentEvent } from './parse-event.ts'

export const statusIncidentEventPath = '/__maintenance/status-incidents'
export const statusIncidentEventsNotConfiguredMessage =
	'Status incident events are not configured'

function readBearerToken(request: Request) {
	const auth = request.headers.get('Authorization')?.trim()
	return auth?.startsWith('Bearer ')
		? auth.slice('Bearer '.length).trim()
		: null
}

/**
 * Secret-gated ingress for the isolated status worker. Accepts the incident
 * payload, fans out to admin package subscriptions in the background, and
 * returns quickly so a slow subscriber cannot stall probe recording.
 */
export const handleStatusIncidentEventRequest = Effect.fn(
	'status-incidents.maintenance.handleStatusIncidentEventRequest',
)(function* (
	request: Request,
	env: Env,
	ctx: { waitUntil: (promise: Promise<unknown>) => void },
) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}

	const secret = env.STATUS_INCIDENT_EVENT_SECRET?.trim()
	if (!secret) {
		return new Response(statusIncidentEventsNotConfiguredMessage, {
			status: 503,
		})
	}

	const bearer = readBearerToken(request)
	if (
		bearer === null ||
		!(yield* legacy('timingSafeEqualString', () =>
			timingSafeEqualString(bearer, secret),
		))
	) {
		return new Response('Unauthorized', { status: 401 })
	}

	const body = yield* outbound(
		'status-incidents.maintenance.handleStatusIncidentEventRequest.json',
		() => request.json(),
		{ timeout: '30 seconds' },
	).pipe(Effect.catch(() => Effect.succeed(null)))
	const parsed = parseStatusIncidentEvent(body)
	if (!parsed.ok) {
		return Response.json({ ok: false, error: parsed.error }, { status: 400 })
	}

	ctx.waitUntil(
		runEdge(
			dispatchStatusIncidentSubscriptionEvent({
				env,
				event: parsed.event,
				waitUntil: ctx.waitUntil,
			}),
		).catch((error: unknown) => {
			console.warn('status-incident-subscription-dispatch-failed', {
				event: parsed.event.event,
				component: parsed.event.incident.component,
				error,
			})
		}),
	)

	return Response.json({
		ok: true,
		accepted: true,
		event: parsed.event.event,
	})
})
