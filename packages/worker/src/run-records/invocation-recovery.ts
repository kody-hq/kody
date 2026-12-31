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
// Date.parse truncates fractional milliseconds. Extra trailing zeroes are
// exact, but a late receipt must never round down to a verification boundary.
export const recoveryTimestamp = z.iso
	.datetime()
	.refine((s) => !s.includes('.') || /\.\d{1,3}0*Z$/.test(s))
	.transform((s) => Date.parse(s))

// Accept a bounded projection of existing export evidence. Never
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
	createdAt: recoveryTimestamp,
	updatedAt: recoveryTimestamp,
})
const manifest = z.object({
	schemaVersion: z.literal(1),
	user: z.object({ userId: identifier }),
	generatedAt: recoveryTimestamp,
	sections: z.object({
		run_records: z.object({
			count: z.int().nonnegative(),
			warnings: z.array(z.string()).length(0),
		}),
	}),
})

// createAccountExport timestamps the manifest before reading RunLog. Require
// an independently recorded receipt and count all returned phases.
const fileSnapshot = z
	.object({
		manifest,
		receivedAt: recoveryTimestamp,
		page: z.never().optional(),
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
				buildEvents: z.array(z.unknown()).optional(),
			}),
		}),
	})
	.transform(({ manifest, receivedAt, durableObjects }) => {
		const page = durableObjects.runRecords
		const count =
			page.runs.length +
			page.packageInvocations.length +
			page.workflowProjections.length +
			page.jobRunObservability.length +
			page.packageRunSuccesses.length +
			page.activationMilestones.length +
			(page.skillReads?.length ?? 0) +
			(page.buildEvents?.length ?? 0)
		return {
			manifest,
			receivedAt,
			count,
			size: count,
			rows: page.packageInvocations,
		}
	})

// accountExportManifest counts run rows only. Pair it with the first and
// only run_records page, obtained in the same frozen personal session.
const item = z.union([
	z.strictObject({ run: z.object({}), logs: z.array(z.unknown()) }),
	z.strictObject({ packageInvocation: row }),
	z.strictObject({ workflowProjection: z.object({}) }),
	z.strictObject({ jobRunObservability: z.object({}) }),
	z.strictObject({ packageRunSuccess: z.object({}) }),
	z.strictObject({ activationMilestone: z.object({}) }),
	z.strictObject({ skillRead: z.object({}) }),
	z.strictObject({ buildEvent: z.object({}) }),
])
const personalSnapshot = z
	.object({
		manifest: manifest.extend({
			warnings: z
				.array(z.string())
				.refine(
					(values) => !values.some((value) => /run records/i.test(value)),
				),
		}),
		request: z.strictObject({
			section: z.literal('run_records'),
			page_size: z.literal(runRecordMaxPageSize),
		}),
		page: z.object({
			section: z.literal('run_records'),
			page_size: z.literal(runRecordMaxPageSize),
			items: z.array(item).max(runRecordMaxPageSize),
			truncated: z.literal(false),
			next_start_after: z.null(),
			warnings: z.array(z.string()).length(0),
		}),
		receivedAt: recoveryTimestamp,
		durableObjects: z.never().optional(),
	})
	.transform(({ manifest, receivedAt, page }) => ({
		manifest,
		receivedAt,
		count: page.items.filter((entry) => 'run' in entry).length,
		size: page.items.length,
		rows: page.items.flatMap((entry) =>
			'packageInvocation' in entry ? [entry.packageInvocation] : [],
		),
	}))
const snapshot = z.union([fileSnapshot, personalSnapshot])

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
	const { manifest, rows, receivedAt, count, size } = file
	if (
		size > runRecordMaxPageSize ||
		manifest.user.userId !== ownerId ||
		manifest.generatedAt > receivedAt ||
		receivedAt > now ||
		manifest.sections.run_records.count !== count
	)
		return null
	const entries = new Map<string, Entry>()
	const ids = new Set<string>()
	for (const r of rows) {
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

function validResult(value: string | null) {
	// NULL is the intentional oversized-result fence. A JSON replay needs
	// a Response status that permits a body.
	if (value === null) return true
	const result = parseStoredResponse(value)
	return (
		!!result &&
		result.status >= 200 &&
		result.status <= 599 &&
		![204, 205, 304].includes(result.status)
	)
}

const evidence = z.object({
	ownerId: identifier,
	stoppedAt: recoveryTimestamp,
	expectedKeys: z.int().nonnegative().max(runRecordMaxPageSize),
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
			after.receivedAt > verifiedAt ||
			verifiedAt > now
		)
			return { ...unknown, reason: 'outside_rehearsal' as const }
	}
	const original = inventory(before, ownerId, now)
	const live = inventory(after, ownerId, now)
	if (
		!original ||
		!live ||
		(original.size === 0 && expectedKeys !== 0) ||
		stoppedAt > after.manifest.generatedAt ||
		before.receivedAt >= after.manifest.generatedAt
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
			!validResult(prior.responseJson) ||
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
