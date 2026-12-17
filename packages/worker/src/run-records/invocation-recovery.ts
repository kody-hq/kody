import { parseStoredResponse } from '../package-invocations/repo.ts'
import { z } from 'zod'
import {
	packageInvocationLedgerRetentionDays,
	runRecordMaxPageSize,
} from './types.ts'

const dayMs = 86_400_000
const identifier = z
	.string()
	.min(1)
	.refine((value) => value.trim().length > 0)
const timestamp = z.iso.datetime().transform((value) => Date.parse(value))

// Accept a bounded projection of existing AccountExportFile evidence. Never
// print input or validation errors: even the tuple contains sensitive data.
const row = z.object({
	id: identifier,
	tokenId: identifier,
	packageId: identifier,
	exportName: identifier,
	idempotencyKey: identifier,
	requestHash: identifier,
	status: z.enum(['completed', 'failed', 'in_progress']),
	responseJson: z.string().nullable(),
	createdAt: timestamp,
	updatedAt: timestamp,
})
const snapshot = z.object({
	manifest: z.object({
		schemaVersion: z.literal(1),
		user: z.object({ userId: identifier }),
		generatedAt: timestamp,
		sections: z.object({
			run_records: z.object({
				count: z.int().nonnegative(),
				warnings: z.array(z.string()).length(0),
			}),
		}),
	}),
	durableObjects: z.object({
		runRecords: z.object({
			packageInvocations: z.array(row).max(runRecordMaxPageSize),
			truncated: z.literal(false),
			nextStartAfter: z.null(),
			runs: z.array(z.unknown()),
			workflowProjections: z.array(z.unknown()),
			jobRunObservability: z.array(z.unknown()),
			packageRunSuccesses: z.array(z.unknown()),
			activationMilestones: z.array(z.unknown()),
			skillReads: z.array(z.unknown()).optional(),
		}),
	}),
})

type Entry = z.infer<typeof row>
function key(r: Entry) {
	return JSON.stringify([
		r.tokenId,
		r.packageId,
		r.exportName,
		r.idempotencyKey,
	])
}

function inventory(
	file: z.infer<typeof snapshot>,
	ownerId: string,
	now: number,
) {
	const {
		manifest,
		durableObjects: { runRecords: page },
	} = file
	const count =
		page.runs.length +
		page.packageInvocations.length +
		page.workflowProjections.length +
		page.jobRunObservability.length +
		page.packageRunSuccesses.length +
		page.activationMilestones.length +
		(page.skillReads?.length ?? 0)
	if (
		count > runRecordMaxPageSize ||
		manifest.user.userId !== ownerId ||
		manifest.generatedAt > now ||
		manifest.sections.run_records.count !== count
	)
		return null
	const entries = new Map<string, Entry>()
	const ids = new Set<string>()
	for (const r of page.packageInvocations) {
		if (
			entries.has(key(r)) ||
			ids.has(r.id) ||
			r.createdAt > r.updatedAt ||
			r.updatedAt > manifest.generatedAt
		)
			return null
		entries.set(key(r), r)
		ids.add(r.id)
	}
	return entries
}

const evidence = z.object({
	ownerId: identifier,
	stoppedAt: timestamp,
	expectedKeys: z.int().positive().max(runRecordMaxPageSize),
	before: snapshot,
	after: snapshot,
})

/** Full is scoped to this frozen owner's independently counted inventory. */
export function checkInvocationContinuity(
	input: unknown,
	now = Date.now(),
	rehearsal?: { startedAt: number | undefined; verifiedAt: number | undefined },
) {
	const unknown = { coverage: 'unknown', covered: 0, stop: true } as const
	const result = evidence.safeParse(input)
	if (!result.success || !Number.isFinite(now)) return unknown
	const { ownerId, stoppedAt, expectedKeys, before, after } = result.data
	if (rehearsal) {
		const { startedAt, verifiedAt } = rehearsal
		if (
			startedAt === undefined ||
			verifiedAt === undefined ||
			!Number.isFinite(startedAt) ||
			!Number.isFinite(verifiedAt) ||
			after.manifest.generatedAt < startedAt ||
			after.manifest.generatedAt > verifiedAt ||
			verifiedAt > now
		)
			return { ...unknown, reason: 'outside_rehearsal' as const }
	}
	const original = inventory(before, ownerId, now)
	const live = inventory(after, ownerId, now)
	if (
		!original ||
		!live ||
		!original.size ||
		stoppedAt > after.manifest.generatedAt ||
		before.manifest.generatedAt >= after.manifest.generatedAt
	)
		return unknown

	let covered = 0,
		failed = 0,
		missing = 0,
		changed = 0,
		expired = 0,
		pending = 0
	for (const [tuple, prior] of original) {
		const current = live.get(tuple)
		if (!current) missing++
		else if (prior.status === 'in_progress' || current.status === 'in_progress')
			pending++
		else if (
			prior.status !== current.status ||
			prior.updatedAt > stoppedAt ||
			(prior.responseJson !== null &&
				!parseStoredResponse(prior.responseJson)) ||
			prior.id !== current.id ||
			prior.requestHash !== current.requestHash ||
			prior.createdAt !== current.createdAt ||
			prior.updatedAt !== current.updatedAt ||
			prior.responseJson !== current.responseJson
		)
			changed++
		else if (
			now - prior.createdAt >=
			packageInvocationLedgerRetentionDays * dayMs
		)
			expired++
		else {
			// Both retained terminal outcomes fence a new claim. Count failed
			// results explicitly so operators can still reconcile their effects.
			covered++
			if (prior.status === 'failed') failed++
		}
	}
	const extra = live.size - original.size + missing
	const gapMs = Math.max(0, stoppedAt - before.manifest.generatedAt)
	const stale =
		now - after.manifest.generatedAt > dayMs || now - stoppedAt > dayMs
	const full =
		covered === expectedKeys &&
		covered === original.size &&
		!extra &&
		!gapMs &&
		!stale
	return {
		coverage: full ? ('full' as const) : ('partial' as const),
		covered,
		failed,
		expectedKeys,
		missing,
		changed,
		expired,
		pending,
		extra,
		gapMs,
		stale,
		stop: !full,
	}
}
