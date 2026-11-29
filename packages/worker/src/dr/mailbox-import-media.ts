import * as Duration from 'effect/Duration'
import {
	outboundCause,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import {
	backupFullManifestSignatureAlgorithm,
	canonicalBackupFullManifestPayload,
	parseBackupFullManifest,
	type BackupFullManifest,
	type BackupFullManifestPayload,
} from '@kody-internal/shared/backup-full-manifest.ts'
import {
	backupStagingSchemaVersion,
	sealedFullManifestKey,
	sealedFullPrefix,
	stagingMailboxDumpKey,
	stagingMailboxDumpPartKey,
	stagingPrefix,
	type MailboxIndex,
	type OwnerIndexEntry,
} from '@kody-internal/shared/backup-staging.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { MaintenanceFailureError } from '#worker/maintenance-handler.ts'
import type { DrBackupS3Client } from '#worker/dr/backup-s3.ts'
import { sha256Hex } from '#worker/dr/sha256.ts'

const sha256Pattern = /^[0-9a-f]{64}$/
const base64Pattern =
	/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

function failure(message: string): MaintenanceFailureError {
	return new MaintenanceFailureError(message, {
		progress: null,
		warnings: [],
	})
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readSignatureConfiguration(env: Env) {
	const values = env as unknown as {
		BACKUP_MANIFEST_SIGNING_KEY_ID?: string
		BACKUP_MANIFEST_VERIFYING_PUBLIC_KEY_SPKI_BASE64?: string
	}
	const keyId = values.BACKUP_MANIFEST_SIGNING_KEY_ID?.trim()
	const publicKeySpkiBase64 =
		values.BACKUP_MANIFEST_VERIFYING_PUBLIC_KEY_SPKI_BASE64?.trim()
	if (!keyId || !publicKeySpkiBase64) {
		throw failure('Mailbox import manifest verification is not configured')
	}
	return { keyId, publicKeySpkiBase64 }
}

function decodeBase64(value: string, field: string): ArrayBuffer {
	if (!base64Pattern.test(value)) {
		throw failure(`${field} must be canonical base64`)
	}
	const binary = atob(value)
	return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer
}

const verifyFullManifestSignature = Effect.fn(
	'mailbox-import-media.verifyFullManifestSignature',
)(function* (
	manifest: BackupFullManifest,
	configuration: ReturnType<typeof readSignatureConfiguration>,
): Effect.fn.Return<boolean, unknown> {
	if (
		manifest.payload.schemaVersion !== manifest.schemaVersion ||
		manifest.payload.signing.keyId !== configuration.keyId ||
		manifest.signature.keyId !== configuration.keyId ||
		manifest.payload.signing.algorithm !==
			backupFullManifestSignatureAlgorithm ||
		manifest.signature.algorithm !== backupFullManifestSignatureAlgorithm
	) {
		return false
	}
	const tried = yield* Effect.gen(function* () {
		const publicKey = yield* outbound(
			'mailbox-import-media.importKey',
			() =>
				crypto.subtle.importKey(
					'spki',
					decodeBase64(
						configuration.publicKeySpkiBase64,
						'manifest verifying public key',
					),
					backupFullManifestSignatureAlgorithm,
					false,
					['verify'],
				),
			{ timeout: Duration.infinity },
		).pipe(Effect.mapError(outboundCause))
		return {
			done: true as const,
			value: yield* outbound(
				'mailbox-import-media.verify',
				() =>
					crypto.subtle.verify(
						backupFullManifestSignatureAlgorithm,
						publicKey,
						decodeBase64(manifest.signature.value, 'full manifest signature'),
						new TextEncoder().encode(
							canonicalBackupFullManifestPayload(manifest.payload),
						),
					),
				{ timeout: Duration.infinity },
			).pipe(Effect.mapError(outboundCause)),
		}
	}).pipe(
		recoverThrown(() =>
			Effect.sync(() => {
				return { done: true as const, value: false }
			}),
		),
	)
	return tried.value
})

function decodeUtf8(bytes: Uint8Array, field: string): string {
	return Result.getOrThrowWith(
		Result.try(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
		() => failure(`${field} is not valid UTF-8`),
	)
}

const getRequiredBytes = Effect.fn('mailbox-import-media.getRequiredBytes')(
	function* (
		s3: DrBackupS3Client,
		key: string,
		description: string,
	): Effect.fn.Return<Uint8Array, unknown> {
		const bytes = yield* s3.getBytes(key)
		if (!bytes) throw failure(`${description} missing at ${key}`)
		return bytes
	},
)

const verifyFileBytes = Effect.fn('mailbox-import-media.verifyFileBytes')(
	function* (
		bytes: Uint8Array,
		expected: { bytes: number; sha256: string },
		description: string,
	): Effect.fn.Return<void, unknown> {
		if (bytes.byteLength !== expected.bytes) {
			throw failure(
				`${description} byte count mismatch: expected ${expected.bytes}, got ${bytes.byteLength}`,
			)
		}
		const actualSha256 = yield* sha256Hex(bytes)
		if (actualSha256 !== expected.sha256) {
			throw failure(
				`${description} sha256 mismatch: expected ${expected.sha256}, got ${actualSha256}`,
			)
		}
	},
)

function parseMailboxIndex(value: unknown, day: string): MailboxIndex {
	if (
		!isRecord(value) ||
		value.schemaVersion !== backupStagingSchemaVersion ||
		value.day !== day ||
		!Array.isArray(value.entries)
	) {
		throw failure('sealed mailbox index has an invalid versioned shape')
	}
	const ownerIds = new Set<string>()
	let previous: { ownerId: string; part: unknown } | null = null
	for (const entry of value.entries) {
		if (
			!isRecord(entry) ||
			typeof entry.ownerId !== 'string' ||
			entry.ownerId.length === 0 ||
			entry.ownerId !== entry.ownerId.trim() ||
			typeof entry.objectKey !== 'string' ||
			!Number.isSafeInteger(entry.entryCount) ||
			Number(entry.entryCount) < 0 ||
			!Number.isSafeInteger(entry.bytes) ||
			Number(entry.bytes) < 0 ||
			typeof entry.sha256 !== 'string' ||
			!sha256Pattern.test(entry.sha256) ||
			!isExpectedDumpEntry({
				day,
				ownerId: entry.ownerId,
				objectKey: entry.objectKey,
				sha256: entry.sha256,
				part: entry.part,
				previous,
				ownerIds,
			})
		) {
			throw failure('sealed mailbox index contains an invalid owner entry')
		}
		ownerIds.add(entry.ownerId)
		previous = { ownerId: entry.ownerId, part: entry.part }
	}
	return value as MailboxIndex
}

/**
 * An unsplit dump is one entry without `part`. A split dump lists parts
 * 0..n-1 consecutively, each keyed by its content hash.
 */
function isExpectedDumpEntry(input: {
	day: string
	ownerId: string
	objectKey: string
	sha256: string
	part: unknown
	previous: { ownerId: string; part: unknown } | null
	ownerIds: Set<string>
}): boolean {
	if (input.part === undefined) {
		return (
			!input.ownerIds.has(input.ownerId) &&
			input.objectKey === stagingMailboxDumpKey(input.day, input.ownerId)
		)
	}
	if (
		input.objectKey !==
		stagingMailboxDumpPartKey(input.day, input.ownerId, input.sha256)
	) {
		return false
	}
	const previous = input.previous
	if (
		previous?.ownerId === input.ownerId &&
		typeof previous.part === 'number'
	) {
		return input.part === previous.part + 1
	}
	return input.part === 0 && !input.ownerIds.has(input.ownerId)
}

function sealedDumpKey(day: string, stagingKey: string): string {
	return `${sealedFullPrefix(day)}${stagingKey.slice(stagingPrefix(day).length)}`
}

export const loadVerifiedMailboxIndex = Effect.fn(
	'mailbox-import-media.loadVerifiedMailboxIndex',
)(function* (input: {
	s3: DrBackupS3Client
	env: Env
	day: string
}): Effect.fn.Return<{ index: MailboxIndex; mediaIdentity: string }, unknown> {
	const manifestBytes = yield* getRequiredBytes(
		input.s3,
		sealedFullManifestKey(input.day),
		'sealed full manifest',
	)
	const manifest: BackupFullManifest = yield* Effect.sync(() => {
		return parseBackupFullManifest(
			JSON.parse(decodeUtf8(manifestBytes, 'sealed full manifest')) as unknown,
		)
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				if (error instanceof MaintenanceFailureError)
					return yield* Effect.fail(error)
				return yield* Effect.fail(
					failure(`sealed full manifest is invalid: ${getErrorMessage(error)}`),
				)
			}),
		),
	)
	if (manifest.payload.day !== input.day) {
		throw failure('sealed full manifest does not cover the requested day')
	}
	if (
		!(yield* verifyFullManifestSignature(
			manifest,
			readSignatureConfiguration(input.env),
		))
	) {
		throw failure('sealed full manifest signature is invalid')
	}
	const payload = manifest.payload as BackupFullManifestPayload
	if (
		payload.mailboxIndex.objectKey !==
		`${sealedFullPrefix(input.day)}mailbox-index.json`
	) {
		throw failure('sealed mailbox index key is not canonical for the day')
	}
	const indexBytes = yield* getRequiredBytes(
		input.s3,
		payload.mailboxIndex.objectKey,
		'sealed mailbox index',
	)
	yield* verifyFileBytes(
		indexBytes,
		payload.mailboxIndex,
		'sealed mailbox index',
	)
	const tried3 = yield* Effect.gen(function* () {
		const index = parseMailboxIndex(
			JSON.parse(decodeUtf8(indexBytes, 'sealed mailbox index')) as unknown,
			input.day,
		)
		return {
			done: true as const,
			value: {
				index,
				mediaIdentity: yield* sha256Hex(manifestBytes),
			},
		}
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				if (error instanceof MaintenanceFailureError)
					return yield* Effect.fail(error)
				return yield* Effect.fail(
					failure(`sealed mailbox index is invalid: ${getErrorMessage(error)}`),
				)
			}),
		),
	)
	return tried3.value
})

export const loadVerifiedMailboxDumpText = Effect.fn(
	'mailbox-import-media.loadVerifiedMailboxDumpText',
)(function* (input: {
	s3: DrBackupS3Client
	day: string
	ownerId: string
	/** The owner's index entries: one unsplit dump or parts 0..n-1. */
	parts: Array<OwnerIndexEntry>
}): Effect.fn.Return<string, unknown> {
	let text = ''
	for (const entry of input.parts) {
		const expectedKey =
			entry.part === undefined
				? stagingMailboxDumpKey(input.day, input.ownerId)
				: stagingMailboxDumpPartKey(input.day, input.ownerId, entry.sha256)
		if (entry.ownerId !== input.ownerId || entry.objectKey !== expectedKey) {
			throw failure(`mailbox dump key does not match owner ${input.ownerId}`)
		}
		const key = sealedDumpKey(input.day, entry.objectKey)
		const bytes = yield* getRequiredBytes(input.s3, key, 'sealed mailbox dump')
		yield* verifyFileBytes(
			bytes,
			entry,
			`sealed mailbox dump for ${input.ownerId}`,
		)
		text += decodeUtf8(bytes, `sealed mailbox dump for ${input.ownerId}`)
	}
	return text
})
