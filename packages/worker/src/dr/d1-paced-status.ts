import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import {
	readLatestD1PacedRestoreDrill,
	type D1PacedRestoreDrillProgress,
} from '#worker/dr/d1-paced-restore-drill-progress.ts'
import {
	pacedD1ForceFullBaseRequestKey,
	pacedD1RetentionTierForDay,
	pacedD1SealedManifestKey,
	pacedD1StagingManifestKey,
	pacedD1StagingNightMetaKey,
	pacedD1StagingProgressKey,
	parsePacedD1ProgressCursor,
} from '@kody-internal/shared/backup-d1-paced.ts'
import { parseBackupFullManifest } from '@kody-internal/shared/backup-full-manifest.ts'
import {
	assertBackupDay,
	sealedFullManifestKey,
} from '@kody-internal/shared/backup-staging.ts'
import { isRecord } from '@kody-internal/shared/is-record.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	createDrBackupS3Client,
	readDrBackupS3Config,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import { choosePacedD1NightMode } from './d1-paced-night-mode.ts'
import { claimD1PacedBackupLease } from '#worker/dr/d1-paced-backup-lease.ts'
import { pacedD1SealProgressKey } from '#worker/dr/d1-paced-backup-seal.ts'
import {
	parseD1PacedSources,
	resolvePacedD1Binding,
} from '#worker/dr/d1-paced-backup-sources.ts'

export const d1PacedStatusPath = '/__maintenance/dr-paced-status'
export const d1PacedForceFullBasePath =
	'/__maintenance/dr-paced-force-full-base'

type D1PacedSourceStatus = {
	binding: string
	name: string
	id: string
	bound: boolean
	stagingPresent: boolean
	sealedPresent: boolean
	stagingKey: string
	sealedKey: string
}

export type D1PacedStatusPayload = {
	ok: true
	configured: boolean
	day: string
	tier: 'daily' | 'weekly'
	sources: Array<D1PacedSourceStatus>
	stagingPresentCount: number
	sealedPresentCount: number
	boundCount: number
	/** Latest weekly restore drill run with per-source progress (APP_DB). */
	restoreDrill: D1PacedRestoreDrillProgress | null
}

type DrWalkCursorFrontier = {
	startedAt: string
	completedTablesCount: number
	sealedTablesCount: number
	currentTable: string | null
	lastRowid: number | null
	partCount: number
	revision: number
	walkComplete: boolean
}

type DrSealCursorFrontier = {
	tableIndex: number
	phase: 'table' | 'validate-index' | 'copy-parts'
	partIndex: number
}

type DrSealSourceStatus = D1PacedSourceStatus & {
	walkCursor: DrWalkCursorFrontier | null
	sealCursor: DrSealCursorFrontier | null
}

type DrFullManifestStatus = {
	key: string
	present: boolean
	valid: boolean
	sealedAt: string | null
	buildCommit: string | null
	d1PacedSourcesCount: number | null
	error: string | null
}

type DrSealStatusPayload = {
	ok: true
	configured: boolean
	day: string
	tier: 'daily' | 'weekly'
	sources: Array<DrSealSourceStatus>
	stagingPresentCount: number
	sealedPresentCount: number
	boundCount: number
	fullManifest: DrFullManifestStatus
	/** Latest weekly restore drill run with per-source progress (APP_DB). */
	restoreDrill: D1PacedRestoreDrillProgress | null
}

function parseWalkCursorFrontier(
	rawText: string | undefined,
): DrWalkCursorFrontier | null {
	if (rawText === undefined) return null
	try {
		const raw: unknown = JSON.parse(rawText)
		const parsed = parsePacedD1ProgressCursor(raw)
		const rawRecord = isRecord(raw) ? raw : {}
		const sealedTablesCount = Array.isArray(rawRecord.sealedTables)
			? rawRecord.sealedTables.filter((name) => typeof name === 'string').length
			: 0
		return {
			startedAt: parsed.startedAt,
			completedTablesCount: parsed.completedTables.length,
			sealedTablesCount,
			currentTable: parsed.currentTable,
			lastRowid: parsed.lastRowid,
			partCount: parsed.partCount,
			revision: parsed.revision,
			walkComplete: rawRecord.walkComplete === true,
		}
	} catch (error) {
		reportHandledError('read-dr-seal-status-walk-cursor', error)
		return null
	}
}

function parseSealCursorFrontier(
	rawText: string | undefined,
): DrSealCursorFrontier | null {
	if (rawText === undefined) return null
	try {
		const value: unknown = JSON.parse(rawText)
		if (!isRecord(value)) return null
		const { phase, tableIndex, partIndex } = value
		if (
			(phase !== 'table' &&
				phase !== 'validate-index' &&
				phase !== 'copy-parts') ||
			typeof tableIndex !== 'number' ||
			!Number.isSafeInteger(tableIndex) ||
			tableIndex < 0 ||
			typeof partIndex !== 'number' ||
			!Number.isSafeInteger(partIndex) ||
			partIndex < 0
		) {
			return null
		}
		return { tableIndex, phase, partIndex }
	} catch (error) {
		reportHandledError('read-dr-seal-status-seal-cursor', error)
		return null
	}
}

async function readFullManifestStatus(
	s3: DrBackupS3Client,
	day: string,
): Promise<DrFullManifestStatus> {
	const key = sealedFullManifestKey(day)
	let raw: { text: string; etag: string | null } | null
	try {
		raw = await s3.getText(key)
	} catch (error) {
		reportHandledError('read-dr-seal-status-full-manifest', error)
		const message = error instanceof Error ? error.message : String(error)
		return {
			key,
			present: false,
			valid: false,
			sealedAt: null,
			buildCommit: null,
			d1PacedSourcesCount: null,
			error: message.slice(0, 200),
		}
	}
	if (!raw) {
		return {
			key,
			present: false,
			valid: false,
			sealedAt: null,
			buildCommit: null,
			d1PacedSourcesCount: null,
			error: null,
		}
	}
	try {
		const manifest = parseBackupFullManifest(JSON.parse(raw.text))
		return {
			key,
			present: true,
			valid: true,
			sealedAt: manifest.payload.sealedAt,
			buildCommit: manifest.payload.buildCommit,
			d1PacedSourcesCount: manifest.payload.d1Paced.length,
			error: null,
		}
	} catch (error) {
		reportHandledError('read-dr-seal-status-full-manifest', error)
		const message = error instanceof Error ? error.message : String(error)
		return {
			key,
			present: true,
			valid: false,
			sealedAt: null,
			buildCommit: null,
			d1PacedSourcesCount: null,
			error: message.slice(0, 200),
		}
	}
}

export async function collectDrSealStatus(input: {
	env: Env
	now?: Date
	s3?: DrBackupS3Client
	day?: string
}): Promise<DrSealStatusPayload> {
	const now = input.now ?? new Date()
	const day = input.day ?? formatUtcDay(now)
	assertBackupDay(day)
	const tier = pacedD1RetentionTierForDay(day)
	const fullManifestKey = sealedFullManifestKey(day)
	const config = readDrBackupS3Config(input.env)
	if (!config) {
		return {
			ok: true,
			configured: false,
			day,
			tier,
			sources: [],
			stagingPresentCount: 0,
			sealedPresentCount: 0,
			boundCount: 0,
			fullManifest: {
				key: fullManifestKey,
				present: false,
				valid: false,
				sealedAt: null,
				buildCommit: null,
				d1PacedSourcesCount: null,
				error: null,
			},
			restoreDrill: null,
		}
	}
	const sources = parseD1PacedSources(input.env.DR_D1_PACED_SOURCES)
	const s3 = input.s3 ?? createDrBackupS3Client(config)
	const statuses: Array<DrSealSourceStatus> = []
	let stagingPresentCount = 0
	let sealedPresentCount = 0
	let boundCount = 0
	for (const source of sources) {
		const bound = resolvePacedD1Binding(input.env, source.binding) !== null
		if (bound) boundCount += 1
		const stagingKey = pacedD1StagingManifestKey(day, source.name)
		const sealedKey = pacedD1SealedManifestKey(tier, source.id, day)
		const walkProgressKey = pacedD1StagingProgressKey(day, source.name)
		const sealProgressKey = pacedD1SealProgressKey(day, source.name)
		const [staging, sealed, walkProgressRaw, sealProgressRaw] =
			await Promise.all([
				s3.head(stagingKey),
				s3.head(sealedKey),
				s3.getText(walkProgressKey),
				s3.getText(sealProgressKey),
			])
		if (staging.exists) stagingPresentCount += 1
		if (sealed.exists) sealedPresentCount += 1
		statuses.push({
			binding: source.binding,
			name: source.name,
			id: source.id,
			bound,
			stagingPresent: staging.exists,
			sealedPresent: sealed.exists,
			stagingKey,
			sealedKey,
			walkCursor: parseWalkCursorFrontier(walkProgressRaw?.text),
			sealCursor: parseSealCursorFrontier(sealProgressRaw?.text),
		})
	}
	const [fullManifest, restoreDrill] = await Promise.all([
		readFullManifestStatus(s3, day),
		readRestoreDrillProgress(input.env),
	])
	return {
		ok: true,
		configured: true,
		day,
		tier,
		sources: statuses,
		stagingPresentCount,
		sealedPresentCount,
		boundCount,
		fullManifest,
		restoreDrill,
	}
}

function formatUtcDay(date: Date) {
	return date.toISOString().slice(0, 10)
}

function readBearerToken(request: Request) {
	const auth = request.headers.get('Authorization')?.trim()
	return auth?.startsWith('Bearer ')
		? auth.slice('Bearer '.length).trim()
		: null
}

export async function collectD1PacedStatus(input: {
	env: Env
	now?: Date
	s3?: DrBackupS3Client
	day?: string
}): Promise<D1PacedStatusPayload> {
	const now = input.now ?? new Date()
	const day = input.day ?? formatUtcDay(now)
	const tier = pacedD1RetentionTierForDay(day)
	const config = readDrBackupS3Config(input.env)
	if (!config) {
		return {
			ok: true,
			configured: false,
			day,
			tier,
			sources: [],
			stagingPresentCount: 0,
			sealedPresentCount: 0,
			boundCount: 0,
			restoreDrill: null,
		}
	}
	const sources = parseD1PacedSources(input.env.DR_D1_PACED_SOURCES)
	const s3 = input.s3 ?? createDrBackupS3Client(config)
	const statuses: Array<D1PacedSourceStatus> = []
	let stagingPresentCount = 0
	let sealedPresentCount = 0
	let boundCount = 0
	for (const source of sources) {
		const bound = resolvePacedD1Binding(input.env, source.binding) !== null
		if (bound) boundCount += 1
		const stagingKey = pacedD1StagingManifestKey(day, source.name)
		const sealedKey = pacedD1SealedManifestKey(tier, source.id, day)
		const [staging, sealed] = await Promise.all([
			s3.head(stagingKey),
			s3.head(sealedKey),
		])
		if (staging.exists) stagingPresentCount += 1
		if (sealed.exists) sealedPresentCount += 1
		statuses.push({
			binding: source.binding,
			name: source.name,
			id: source.id,
			bound,
			stagingPresent: staging.exists,
			sealedPresent: sealed.exists,
			stagingKey,
			sealedKey,
		})
	}
	return {
		ok: true,
		configured: true,
		day,
		tier,
		sources: statuses,
		stagingPresentCount,
		sealedPresentCount,
		boundCount,
		restoreDrill: await readRestoreDrillProgress(input.env),
	}
}

async function readRestoreDrillProgress(env: Env) {
	try {
		return await readLatestD1PacedRestoreDrill(env.APP_DB)
	} catch (error) {
		console.warn('dr_paced_status_restore_drill_read_failed', error)
		return null
	}
}

/**
 * GET or POST with DR_RESTORE_SECRET: report per-source binding and manifest
 * presence, totals, and the latest restore drill progress.
 */
export async function handleD1PacedStatusRequest(
	request: Request,
	env: Env,
	s3?: DrBackupS3Client,
): Promise<Response> {
	if (request.method !== 'GET' && request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	const secret = env.DR_RESTORE_SECRET?.trim()
	if (!secret) {
		return new Response('DR paced status is not configured', { status: 503 })
	}
	const bearer = readBearerToken(request)
	if (bearer === null || !(await timingSafeEqualString(bearer, secret))) {
		return new Response('Unauthorized', { status: 401 })
	}
	const url = new URL(request.url)
	const dayParam = url.searchParams.get('day')?.trim()
	try {
		const payload = await collectD1PacedStatus({
			env,
			s3,
			...(dayParam ? { day: dayParam } : {}),
		})
		return Response.json(payload)
	} catch (error) {
		reportHandledError('collect-d1-paced-status', error)
		return Response.json(
			{
				ok: false,
				error: error instanceof Error ? error.message : String(error),
			},
			{ status: 500 },
		)
	}
}

/**
 * POST ?day=YYYY-MM-DD (today or tomorrow UTC): request a full base.
 * Returns 409 if the backup lane is leased or a source has night metadata.
 */
export async function handleD1PacedForceFullBaseRequest(
	request: Request,
	env: Env,
	s3?: DrBackupS3Client,
	now: Date = new Date(),
): Promise<Response> {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	const secret = env.DR_RESTORE_SECRET?.trim()
	if (!secret) {
		return new Response('DR paced status is not configured', { status: 503 })
	}
	const bearer = readBearerToken(request)
	if (bearer === null || !(await timingSafeEqualString(bearer, secret))) {
		return new Response('Unauthorized', { status: 401 })
	}
	const config = readDrBackupS3Config(env)
	if (!config) {
		return new Response('DR paced backup is not configured', { status: 503 })
	}
	const day = new URL(request.url).searchParams.get('day')?.trim() ?? ''
	try {
		assertBackupDay(day)
	} catch {
		return Response.json(
			{ ok: false, error: 'day must be YYYY-MM-DD' },
			{ status: 400 },
		)
	}
	const today = formatUtcDay(now)
	const tomorrow = formatUtcDay(new Date(now.getTime() + 86_400_000))
	if (day !== today && day !== tomorrow) {
		return Response.json(
			{ ok: false, error: `day must be ${today} or ${tomorrow}` },
			{ status: 400 },
		)
	}
	// Use the same lease as the backup tick when checking night metadata.
	const lease = await claimD1PacedBackupLease(env.APP_DB)
	if (lease === null) {
		return Response.json(
			{ ok: false, error: 'a paced backup tick is running; retry shortly' },
			{ status: 409 },
		)
	}
	try {
		const client = s3 ?? createDrBackupS3Client(config)
		const sources = parseD1PacedSources(env.DR_D1_PACED_SOURCES)
		const started: Array<string> = []
		for (const source of sources) {
			if (await client.getText(pacedD1StagingNightMetaKey(day, source.name))) {
				started.push(source.name)
			}
		}
		if (started.length > 0) {
			return Response.json(
				{
					ok: false,
					error: `the ${day} paced night already started for ${started.join(', ')}`,
				},
				{ status: 409 },
			)
		}
		await lease.assertHeld()
		if (!(await choosePacedD1NightMode(client, day, sources, now))) {
			return Response.json(
				{
					ok: false,
					error: `the ${day} paced night already chose its backup mode`,
				},
				{ status: 409 },
			)
		}
		// Keep the original operator request for older readers and rollbacks.
		await client.put(
			pacedD1ForceFullBaseRequestKey(day),
			`${JSON.stringify({ day, requestedAt: now.toISOString() })}\n`,
			{ contentType: 'application/json' },
		)
		return Response.json({
			ok: true,
			day,
			sources: sources.map((source) => source.name),
		})
	} finally {
		await lease.release()
	}
}
