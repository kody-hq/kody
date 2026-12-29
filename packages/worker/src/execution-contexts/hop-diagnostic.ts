import { z } from 'zod'
import {
	base64UrlToBytes,
	bytesToBase64Url,
	utf8ToBase64Url,
} from '@kody-internal/shared/base64.ts'

export const hopDiagnosticEventType = 'kody_execution_context_hop_v1'
export const hopDiagnosticHeader = 'Kody-ECP-Hop'
export const hopDiagnosticRunIdSchema = z.string().min(1).max(128)
export const hopDiagnosticIdSchema = z
	.string()
	.max(208)
	.regex(/^[A-Za-z0-9_-]+\.[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)

export type HopDiagnosticOwner = {
	runId: string
	orgId: string
	requesterId: string
}

export type HopDiagnosticBinding = {
	owner: HopDiagnosticOwner
	leaseRejection?: 'lease_ended'
	leaseRun?: LeaseRunDiagnostic
}

export type LeaseRunDiagnostic = {
	rowMissing: boolean
	outcome: string | null
	cancelReason: string | null
	failureReason: string | null
	endedAt: string | null
	deadline: string | null
	msSinceEndedAt: number | null
}

export const publicHopDiagnosticSchema = z.object({
	hop_id: hopDiagnosticIdSchema,
	at: z.iso.datetime(),
	status_code: z.number().int().min(100).max(599),
	lease_rejection: z.literal('lease_ended').nullable(),
})

const signedDiagnosticSchema = publicHopDiagnosticSchema.extend({
	diagnosticType: z.literal(hopDiagnosticEventType),
	diagnosticRunId: hopDiagnosticRunIdSchema,
	diagnosticOrgId: z.string().min(1).max(128),
	diagnosticRequesterId: z.string().min(1).max(128),
	diagnosticProof: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
})
const observabilityEventSchema = z.object({ source: signedDiagnosticSchema })

type DiagnosticEnv = Pick<Env, 'COOKIE_SECRET' | 'APP_BASE_URL'>
type Diagnostic = z.infer<typeof signedDiagnosticSchema>

export function newHopDiagnosticId(runId: string) {
	return `${utf8ToBase64Url(runId)}.${crypto.randomUUID()}`
}

export function runIdFromHopDiagnosticId(hopId: string) {
	if (!hopDiagnosticIdSchema.safeParse(hopId).success) return null
	const encodedRunId = hopId.slice(0, hopId.indexOf('.'))
	try {
		const runId = new TextDecoder('utf-8', { fatal: true }).decode(
			base64UrlToBytes(encodedRunId),
		)
		return hopDiagnosticRunIdSchema.safeParse(runId).success &&
			utf8ToBase64Url(runId) === encodedRunId
			? runId
			: null
	} catch {
		return null
	}
}

const encoder = new TextEncoder()

function proofMessage(
	env: DiagnosticEnv,
	event: Omit<Diagnostic, 'diagnosticProof'>,
) {
	return encoder.encode(
		JSON.stringify([
			event.diagnosticType,
			env.APP_BASE_URL ?? '',
			event.diagnosticRunId,
			event.diagnosticOrgId,
			event.diagnosticRequesterId,
			event.hop_id,
			event.at,
			event.status_code,
			event.lease_rejection,
		]),
	)
}

async function proofKey(env: DiagnosticEnv, usage: KeyUsage) {
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(env.COOKIE_SECRET),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		[usage],
	)
	return key
}

export async function emitHopDiagnostic(
	env: DiagnosticEnv,
	binding: HopDiagnosticBinding,
	hopId: string,
	status: number,
) {
	const event = {
		diagnosticType: hopDiagnosticEventType,
		diagnosticRunId: binding.owner.runId,
		diagnosticOrgId: binding.owner.orgId,
		diagnosticRequesterId: binding.owner.requesterId,
		hop_id: hopId,
		at: new Date().toISOString(),
		status_code: status,
		lease_rejection: binding.leaseRejection ?? null,
	} as const
	const signature = await crypto.subtle.sign(
		'HMAC',
		await proofKey(env, 'sign'),
		proofMessage(env, event),
	)
	console.info({
		...event,
		diagnosticProof: bytesToBase64Url(new Uint8Array(signature)),
		...(binding.leaseRun && { leaseRun: binding.leaseRun }),
	})
}

export async function readHopDiagnostics(input: {
	env: DiagnosticEnv
	owner: HopDiagnosticOwner
	hopId?: string
	events: Array<unknown>
}) {
	const key = await proofKey(input.env, 'verify')
	const results = await Promise.all(
		input.events.map(async (raw) => {
			const parsed = observabilityEventSchema.safeParse(raw)
			if (!parsed.success) return null
			const event = parsed.data.source
			if (
				event.diagnosticRunId !== input.owner.runId ||
				event.diagnosticOrgId !== input.owner.orgId ||
				event.diagnosticRequesterId !== input.owner.requesterId ||
				runIdFromHopDiagnosticId(event.hop_id) !== input.owner.runId ||
				(input.hopId && event.hop_id !== input.hopId)
			)
				return null
			const verified = await crypto.subtle.verify(
				'HMAC',
				key,
				new Uint8Array(base64UrlToBytes(event.diagnosticProof)),
				proofMessage(input.env, event),
			)
			return verified ? publicHopDiagnosticSchema.parse(event) : null
		}),
	)
	return results.filter((event) => event !== null)
}
