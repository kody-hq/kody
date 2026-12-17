import { createHash, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { z } from 'zod'
import {
	canonicalBackupFullManifestPayload,
	parseBackupFullManifest,
	type BackupFullD1Source,
} from '@kody-internal/shared/backup-full-manifest.ts'
import {
	pacedD1RetentionTierForDay,
	pacedD1SealedManifestKey,
} from '@kody-internal/shared/backup-d1-paced.ts'
import { loadVerifiedPacedD1NightChain } from '@kody-internal/shared/backup-d1-paced-read.ts'
import {
	parseStagingSummary,
	sealedFullPrefix,
	stagingPrefix,
} from '@kody-internal/shared/backup-staging.ts'
import {
	checkInvocationContinuity,
	recoveryTimestamp as time,
} from '../../packages/worker/src/run-records/invocation-recovery.ts'
import { parseJsonc } from '../ci/resource-utils.ts'
import { base64Pattern } from './readiness-validation.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import {
	parseTrustedManifestPublicKeyRegistry,
	type TrustedManifestPublicKeyRegistry,
} from './restore-trust.ts'

const dayMs = 86_400_000
const count = z.int().nonnegative()
const check = z.object({
	expected: count,
	verified: count,
	indexSha256: z.string().regex(/^[a-f0-9]{64}$/),
})
const mailboxResult = z.object({
	done: z.literal(true),
	verified: z.literal(true),
	nextCursor: z.never().optional(),
	warnings: z.array(z.string()).length(0),
	progress: z.object({
		day: z.iso.date(),
		phase: z.literal('done'),
		ownerIndex: count,
		totalOwners: count,
		ownersPassed: count,
		ownersMismatched: z.literal(0),
	}),
})
const sourceResult = z.object({
	databaseId: z.string(),
	databaseName: z.string(),
	targetDatabaseId: z.string().trim().min(1),
	phase: z.literal('passed'),
	chainDays: z.array(z.iso.date()).min(1),
	unitsDone: count,
	unitsTotal: z.int().positive(),
	quickCheck: z.literal('ok'),
	error: z.null(),
	keptForInspection: z.literal(false),
	tables: z
		.array(
			z.object({
				table: z.string(),
				ok: z.literal(true),
				manifestCount: count,
				targetCount: count,
				manifestChecksum: z.string(),
				targetChecksum: z.string(),
				importedRows: count,
			}),
		)
		.min(1),
})
const drillResult = z.object({
	runId: z.string(),
	day: z.iso.date(),
	updatedAt: time,
	status: z.literal('passed'),
	sources: z.array(sourceResult),
})
const inputSchema = z.object({
	day: z.iso.date(),
	manifest: z.unknown(),
	summary: z.unknown().optional(),
	drill: z.unknown().optional(),
	nights: z.record(z.string(), z.string()).default({}),
	checks: z.record(z.string(), z.unknown()).default({}),
	mailbox: z.unknown().optional(),
	// A missing or imprecise bound leaves elapsed time and coverage unknown.
	startedAt: time.optional().catch(undefined),
	verifiedAt: time.optional().catch(undefined),
	unresolvedEffects: count.optional(),
	keyed: z.array(z.unknown()).max(100).optional(),
	expectedOwners: z.array(z.string().min(1)).max(100).optional(),
	verifiedEmptyKeyedScope: z.boolean().default(false),
})
type Source = { id: string; name: string }

async function verifyNight(
	ref: BackupFullD1Source,
	day: string,
	nights: Record<string, string>,
	source: z.infer<typeof sourceResult> | undefined,
	sealed: number,
) {
	const raw = nights[ref.databaseId]
	const tier = pacedD1RetentionTierForDay(day)
	if (
		!raw ||
		ref.manifestKey !== pacedD1SealedManifestKey(tier, ref.databaseId, day) ||
		createHash('sha256').update(raw).digest('hex') !== ref.manifestSha256
	)
		return null
	// Follow the signed tip's links using the drill's manifest reader. No
	// bucket access or row data. An incomplete chain cannot verify this store.
	const chain = await loadVerifiedPacedD1NightChain({
		source: { id: ref.databaseId, name: ref.databaseName },
		day,
		reader: {
			async getText(key) {
				const text = key === ref.manifestKey ? raw : nights[key]
				return text ? { text } : null
			},
			async getBytes() {
				return null
			},
		},
	}).catch(() => null)
	const tip = chain?.at(-1)?.manifest
	if (!chain || !tip || tip.day !== day) return null

	// The most recent full night for each table supplies its base. A later
	// delta can populate a previously empty table without any base units.
	const bases = new Map<string, number>()
	for (const [i, { manifest, key }] of chain.entries()) {
		const tier = pacedD1RetentionTierForDay(manifest.day)
		const start = time.parse(manifest.startedAt)
		const end = time.parse(manifest.finishedAt)
		if (
			manifest.databaseId !== ref.databaseId ||
			manifest.databaseName !== ref.databaseName ||
			manifest.retentionTier !== tier ||
			key !== pacedD1SealedManifestKey(tier, ref.databaseId, manifest.day) ||
			(i > 0 && manifest.day <= chain[i - 1]!.manifest.day) ||
			!manifest.schemaStableDuringWalk ||
			start > end ||
			end > sealed
		)
			return null
		for (const [name, table] of Object.entries(manifest.tables)) {
			if (table.mode === 'full') bases.set(name, table.count)
		}
	}
	const tables = Object.entries(tip.tables)
	// Schema, finish, one delta unit per table and at least one unit per
	// populated base. Exact part counts still require the actual restore plan.
	const minUnits =
		2 +
		tables.length +
		tables.filter(([name]) => (bases.get(name) ?? 0) > 0).length
	const results = new Map(source?.tables.map((t) => [t.table, t]))
	const matched =
		source?.databaseName === ref.databaseName &&
		source.chainDays.length === chain.length &&
		source.chainDays.every((d, i) => d === chain[i]!.manifest.day) &&
		source.unitsTotal >= minUnits &&
		source.unitsDone === source.unitsTotal &&
		tables.length === source.tables.length &&
		tables.every(([name, t]) => {
			const row = results.get(name)
			return (
				row &&
				row.manifestCount === t.count &&
				row.importedRows === t.count &&
				row.targetCount === t.count &&
				row.manifestChecksum === t.checksum &&
				row.targetChecksum === t.checksum
			)
		})
	return {
		start: time.parse(tip.startedAt),
		end: time.parse(tip.finishedAt),
		minUnits,
		matched,
	}
}

// A rehearsal consistency check. The seal authenticates its file references.
// Drill results and independent inventory counts still require operator trust.
export async function assessRecovery(
	value: unknown,
	now: number,
	keys: TrustedManifestPublicKeyRegistry,
	sources: Array<Source>,
) {
	const input = inputSchema.parse(value)
	const { day, startedAt, verifiedAt } = input
	const { payload, signature } = parseBackupFullManifest(input.manifest)
	const key = keys.keys.find((k) => k.keyId === signature.keyId)
	const sealed = time.parse(payload.sealedAt)
	if (
		!Number.isFinite(now) ||
		!key ||
		!base64Pattern.test(signature.value) ||
		day !== payload.day ||
		sealed > now ||
		!verify(
			null,
			Buffer.from(canonicalBackupFullManifestPayload(payload)),
			key.publicKeyPem,
			Buffer.from(signature.value, 'base64'),
		)
	)
		throw new Error('Invalid seal')
	const drill = drillResult.safeParse(input.drill).data
	const targets = new Set(
		drill?.sources.map((s) => s.targetDatabaseId.toLowerCase()),
	)
	const drillStart = Number(drill?.runId.split('-').at(-1))
	const drillIdentified =
		drill?.day === day &&
		new RegExp('^paced-drill-' + day + '-[0-9]+$').test(drill.runId) &&
		Number.isSafeInteger(drillStart)
	const drillMatches =
		drillIdentified &&
		drillStart <= drill.updatedAt &&
		drill.updatedAt <= now &&
		drill.sources.length === sources.length &&
		targets.size === sources.length &&
		!sources.some((s) => targets.has(s.id.toLowerCase()))
	const databases = await Promise.all(
		sources.map(async ({ id, name }) => {
			const ref = payload.d1Paced.find(
				(r) => r.databaseId === id && r.databaseName === name,
			)
			const night =
				ref &&
				(await verifyNight(
					ref,
					day,
					input.nights,
					drill?.sources.find((s) => s.databaseId === id),
					sealed,
				))
			return {
				name,
				manifestChainVerified: !!night,
				minimumUnits: night?.minUnits ?? null,
				ageMs: night ? now - night.start : null,
				matched: !!(drillMatches && night?.matched && drillStart >= night.end),
			}
		}),
	)
	const d1Verified =
		databases.length > 0 &&
		databases.length === payload.d1Paced.length &&
		databases.every((d) => d.matched)

	const summary =
		input.summary === undefined ? null : parseStagingSummary(input.summary)
	const start = summary && time.parse(summary.startedAt)
	const complete = summary && time.parse(summary.completedAt)
	const summaryOk =
		summary?.day === day &&
		summary.buildCommit === payload.buildCommit &&
		start !== null &&
		complete !== null &&
		start <= complete &&
		complete <= sealed &&
		!summary.warnings.length
	const mailbox = mailboxResult.safeParse(input.mailbox).data?.progress
	const indexes = (s: typeof payload | NonNullable<typeof summary>) => ({
		mailboxIndex: s.mailboxIndex,
		runLogIndex: s.runLogIndex,
		storageIndex: s.storageIndex,
		artifactsIndex: s.artifactsIndex,
		'email-blobs': s.r2Indexes['email-blobs'],
		'community-assets': s.r2Indexes['community-assets'],
	})
	const stagedIndexes = summary && indexes(summary)
	const sealedIndexes = indexes(payload)
	const stores = (
		Object.keys(sealedIndexes) as Array<keyof typeof sealedIndexes>
	).map((name) => {
		const receipt = check.safeParse(input.checks[name]).data
		const ref = sealedIndexes[name]
		const staged = stagedIndexes?.[name]
		const linked = !!(
			summaryOk &&
			ref &&
			staged &&
			staged.objectKey.startsWith(stagingPrefix(day)) &&
			ref.objectKey ===
				sealedFullPrefix(day) +
					staged.objectKey.slice(stagingPrefix(day).length) &&
			ref.bytes === staged.bytes &&
			ref.sha256 === staged.sha256
		)
		const matched = !!(
			linked &&
			receipt &&
			receipt.indexSha256 === ref?.sha256 &&
			receipt.expected === receipt.verified &&
			(name !== 'mailboxIndex' ||
				(mailbox?.day === day &&
					mailbox.ownerIndex === receipt.expected &&
					mailbox.totalOwners === receipt.expected &&
					mailbox.ownersPassed === receipt.expected))
		)
		return {
			name,
			ageMs: linked && start !== null ? now - start : null,
			matched,
			expected: receipt?.expected ?? null,
			verified: receipt?.verified ?? null,
		}
	})
	const inventories = input.keyed ?? []
	const keyed = inventories.map((item) =>
		checkInvocationContinuity(item, now, { startedAt, verifiedAt }),
	)
	const owners = new Set(
		inventories.map(
			(item) => z.object({ ownerId: z.string() }).safeParse(item).data?.ownerId,
		),
	)
	// An absent inventory must never look like a deliberately empty scope.
	const keyedVerified = input.verifiedEmptyKeyedScope
		? input.expectedOwners?.length === 0 && input.keyed?.length === 0
		: input.expectedOwners !== undefined &&
			input.expectedOwners.length > 0 &&
			input.expectedOwners.length === keyed.length &&
			owners.size === keyed.length &&
			new Set(input.expectedOwners).size === keyed.length &&
			input.expectedOwners.every((owner) => owners.has(owner)) &&
			keyed.every((result) => !result.stop)
	const elapsedMs =
		startedAt !== undefined &&
		verifiedAt !== undefined &&
		drillIdentified &&
		startedAt <= drillStart &&
		drillStart <= drill.updatedAt &&
		drill.updatedAt <= verifiedAt &&
		sealed <= verifiedAt &&
		verifiedAt <= now
			? verifiedAt - startedAt
			: null
	const withinRpo = [...databases, ...stores].every(
		(s) => s.ageMs !== null && s.ageMs <= dayMs,
	)
	const stop =
		!d1Verified ||
		!withinRpo ||
		!stores.every((s) => s.matched) ||
		!keyedVerified ||
		input.unresolvedEffects !== 0 ||
		elapsedMs === null
	return {
		day,
		d1Verified,
		databases,
		stores,
		withinRpo,
		elapsedMs,
		keyed,
		keyedVerified,
		unresolvedEffects: input.unresolvedEffects ?? null,
		stop,
	}
}

if (isExecutedDirectly(import.meta.url)) {
	try {
		const parts: Array<Buffer> = []
		let bytes = 0
		for await (const chunk of process.stdin) {
			bytes += chunk.length
			if (bytes > 16 * 1024 * 1024) throw new Error('Oversized evidence')
			parts.push(chunk)
		}
		const value: unknown = JSON.parse(Buffer.concat(parts).toString())
		const read = (file: string) =>
			readFileSync(new URL(file, import.meta.url), 'utf8')
		const config = parseJsonc<{ vars: { D1_PACED_SOURCES: string } }>(
			read('../../packages/backup-control-plane/wrangler.jsonc'),
		)
		const result =
			process.argv[2] === 'keyed'
				? checkInvocationContinuity(value)
				: await assessRecovery(
						value,
						Date.now(),
						parseTrustedManifestPublicKeyRegistry(
							JSON.parse(read('trusted-backup-manifest-public-keys.json')),
						),
						JSON.parse(config.vars.D1_PACED_SOURCES),
					)
		console.log(JSON.stringify(result))
		if (result.stop) process.exitCode = 1
	} catch {
		console.error(
			'STOP. Unknown coverage. Check the 16 MiB input limit, evidence shape, backup day, schema and trusted seal.',
		)
		process.exitCode = 1
	}
}
