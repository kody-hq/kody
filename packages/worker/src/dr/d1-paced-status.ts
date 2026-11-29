import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import * as Clock from 'effect/Clock'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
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
} from '@kody-internal/shared/backup-d1-paced.ts'
import { assertBackupDay } from '@kody-internal/shared/backup-staging.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	createDrBackupS3Client,
	readDrBackupS3Config,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import { claimD1PacedBackupLease } from '#worker/dr/d1-paced-backup-lease.ts'
import { isD1PacedBackupConfigured } from '#worker/dr/d1-paced-backup-schedule.ts'
import {
	parseD1PacedSources,
	resolvePacedD1Binding,
} from '#worker/dr/d1-paced-backup-sources.ts'

export const d1PacedStatusPath = '/__maintenance/dr-paced-status'
export const d1PacedForceFullBasePath =
	'/__maintenance/dr-paced-force-full-base'

export type D1PacedSourceStatus = {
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

function formatUtcDay(date: Date) {
	return date.toISOString().slice(0, 10)
}

function readBearerToken(request: Request) {
	const auth = request.headers.get('Authorization')?.trim()
	return auth?.startsWith('Bearer ')
		? auth.slice('Bearer '.length).trim()
		: null
}

export const collectD1PacedStatus = Effect.fn(
	'd1-paced-status.collectD1PacedStatus',
)(function* (input: {
	env: Env
	now?: Date
	s3?: DrBackupS3Client
	day?: string
}): Effect.fn.Return<D1PacedStatusPayload, unknown> {
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const day = input.day ?? formatUtcDay(now)
	const tier = pacedD1RetentionTierForDay(day)
	const configured = isD1PacedBackupConfigured(input.env)
	if (!configured) {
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
		const [staging, sealed] = yield* Effect.all(
			[s3.head(stagingKey), s3.head(sealedKey)],
			{ concurrency: 'unbounded' },
		)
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
		restoreDrill: yield* readRestoreDrillProgress(input.env),
	}
})

const readRestoreDrillProgress = Effect.fn(
	'd1-paced-status.readRestoreDrillProgress',
)(function* (env: Env) {
	const tried = yield* Effect.gen(function* () {
		return {
			done: true as const,
			value: yield* readLatestD1PacedRestoreDrill(env.APP_DB),
		}
	}).pipe(
		recoverThrown((error) =>
			Effect.sync(() => {
				console.warn('dr_paced_status_restore_drill_read_failed', error)
				return { done: true as const, value: null }
			}),
		),
	)
	return tried.value
})

/**
 * Operator-facing GET (also accepts POST) returning paced staging/sealed
 * presence counts per configured source. Reuses DR_RESTORE_SECRET.
 */
export const handleD1PacedStatusRequest = Effect.fn(
	'd1-paced-status.handleD1PacedStatusRequest',
)(function* (
	request: Request,
	env: Env,
	s3?: DrBackupS3Client,
): Effect.fn.Return<Response, unknown> {
	if (request.method !== 'GET' && request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	const secret = env.DR_RESTORE_SECRET?.trim()
	if (!secret) {
		return new Response('DR paced status is not configured', { status: 503 })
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
	const url = new URL(request.url)
	const dayParam = url.searchParams.get('day')?.trim()
	const tried2 = yield* Effect.gen(function* () {
		const payload = yield* collectD1PacedStatus({
			env,
			s3,
			...(dayParam ? { day: dayParam } : {}),
		})
		return { done: true as const, value: Response.json(payload) }
	}).pipe(
		recoverThrown((error) =>
			Effect.sync(() => {
				return {
					done: true as const,
					value: Response.json(
						{
							ok: false,
							error: error instanceof Error ? error.message : String(error),
						},
						{ status: 500 },
					),
				}
			}),
		),
	)
	return tried2.value
})

/**
 * POST ?day=YYYY-MM-DD: the paced lane cuts a full base for that night
 * instead of deltas. Refused once any source has started the night.
 */
export const handleD1PacedForceFullBaseRequest = Effect.fn(
	'd1-paced-status.handleD1PacedForceFullBaseRequest',
)(function* (
	request: Request,
	env: Env,
	s3?: DrBackupS3Client,
	nowInput?: Date,
): Effect.fn.Return<Response, unknown> {
	const now = nowInput ?? new Date(yield* Clock.currentTimeMillis)
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	const secret = env.DR_RESTORE_SECRET?.trim()
	if (!secret) {
		return new Response('DR paced status is not configured', { status: 503 })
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
	const config = readDrBackupS3Config(env)
	if (!isD1PacedBackupConfigured(env) || !config) {
		return new Response('DR paced backup is not configured', { status: 503 })
	}
	const day = new URL(request.url).searchParams.get('day')?.trim() ?? ''
	const tried3 = yield* Effect.sync(() => {
		assertBackupDay(day)
		return { done: false as const }
	}).pipe(
		recoverThrown(() =>
			Effect.sync(() => {
				return {
					done: true as const,
					value: Response.json(
						{ ok: false, error: 'day must be YYYY-MM-DD' },
						{ status: 400 },
					),
				}
			}),
		),
	)
	if (tried3.done) return tried3.value
	const today = formatUtcDay(now)
	const tomorrow = formatUtcDay(new Date(now.getTime() + 86_400_000))
	if (day !== today && day !== tomorrow) {
		return Response.json(
			{ ok: false, error: `day must be ${today} or ${tomorrow}` },
			{ status: 400 },
		)
	}
	// Holding the backup lane lease means no tick can create night metadata
	// between the check below and the request write.
	const lease = yield* claimD1PacedBackupLease(env.APP_DB)
	if (lease === null) {
		return Response.json(
			{ ok: false, error: 'a paced backup tick is running; retry shortly' },
			{ status: 409 },
		)
	}
	const client = s3 ?? createDrBackupS3Client(config)
	const sources = parseD1PacedSources(env.DR_D1_PACED_SOURCES)
	const attempt = yield* Effect.exit(
		Effect.gen(function* () {
			const started: Array<string> = []
			for (const source of sources) {
				if (
					yield* client.getText(pacedD1StagingNightMetaKey(day, source.name))
				) {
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
			yield* lease.assertHeld()
			yield* client.put(
				pacedD1ForceFullBaseRequestKey(day),
				`${JSON.stringify({ day, requestedAt: now.toISOString() })}\n`,
				{ contentType: 'application/json' },
			)
			return null
		}),
	)
	yield* lease.release()
	const conflict = yield* attempt
	if (conflict) return conflict
	return Response.json({
		ok: true,
		day,
		sources: sources.map((source) => source.name),
	})
})
