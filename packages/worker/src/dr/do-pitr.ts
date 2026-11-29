import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'

export const pitrUnavailableCode = 'pitr-unavailable'

export type DurableObjectPitrRpc = {
	getRecoveryBookmark: (input: {
		timestampMs: number
	}) => Promise<{ bookmark: string }>
	restoreToBookmark: (input: {
		bookmark: string
	}) => Promise<{ undoBookmark: string }>
}

type PitrStorage = {
	getBookmarkForTime?: (timestamp: number | Date) => Promise<string>
	onNextSessionRestoreBookmark?: (bookmark: string) => Promise<string>
}

type PitrContext = {
	storage: PitrStorage
	abort?: (reason?: string) => void
}

type PitrEnvironment = {
	SENTRY_ENVIRONMENT?: string
	WRANGLER_IS_LOCAL_DEV?: string
}

type PitrLogRecord = {
	event: 'do-pitr-restore-scheduled'
	objectKind: string
	targetBookmark: string
	undoBookmark: string
}

export class PitrUnavailableError extends Error {
	readonly code = pitrUnavailableCode

	constructor() {
		super(
			`${pitrUnavailableCode}: Durable Object point-in-time recovery is unavailable in this runtime.`,
		)
		this.name = 'PitrUnavailableError'
	}
}

function requirePitrMethod<Args extends Array<unknown>, Result>(
	method: ((...args: Args) => Result) | undefined,
): Effect.Effect<(...args: Args) => Result, PitrUnavailableError> {
	if (typeof method !== 'function') {
		return Effect.fail(new PitrUnavailableError())
	}
	return Effect.succeed(method)
}

function assertTimestampMs(timestampMs: number): Effect.Effect<number, Error> {
	if (!Number.isFinite(timestampMs) || !Number.isSafeInteger(timestampMs)) {
		return Effect.fail(new Error('timestampMs must be a finite safe integer.'))
	}
	return Effect.succeed(timestampMs)
}

function assertBookmark(bookmark: string): Effect.Effect<string, Error> {
	if (typeof bookmark !== 'string' || bookmark.trim().length === 0) {
		return Effect.fail(new Error('bookmark must be a non-empty string.'))
	}
	return Effect.succeed(bookmark)
}

function safeLogPitrRestore(
	record: PitrLogRecord,
	logger: Pick<Console, 'log'>,
): void {
	logger.log(JSON.stringify(record))
}

function assertPitrEnvironmentAvailable(
	environment: PitrEnvironment | undefined,
): Effect.Effect<void, PitrUnavailableError> {
	if (
		environment?.WRANGLER_IS_LOCAL_DEV === 'true' ||
		environment?.SENTRY_ENVIRONMENT === 'test'
	) {
		return Effect.fail(new PitrUnavailableError())
	}
	return Effect.void
}

const pitrStorageTimeout = Duration.infinity

export const getRecoveryBookmark = Effect.fn('do-pitr.getRecoveryBookmark')(
	function* (
		ctx: PitrContext,
		input: { timestampMs: number },
		options: { environment?: PitrEnvironment } = {},
	) {
		yield* assertPitrEnvironmentAvailable(options.environment)
		const getBookmarkForTime = yield* requirePitrMethod(
			ctx.storage.getBookmarkForTime,
		)
		const timestampMs = yield* assertTimestampMs(input.timestampMs)
		const bookmark = yield* outbound(
			'do-pitr.getBookmarkForTime',
			() => getBookmarkForTime.call(ctx.storage, timestampMs),
			{ timeout: pitrStorageTimeout },
		)
		return { bookmark }
	},
)

/**
 * Queues a PITR restore and returns its only undo handle before resetting the
 * object. `ctx.abort()` cannot return an RPC value, so the reset is deferred to
 * the next task after the resolved RPC result has been handed to the runtime.
 */
export const restoreToBookmark = Effect.fn('do-pitr.restoreToBookmark')(
	function* (
		ctx: PitrContext,
		input: { bookmark: string },
		options: {
			objectKind: string
			environment?: PitrEnvironment
			logger?: Pick<Console, 'log'>
			scheduleAbort?: (abort: () => void) => void
		},
	) {
		yield* assertPitrEnvironmentAvailable(options.environment)
		const onNextSessionRestoreBookmark = yield* requirePitrMethod(
			ctx.storage.onNextSessionRestoreBookmark,
		)
		const abort = yield* requirePitrMethod(ctx.abort)
		const targetBookmark = yield* assertBookmark(input.bookmark)
		const undoBookmark = yield* outbound(
			'do-pitr.onNextSessionRestoreBookmark',
			() => onNextSessionRestoreBookmark.call(ctx.storage, targetBookmark),
			{ timeout: pitrStorageTimeout },
		)
		safeLogPitrRestore(
			{
				event: 'do-pitr-restore-scheduled',
				objectKind: options.objectKind,
				targetBookmark,
				undoBookmark,
			},
			options.logger ?? console,
		)
		const reset = () => {
			abort.call(ctx, 'Applying scheduled Durable Object PITR restore.')
		}
		if (options.scheduleAbort) {
			options.scheduleAbort(reset)
		} else {
			// Reset on a later task, after the RPC result has been handed back.
			yield* Effect.forkDetach(
				Effect.sleep(Duration.millis(1)).pipe(
					Effect.andThen(Effect.sync(reset)),
				),
			)
		}
		return { undoBookmark }
	},
)
