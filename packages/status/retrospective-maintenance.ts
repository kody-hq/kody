/**
 * Secret-gated incident window lookups, retrospective writes, and deletion of
 * health-check-only incidents that had no user impact.
 * Lives on the status worker so origin / APP_DB being down cannot block it.
 */

import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	statusIncidentWindowPathPrefix,
	type StatusIncidentReference,
	type StatusIncidentWindow,
} from '@kody-internal/shared/status-incident-window.ts'
import {
	parseIncidentRetrospectiveInput,
	stampIncidentRetrospective,
	type IncidentRetrospective,
} from './retrospective.ts'
import type { IncidentView } from './status-types.ts'

const incidentPathPrefix = '/__maintenance/incidents/'
const incidentRetrospectivePathSuffix = '/retrospective'
const incidentMaintenanceNotConfiguredMessage =
	'Status incident maintenance is not configured'

export type ResolvedIncidentWriteResult =
	| { ok: true; incident: IncidentView }
	| { ok: false; error: 'not-found' | 'not-resolved' | 'excluded' }

function readBearerToken(request: Request) {
	const auth = request.headers.get('Authorization')?.trim()
	return auth?.startsWith('Bearer ')
		? auth.slice('Bearer '.length).trim()
		: null
}

function parseIncidentId(idPart: string): number | null {
	if (!/^\d+$/.test(idPart)) return null
	const id = Number(idPart)
	if (!Number.isInteger(id) || id < 1) return null
	return id
}

export function parseIncidentRetrospectivePath(
	pathname: string,
): number | null {
	if (
		!pathname.startsWith(incidentPathPrefix) ||
		!pathname.endsWith(incidentRetrospectivePathSuffix)
	) {
		return null
	}
	return parseIncidentId(
		pathname.slice(
			incidentPathPrefix.length,
			pathname.length - incidentRetrospectivePathSuffix.length,
		),
	)
}

export function parseIncidentPath(pathname: string): number | null {
	if (!pathname.startsWith(incidentPathPrefix)) return null
	return parseIncidentId(pathname.slice(incidentPathPrefix.length))
}

export function parseIncidentWindowPath(
	pathname: string,
): StatusIncidentReference | null {
	if (!pathname.startsWith(statusIncidentWindowPathPrefix)) return null
	const [kind, idPart, extra] = pathname
		.slice(statusIncidentWindowPathPrefix.length)
		.split('/')
	if ((kind !== 'manual' && kind !== 'probe') || !idPart || extra !== undefined)
		return null
	const id = parseIncidentId(idPart)
	return id !== null && Number.isSafeInteger(id) ? { kind, id } : null
}

async function rejectUnauthorizedMaintenance(input: {
	request: Request
	method: 'GET' | 'POST' | 'DELETE'
	secret: string | null | undefined
}): Promise<Response | null> {
	if (input.request.method !== input.method) {
		return new Response('Method Not Allowed', {
			status: 405,
			headers: { Allow: input.method },
		})
	}

	const secret = input.secret?.trim()
	if (!secret) {
		return new Response(incidentMaintenanceNotConfiguredMessage, {
			status: 503,
		})
	}

	const bearer = readBearerToken(input.request)
	if (bearer === null || !(await timingSafeEqualString(bearer, secret))) {
		return new Response('Unauthorized', { status: 401 })
	}
	return null
}

export async function handleIncidentWindowRequest(input: {
	request: Request
	secret: string | undefined
	reference: StatusIncidentReference
	getIncidentWindow: (
		reference: StatusIncidentReference,
	) => Promise<StatusIncidentWindow | null>
}): Promise<Response> {
	const headers = { 'Cache-Control': 'no-store' }
	if (new URL(input.request.url).protocol !== 'https:') {
		return new Response('HTTPS required', { status: 400, headers })
	}
	const rejected = await rejectUnauthorizedMaintenance({
		...input,
		method: 'GET',
	})
	if (rejected) {
		rejected.headers.set('Cache-Control', 'no-store')
		return rejected
	}
	const incident = await input.getIncidentWindow(input.reference)
	return incident
		? Response.json({ incident }, { headers })
		: Response.json({ error: 'incident not found' }, { status: 404, headers })
}

function resolvedIncidentWriteResponse(
	result: ResolvedIncidentWriteResult,
	notResolvedMessage: string,
): Response {
	if (!result.ok) {
		const status = result.error === 'not-found' ? 404 : 409
		const error =
			result.error === 'not-found'
				? 'incident not found'
				: result.error === 'excluded'
					? 'an excluded incident cannot be deleted'
					: notResolvedMessage
		return Response.json(
			{ ok: false, error },
			{ status, headers: { 'Cache-Control': 'no-store' } },
		)
	}
	return Response.json(
		{ ok: true, incident: result.incident },
		{ headers: { 'Cache-Control': 'no-store' } },
	)
}

export async function handleIncidentRetrospectiveRequest(input: {
	request: Request
	incidentId: number
	secret: string | null | undefined
	now?: number
	setRetrospective: (
		id: number,
		retrospective: IncidentRetrospective,
	) => Promise<ResolvedIncidentWriteResult>
}): Promise<Response> {
	const rejected = await rejectUnauthorizedMaintenance({
		request: input.request,
		method: 'POST',
		secret: input.secret,
	})
	if (rejected) return rejected

	const body = await input.request.json().catch(() => null)
	const parsed = parseIncidentRetrospectiveInput(body)
	if (!parsed.ok) {
		return Response.json(
			{ ok: false, error: parsed.message },
			{ status: 400, headers: { 'Cache-Control': 'no-store' } },
		)
	}

	const retrospective = stampIncidentRetrospective(
		parsed.retrospective,
		input.now ?? Date.now(),
	)
	return resolvedIncidentWriteResponse(
		await input.setRetrospective(input.incidentId, retrospective),
		'retrospective requires a resolved incident',
	)
}

export async function handleIncidentDeleteRequest(input: {
	request: Request
	incidentId: number
	secret: string | null | undefined
	deleteIncident: (id: number) => Promise<ResolvedIncidentWriteResult>
}): Promise<Response> {
	const rejected = await rejectUnauthorizedMaintenance({
		request: input.request,
		method: 'DELETE',
		secret: input.secret,
	})
	if (rejected) return rejected

	return resolvedIncidentWriteResponse(
		await input.deleteIncident(input.incidentId),
		'only resolved incidents can be deleted',
	)
}

export function unknownStatusMaintenanceResponse(): Response {
	return Response.json(
		{ error: 'Unknown maintenance endpoint.' },
		{ status: 404, headers: { 'Cache-Control': 'no-store' } },
	)
}
