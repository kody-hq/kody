import * as Duration from 'effect/Duration'
import {
	outboundCause,
	durableObject,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import * as Clock from 'effect/Clock'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	assertBackupDay,
	type MailboxIndex,
	type OwnerIndexEntry,
} from '@kody-internal/shared/backup-staging.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { timingSafeEqualString } from '@kody-internal/shared/timing-safe.ts'
import {
	emailAttachmentBlobKey,
	emailRawMimeKey,
} from '#worker/email/blob-keys.ts'
import { mailboxRpc } from '#worker/email/mailbox-client.ts'
import {
	mailboxUpsertDeliveryEventsMax,
	type MailboxAttachmentInput,
	type MailboxAttachmentRecord,
	type MailboxCountResult,
	type MailboxDeliveryEventInput,
	type MailboxDeliveryEventRecord,
	type MailboxExportRow,
	type MailboxMessageInput,
	type MailboxMessageRecord,
	type MailboxRpc,
	type MailboxThreadInput,
	type MailboxThreadRecord,
} from '#worker/email/mailbox-types.ts'
import { MaintenanceFailureError } from '#worker/maintenance-handler.ts'
import {
	createDrBackupS3Client,
	readDrBackupS3Config,
	type DrBackupS3Client,
} from '#worker/dr/backup-s3.ts'
import {
	loadVerifiedMailboxDumpText,
	loadVerifiedMailboxIndex,
} from '#worker/dr/mailbox-import-media.ts'
import {
	parseMailboxDumpRows,
	summarizeMailboxDump,
	type MailboxDumpRowKind,
	type MailboxDumpRowOf,
	type MailboxDumpSummary,
} from '#worker/dr/mailbox-import-snapshot.ts'
import { sha256Hex } from '#worker/dr/sha256.ts'

export const mailboxImportRunTimeBudgetMs = 20_000
export const mailboxImportReplaceConfirmation =
	'PURGE NON-EMPTY TARGET MAILBOXES'
export const mailboxImportDrillOwnerPrefix = '__mailbox-drill__:'
const mailboxImportPreflightOwnerPrefix = '__mailbox-import-preflight__:'

const mailboxImportCursorVersion = 1 as const

type MailboxImportPhase =
	| 'prepare'
	| 'preflight-threads'
	| 'preflight-messages'
	| 'preflight-delivery-events'
	| 'preflight-verify'
	| 'threads'
	| 'messages'
	| 'delivery-events'
	| 'verify'
	| 'done'

export type MailboxImportOwnerSelection = 'all-from-index' | Array<string>
export type MailboxImportConflictPolicy = 'refuse' | 'replace'

type MailboxImportCursor = {
	version: typeof mailboxImportCursorVersion
	day: string
	requestFingerprint: string
	ownerIndex: number
	phase: MailboxImportPhase
	rowIndex: number
	ownersPassed: number
	ownersMismatched: number
	ownersReplaced: number
}

export type MailboxImportOwnerResult = {
	sourceOwnerId: string
	targetOwnerId: string
	expected: MailboxCountResult
	actual: MailboxCountResult
	matches: boolean
	drill: boolean
}

export type MailboxImportTickResult = {
	done: boolean
	verified: boolean
	nextCursor?: string
	progress: {
		day: string
		phase: MailboxImportPhase
		ownerIndex: number
		totalOwners: number
		ownersPassed: number
		ownersMismatched: number
		ownersReplaced: number
		rowsProcessed: number
	}
	ownerResults: Array<MailboxImportOwnerResult>
	warnings: Array<string>
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function failure(
	message: string,
	progress: MailboxImportTickResult['progress'] | null = null,
): MaintenanceFailureError {
	return new MaintenanceFailureError(message, { progress, warnings: [] })
}

function requireNonNegativeInteger(value: unknown, field: string): number {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw failure(`invalid cursor field ${field}`)
	}
	return value
}

type MailboxOwnerDump = { ownerId: string; parts: Array<OwnerIndexEntry> }

type MailboxDumpReader = MailboxDumpSummary & {
	forEachRow<K extends MailboxDumpRowKind>(
		kind: K,
		from: number,
		visit: (row: MailboxDumpRowOf<K>) => Effect.Effect<boolean, unknown>,
	): Effect.Effect<void, unknown>
}

/** Reads one verified part at a time; rows stream instead of loading whole. */
const openMailboxDump = Effect.fn('mailbox-importer.openMailboxDump')(
	function* (
		s3: DrBackupS3Client,
		day: string,
		owner: MailboxOwnerDump,
		sourceOwnerId: OwnerId,
	): Effect.fn.Return<MailboxDumpReader, unknown> {
		const loadPart = Effect.fnUntraced(function* (index: number) {
			const part = owner.parts[index]!
			const text = yield* loadVerifiedMailboxDumpText({
				s3,
				day,
				ownerId: owner.ownerId,
				parts: [part],
			})
			return parseMailboxDumpRows(text, part.entryCount)
		})
		const summary = yield* summarizeMailboxDump({
			partCount: owner.parts.length,
			loadPart,
			onRow: (row) => assertCanonicalDumpBlobKey(row, sourceOwnerId),
		})
		return {
			...summary,
			forEachRow<K extends MailboxDumpRowKind>(
				kind: K,
				from: number,
				visit: (row: MailboxDumpRowOf<K>) => Effect.Effect<boolean, unknown>,
			) {
				return Effect.gen(function* () {
					let kindIndex = 0
					for (let index = 0; index < owner.parts.length; index += 1) {
						const inPart = summary.partCounts[index]![kind]
						if (kindIndex + inPart <= from) {
							kindIndex += inPart
							continue
						}
						for (const row of yield* loadPart(index)) {
							if (row.kind !== kind) continue
							if (
								kindIndex >= from &&
								!(yield* visit(row.row as MailboxDumpRowOf<K>))
							) {
								return
							}
							kindIndex += 1
						}
					}
				})
			},
		}
	},
)

function groupOwnerDumps(index: MailboxIndex): Array<MailboxOwnerDump> {
	const owners: Array<MailboxOwnerDump> = []
	for (const entry of index.entries) {
		const last = owners.at(-1)
		if (last?.ownerId === entry.ownerId) last.parts.push(entry)
		else owners.push({ ownerId: entry.ownerId, parts: [entry] })
	}
	return owners
}

function selectOwners(
	index: MailboxIndex,
	selection: MailboxImportOwnerSelection,
): Array<MailboxOwnerDump> {
	const all = groupOwnerDumps(index)
	if (selection === 'all-from-index') return all
	const byOwner = new Map(all.map((owner) => [owner.ownerId, owner]))
	return selection.map((ownerId) => {
		const entry = byOwner.get(ownerId)
		if (!entry) {
			throw failure(
				`requested owner ${ownerId} is absent from the mailbox index`,
			)
		}
		return entry
	})
}

function targetOwnerId(
	sourceOwnerId: OwnerId,
	day: string,
	drill: boolean,
): OwnerId {
	// Drill names are a prefix plus the source id. Non-drill restores use the
	// source id bytes. Neither path trims.
	const name = drill
		? `${mailboxImportDrillOwnerPrefix}${day}:${encodeURIComponent(sourceOwnerId)}`
		: sourceOwnerId
	return name as OwnerId
}

function preflightOwnerId(sourceOwnerId: string, day: string): OwnerId {
	return `${mailboxImportPreflightOwnerPrefix}${day}:${encodeURIComponent(sourceOwnerId)}` as OwnerId
}

function mailboxThreadInput(thread: MailboxThreadRecord): MailboxThreadInput {
	return {
		...thread,
		subjectNormalized: thread.subjectNormalized ?? '',
	}
}

function mailboxMessageInput(
	message: MailboxMessageRecord,
	drillTarget: OwnerId | null,
): MailboxMessageInput {
	return {
		...message,
		fromAddress: message.fromAddress ?? '',
		subject: message.subject ?? '',
		headers: message.headers ?? {},
		rawSize: message.rawSize ?? 0,
		rawMimeKey:
			drillTarget !== null && message.rawMimeKey !== null
				? emailRawMimeKey(drillTarget, message.id)
				: message.rawMimeKey,
	}
}

function mailboxAttachmentInput(
	attachment: MailboxAttachmentRecord,
	drillTarget: OwnerId | null,
): MailboxAttachmentInput {
	return {
		...attachment,
		contentType: attachment.contentType ?? 'application/octet-stream',
		storageKey:
			drillTarget !== null && attachment.storageKind === 'external'
				? emailAttachmentBlobKey(
						drillTarget,
						attachment.messageId,
						attachment.id,
					)
				: attachment.storageKey,
	}
}

function mailboxDeliveryEventInput(
	event: MailboxDeliveryEventRecord,
): MailboxDeliveryEventInput {
	return {
		...event,
		provider: event.provider ?? 'kody',
	}
}

const restoreThread = Effect.fn('mailbox-importer.restoreThread')(
	function* (input: {
		mailbox: MailboxRpc
		ownerId: OwnerId
		thread: MailboxThreadRecord
		progress: MailboxImportTickResult['progress']
	}): Effect.fn.Return<void, unknown> {
		const result = yield* durableObject(
			'mailbox-importer.upsertMessageGraph',
			() =>
				input.mailbox.upsertMessageGraph({
					ownerId: input.ownerId,
					thread: mailboxThreadInput(input.thread),
					message: null,
					restore: true,
				}),
		).pipe(Effect.mapError(outboundCause))
		if (!result.accepted) {
			throw failure(
				`Mailbox rejected restored thread ${input.thread.id}`,
				input.progress,
			)
		}
	},
)

const restoreMessage = Effect.fn('mailbox-importer.restoreMessage')(
	function* (input: {
		mailbox: MailboxRpc
		ownerId: OwnerId
		message: MailboxMessageRecord
		attachments: Array<MailboxAttachmentRecord>
		blobOwnerId: OwnerId | null
		progress: MailboxImportTickResult['progress']
	}): Effect.fn.Return<number, unknown> {
		const message = mailboxMessageInput(input.message, input.blobOwnerId)
		const attachments = input.attachments.map((attachment) =>
			mailboxAttachmentInput(attachment, input.blobOwnerId),
		)
		const result = yield* durableObject(
			'mailbox-importer.upsertMessageGraph',
			() =>
				input.mailbox.upsertMessageGraph({
					ownerId: input.ownerId,
					message,
					attachments,
					restore: true,
				}),
		).pipe(Effect.mapError(outboundCause))
		if (!result.accepted) {
			throw failure(
				`Mailbox rejected restored message ${message.id}`,
				input.progress,
			)
		}
		return 1 + attachments.length
	},
)

const restoreDeliveryEvents = Effect.fn(
	'mailbox-importer.restoreDeliveryEvents',
)(function* (input: {
	mailbox: MailboxRpc
	ownerId: OwnerId
	events: Array<MailboxDeliveryEventRecord>
	progress: MailboxImportTickResult['progress']
}): Effect.fn.Return<number, unknown> {
	const events = input.events.map(mailboxDeliveryEventInput)
	const result = yield* durableObject(
		'mailbox-importer.upsertDeliveryEvents',
		() =>
			input.mailbox.upsertDeliveryEvents({
				ownerId: input.ownerId,
				events,
				restore: true,
			}),
	).pipe(Effect.mapError(outboundCause))
	const rejected = result.results.find((item) => !item.accepted)
	if (result.results.length !== events.length || rejected) {
		throw failure(
			`Mailbox rejected restored delivery event ${rejected?.eventId ?? 'unknown'}`,
			input.progress,
		)
	}
	return events.length
})

function mailboxCountsEqual(
	left: MailboxCountResult,
	right: MailboxCountResult,
): boolean {
	return (
		left.threads === right.threads &&
		left.messages === right.messages &&
		left.attachments === right.attachments &&
		left.deliveryEvents === right.deliveryEvents
	)
}

function assertCanonicalDumpBlobKey(
	row: MailboxExportRow,
	sourceOwnerId: OwnerId,
): void {
	if (row.kind === 'message') {
		const message = row.row
		const expectedRawMimeKey = emailRawMimeKey(sourceOwnerId, message.id)
		if (
			(message.direction === 'inbound' &&
				message.rawMimeKey !== expectedRawMimeKey) ||
			(message.direction === 'outbound' &&
				message.rawMimeKey !== null &&
				message.rawMimeKey !== expectedRawMimeKey)
		) {
			throw failure(`mailbox dump has a non-canonical raw MIME key`)
		}
	}
	if (row.kind === 'attachment') {
		const attachment = row.row
		const expectedAttachmentKey = emailAttachmentBlobKey(
			sourceOwnerId,
			attachment.messageId,
			attachment.id,
		)
		if (
			(attachment.storageKind === 'external' &&
				attachment.storageKey !== expectedAttachmentKey) ||
			(attachment.storageKind !== 'external' && attachment.storageKey !== null)
		) {
			throw failure(`mailbox dump has a non-canonical attachment key`)
		}
	}
}

function cursorSecret(env: Env): string {
	const secret = env.DR_RESTORE_SECRET?.trim()
	if (!secret) throw failure('Mailbox import cursor signing is not configured')
	return secret
}

const cursorSignature = Effect.fn('mailbox-importer.cursorSignature')(
	function* (
		payload: string,
		secret: string,
	): Effect.fn.Return<string, unknown> {
		const key = yield* outbound(
			'mailbox-importer.importKey',
			() =>
				crypto.subtle.importKey(
					'raw',
					new TextEncoder().encode(secret),
					{ name: 'HMAC', hash: 'SHA-256' },
					false,
					['sign'],
				),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		const signature = new Uint8Array(
			yield* outbound(
				'mailbox-importer.sign',
				() =>
					crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause)),
		)
		return btoa(String.fromCharCode(...signature))
	},
)

const encodeCursor = Effect.fn('mailbox-importer.encodeCursor')(function* (
	cursor: MailboxImportCursor,
	secret: string,
): Effect.fn.Return<string, unknown> {
	const payload = btoa(JSON.stringify(cursor))
	return `${payload}.${yield* cursorSignature(payload, secret)}`
})

const decodeCursor = Effect.fn('mailbox-importer.decodeCursor')(function* (
	raw: string | undefined,
	day: string,
	requestFingerprint: string,
	secret: string,
): Effect.fn.Return<MailboxImportCursor, unknown> {
	if (!raw) {
		return {
			version: mailboxImportCursorVersion,
			day,
			requestFingerprint,
			ownerIndex: 0,
			phase: 'prepare',
			rowIndex: 0,
			ownersPassed: 0,
			ownersMismatched: 0,
			ownersReplaced: 0,
		}
	}
	const tried = yield* Effect.gen(function* () {
		const parts = raw.split('.')
		if (parts.length !== 2 || !parts[0] || !parts[1]) {
			throw new Error('cursor signature is missing')
		}
		const [payload, signature] = parts as [string, string]
		const expectedSignature = yield* cursorSignature(payload, secret)
		if (!(yield* timingSafeEqualString(signature, expectedSignature))) {
			throw new Error('cursor signature is invalid')
		}
		const value = JSON.parse(atob(payload)) as unknown
		if (
			!isRecord(value) ||
			value.version !== mailboxImportCursorVersion ||
			value.day !== day ||
			value.requestFingerprint !== requestFingerprint ||
			(value.phase !== 'prepare' &&
				value.phase !== 'preflight-threads' &&
				value.phase !== 'preflight-messages' &&
				value.phase !== 'preflight-delivery-events' &&
				value.phase !== 'preflight-verify' &&
				value.phase !== 'threads' &&
				value.phase !== 'messages' &&
				value.phase !== 'delivery-events' &&
				value.phase !== 'verify' &&
				value.phase !== 'done')
		) {
			throw new Error('cursor does not match this import request')
		}
		return {
			done: true as const,
			value: {
				version: mailboxImportCursorVersion,
				day,
				requestFingerprint,
				ownerIndex: requireNonNegativeInteger(value.ownerIndex, 'ownerIndex'),
				phase: value.phase,
				rowIndex: requireNonNegativeInteger(value.rowIndex, 'rowIndex'),
				ownersPassed: requireNonNegativeInteger(
					value.ownersPassed,
					'ownersPassed',
				),
				ownersMismatched: requireNonNegativeInteger(
					value.ownersMismatched,
					'ownersMismatched',
				),
				ownersReplaced: requireNonNegativeInteger(
					value.ownersReplaced,
					'ownersReplaced',
				),
			} satisfies MailboxImportCursor,
		}
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				if (error instanceof MaintenanceFailureError)
					return yield* Effect.fail(error)
				return yield* Effect.fail(
					failure(`Invalid mailbox import cursor: ${getErrorMessage(error)}`),
				)
			}),
		),
	)
	return tried.value
})

function validateCursorProgress(
	cursor: MailboxImportCursor,
	totalOwners: number,
): void {
	if (cursor.ownersPassed + cursor.ownersMismatched !== cursor.ownerIndex) {
		throw failure('mailbox import cursor owner counters are inconsistent')
	}
	if (
		cursor.ownersReplaced >
		cursor.ownerIndex +
			(cursor.phase === 'prepare' || cursor.phase === 'done' ? 0 : 1)
	) {
		throw failure('mailbox import cursor replacement counter is inconsistent')
	}
	if (cursor.phase === 'done') {
		if (cursor.ownerIndex !== totalOwners || cursor.rowIndex !== 0) {
			throw failure('mailbox import cursor reached done before all owners')
		}
		return
	}
	if (cursor.ownerIndex >= totalOwners && totalOwners > 0) {
		throw failure('mailbox import cursor ownerIndex exceeds selected owners')
	}
	if (
		(cursor.phase === 'prepare' ||
			cursor.phase === 'preflight-verify' ||
			cursor.phase === 'verify') &&
		cursor.rowIndex !== 0
	) {
		throw failure(`${cursor.phase} cursor cannot have a row offset`)
	}
}

function validateCursorRowIndex(
	cursor: MailboxImportCursor,
	dump: { counts: MailboxCountResult },
): void {
	let maximum = 0
	switch (cursor.phase) {
		case 'prepare':
		case 'preflight-verify':
		case 'verify':
		case 'done':
			maximum = 0
			break
		case 'preflight-threads':
		case 'threads':
			maximum = dump.counts.threads
			break
		case 'preflight-messages':
		case 'messages':
			maximum = dump.counts.messages
			break
		case 'preflight-delivery-events':
		case 'delivery-events':
			maximum = dump.counts.deliveryEvents
			break
		default: {
			const exhaustive: never = cursor.phase
			throw failure(`Unhandled mailbox import phase: ${String(exhaustive)}`)
		}
	}
	if (cursor.rowIndex > maximum) {
		throw failure(`mailbox import cursor rowIndex exceeds ${cursor.phase} rows`)
	}
}

const requestFingerprint = Effect.fn('mailbox-importer.requestFingerprint')(
	function* (input: {
		day: string
		mediaIdentity: string
		owners: MailboxImportOwnerSelection
		conflictPolicy: MailboxImportConflictPolicy
		replaceConfirmation: string | null
		drill: boolean
	}): Effect.fn.Return<string, unknown> {
		return yield* sha256Hex(JSON.stringify(input))
	},
)

function progressFor(
	cursor: MailboxImportCursor,
	totalOwners: number,
	rowsProcessed: number,
): MailboxImportTickResult['progress'] {
	return {
		day: cursor.day,
		phase: cursor.phase,
		ownerIndex: cursor.ownerIndex,
		totalOwners,
		ownersPassed: cursor.ownersPassed,
		ownersMismatched: cursor.ownersMismatched,
		ownersReplaced: cursor.ownersReplaced,
		rowsProcessed,
	}
}

export const runMailboxImportTick = Effect.fn(
	'mailbox-importer.runMailboxImportTick',
)(function* (input: {
	env: Env
	day: string
	owners: MailboxImportOwnerSelection
	conflictPolicy?: MailboxImportConflictPolicy
	replaceConfirmation?: string
	drill?: boolean
	cursor?: string
	timeBudgetMs?: number
	s3?: DrBackupS3Client
}): Effect.fn.Return<MailboxImportTickResult, unknown> {
	assertBackupDay(input.day)
	const conflictPolicy = input.conflictPolicy ?? 'refuse'
	if (conflictPolicy !== 'refuse' && conflictPolicy !== 'replace') {
		throw failure('conflictPolicy must be "refuse" or "replace"')
	}
	const replaceConfirmation = input.replaceConfirmation ?? null
	if (
		conflictPolicy === 'replace' &&
		replaceConfirmation !== mailboxImportReplaceConfirmation
	) {
		throw failure(
			`replace requires replaceConfirmation: "${mailboxImportReplaceConfirmation}"`,
		)
	}
	if (conflictPolicy === 'refuse' && replaceConfirmation !== null) {
		throw failure(
			'replaceConfirmation is only valid with conflictPolicy "replace"',
		)
	}
	const drill = input.drill ?? false
	const signingSecret = cursorSecret(input.env)
	const config = readDrBackupS3Config(input.env)
	if (!input.s3 && !config) {
		throw failure('DR backup credentials are not configured')
	}
	const s3 = input.s3 ?? createDrBackupS3Client(config!)
	const { index, mediaIdentity } = yield* loadVerifiedMailboxIndex({
		s3,
		env: input.env,
		day: input.day,
	})
	const fingerprint = yield* requestFingerprint({
		day: input.day,
		mediaIdentity,
		owners: input.owners,
		conflictPolicy,
		replaceConfirmation,
		drill,
	})
	const cursor = yield* decodeCursor(
		input.cursor,
		input.day,
		fingerprint,
		signingSecret,
	)
	const owners = selectOwners(index, input.owners)
	validateCursorProgress(cursor, owners.length)

	const startedAtMs = yield* Clock.currentTimeMillis
	const timeBudgetMs = input.timeBudgetMs ?? mailboxImportRunTimeBudgetMs
	const ownerResults: Array<MailboxImportOwnerResult> = []
	const warnings: Array<string> = []
	let rowsProcessed = 0
	const wallClock = yield* Clock.Clock
	const budgetExhausted = () =>
		wallClock.currentTimeMillisUnsafe() - startedAtMs >= timeBudgetMs

	while (cursor.ownerIndex < owners.length && cursor.phase !== 'done') {
		const owner = owners[cursor.ownerIndex]!
		const sourceOwnerId = owner.ownerId as OwnerId
		const dump = yield* openMailboxDump(s3, input.day, owner, sourceOwnerId)
		validateCursorRowIndex(cursor, dump)
		const target = targetOwnerId(sourceOwnerId, input.day, drill)
		const preflightId = preflightOwnerId(sourceOwnerId, input.day)
		const mailbox = mailboxRpc({ env: input.env, userId: target })
		const preflightMailbox = mailboxRpc({
			env: input.env,
			userId: preflightId,
		})

		if (cursor.phase === 'prepare') {
			const current = yield* durableObject(
				'mailbox-importer.inspectRestoreState',
				() => mailbox.inspectRestoreState({ ownerId: target }),
			).pipe(Effect.mapError(outboundCause))
			const nonEmpty = !current.empty
			if (nonEmpty && conflictPolicy === 'refuse') {
				throw failure(
					`target Mailbox for ${target} is non-empty; refusing import`,
					progressFor(cursor, owners.length, rowsProcessed),
				)
			}
			if (nonEmpty) {
				const preflightState = yield* durableObject(
					'mailbox-importer.inspectRestoreState',
					() =>
						preflightMailbox.inspectRestoreState({
							ownerId: preflightId,
						}),
				).pipe(Effect.mapError(outboundCause))
				if (!preflightState.empty) {
					yield* durableObject('mailbox-importer.purge', () =>
						preflightMailbox.purge({ ownerId: preflightId }),
					).pipe(Effect.mapError(outboundCause))
				}
				cursor.phase = 'preflight-threads'
			} else {
				yield* durableObject('mailbox-importer.beginRestore', () =>
					mailbox.beginRestore({ ownerId: target }),
				).pipe(Effect.mapError(outboundCause))
				cursor.phase = 'threads'
			}
			cursor.rowIndex = 0
		}

		if (
			(cursor.phase === 'preflight-threads' || cursor.phase === 'threads') &&
			cursor.rowIndex < dump.counts.threads
		) {
			yield* dump.forEachRow('thread', cursor.rowIndex, (thread) =>
				Effect.gen(function* () {
					if (budgetExhausted()) return false
					yield* restoreThread({
						mailbox:
							cursor.phase === 'preflight-threads' ? preflightMailbox : mailbox,
						ownerId:
							cursor.phase === 'preflight-threads' ? preflightId : target,
						thread,
						progress: progressFor(cursor, owners.length, rowsProcessed),
					})
					cursor.rowIndex += 1
					rowsProcessed += 1
					return true
				}),
			)
		}
		if (
			cursor.phase === 'preflight-threads' &&
			cursor.rowIndex >= dump.counts.threads
		) {
			cursor.phase = 'preflight-messages'
			cursor.rowIndex = 0
		}
		if (cursor.phase === 'threads' && cursor.rowIndex >= dump.counts.threads) {
			cursor.phase = 'messages'
			cursor.rowIndex = 0
		}

		if (
			(cursor.phase === 'preflight-messages' || cursor.phase === 'messages') &&
			cursor.rowIndex < dump.counts.messages
		) {
			yield* dump.forEachRow('message', cursor.rowIndex, (sourceMessage) =>
				Effect.gen(function* () {
					if (budgetExhausted()) return false
					const sourceAttachments =
						dump.attachmentsByMessage.get(sourceMessage.id) ?? []
					rowsProcessed += yield* restoreMessage({
						mailbox:
							cursor.phase === 'preflight-messages'
								? preflightMailbox
								: mailbox,
						ownerId:
							cursor.phase === 'preflight-messages' ? preflightId : target,
						message: sourceMessage,
						attachments: sourceAttachments,
						blobOwnerId:
							cursor.phase === 'preflight-messages'
								? preflightId
								: drill
									? target
									: null,
						progress: progressFor(cursor, owners.length, rowsProcessed),
					})
					cursor.rowIndex += 1
					return true
				}),
			)
		}
		if (
			cursor.phase === 'preflight-messages' &&
			cursor.rowIndex >= dump.counts.messages
		) {
			cursor.phase = 'preflight-delivery-events'
			cursor.rowIndex = 0
		}
		if (
			cursor.phase === 'messages' &&
			cursor.rowIndex >= dump.counts.messages
		) {
			cursor.phase = 'delivery-events'
			cursor.rowIndex = 0
		}

		const restoreEventBatch = Effect.fnUntraced(function* (
			events: Array<MailboxDumpRowOf<'delivery_event'>>,
		) {
			rowsProcessed += yield* restoreDeliveryEvents({
				mailbox:
					cursor.phase === 'preflight-delivery-events'
						? preflightMailbox
						: mailbox,
				ownerId:
					cursor.phase === 'preflight-delivery-events' ? preflightId : target,
				events,
				progress: progressFor(cursor, owners.length, rowsProcessed),
			})
			cursor.rowIndex += events.length
		})
		if (
			(cursor.phase === 'preflight-delivery-events' ||
				cursor.phase === 'delivery-events') &&
			cursor.rowIndex < dump.counts.deliveryEvents &&
			!budgetExhausted()
		) {
			let batch: Array<MailboxDumpRowOf<'delivery_event'>> = []
			yield* dump.forEachRow('delivery_event', cursor.rowIndex, (event) =>
				Effect.gen(function* () {
					batch.push(event)
					if (batch.length < mailboxUpsertDeliveryEventsMax) return true
					yield* restoreEventBatch(batch)
					batch = []
					return !budgetExhausted()
				}),
			)
			if (batch.length > 0) yield* restoreEventBatch(batch)
		}
		if (
			cursor.phase === 'preflight-delivery-events' &&
			cursor.rowIndex >= dump.counts.deliveryEvents
		) {
			cursor.phase = 'preflight-verify'
			cursor.rowIndex = 0
		}
		if (
			cursor.phase === 'delivery-events' &&
			cursor.rowIndex >= dump.counts.deliveryEvents
		) {
			cursor.phase = 'verify'
			cursor.rowIndex = 0
		}

		if (cursor.phase === 'preflight-verify' && !budgetExhausted()) {
			const preflightCounts = yield* durableObject(
				'mailbox-importer.countMailbox',
				() =>
					preflightMailbox.countMailbox({
						restore: true,
					}),
			).pipe(Effect.mapError(outboundCause))
			if (!mailboxCountsEqual(preflightCounts, dump.counts)) {
				throw failure(
					`Mailbox restore preflight count mismatch for ${owner.ownerId}`,
					progressFor(cursor, owners.length, rowsProcessed),
				)
			}
			const current = yield* durableObject(
				'mailbox-importer.inspectRestoreState',
				() => mailbox.inspectRestoreState({ ownerId: target }),
			).pipe(Effect.mapError(outboundCause))
			if (!current.empty) {
				yield* durableObject('mailbox-importer.purge', () =>
					mailbox.purge({ ownerId: target }),
				).pipe(Effect.mapError(outboundCause))
			}
			yield* durableObject('mailbox-importer.beginRestore', () =>
				mailbox.beginRestore({ ownerId: target }),
			).pipe(Effect.mapError(outboundCause))
			cursor.ownersReplaced += 1
			cursor.phase = 'threads'
			cursor.rowIndex = 0
		}

		if (cursor.phase === 'verify' && !budgetExhausted()) {
			const priorDrillResult = drill
				? yield* durableObject('mailbox-importer.readDrillResult', () =>
						mailbox.readDrillResult({ ownerId: target }),
					).pipe(Effect.mapError(outboundCause))
				: null
			const actual =
				priorDrillResult ??
				(yield* durableObject('mailbox-importer.countMailbox', () =>
					mailbox.countMailbox({ restore: true }),
				).pipe(Effect.mapError(outboundCause)))
			const matches = mailboxCountsEqual(actual, dump.counts)
			ownerResults.push({
				sourceOwnerId: owner.ownerId,
				targetOwnerId: target,
				expected: dump.counts,
				actual,
				matches,
				drill,
			})
			if (drill && priorDrillResult === null) {
				yield* durableObject('mailbox-importer.completeDrill', () =>
					mailbox.completeDrill({ ownerId: target, result: actual }),
				).pipe(Effect.mapError(outboundCause))
			}
			if (matches) {
				cursor.ownersPassed += 1
				if (!drill)
					yield* durableObject('mailbox-importer.finalizeRestore', () =>
						mailbox.finalizeRestore({ ownerId: target }),
					).pipe(Effect.mapError(outboundCause))
			} else {
				cursor.ownersMismatched += 1
				warnings.push(`Mailbox count mismatch for ${owner.ownerId}`)
			}
			if (conflictPolicy === 'replace') {
				const preflightState = yield* durableObject(
					'mailbox-importer.inspectRestoreState',
					() =>
						preflightMailbox.inspectRestoreState({
							ownerId: preflightId,
						}),
				).pipe(Effect.mapError(outboundCause))
				if (!preflightState.empty) {
					yield* durableObject('mailbox-importer.purge', () =>
						preflightMailbox.purge({ ownerId: preflightId }),
					).pipe(Effect.mapError(outboundCause))
				}
			}
			cursor.ownerIndex += 1
			cursor.phase = cursor.ownerIndex >= owners.length ? 'done' : 'prepare'
			cursor.rowIndex = 0
		}

		if (budgetExhausted()) break
	}

	if (owners.length === 0) cursor.phase = 'done'
	const done = cursor.phase === 'done'
	return {
		done,
		verified: done && cursor.ownersMismatched === 0,
		...(done ? {} : { nextCursor: yield* encodeCursor(cursor, signingSecret) }),
		progress: progressFor(cursor, owners.length, rowsProcessed),
		ownerResults,
		warnings,
	}
})
