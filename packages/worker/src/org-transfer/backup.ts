import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
	r2,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import type { OrgTransferPlan } from './plan.ts'

export const orgTransferBackupPrefix = 'org-resource-transfers/'

export function orgTransferBackupKey(input: {
	fromOrgId: string
	toOrgId: string
	now: Date
}) {
	const stamp = input.now.toISOString().replaceAll(':', '-')
	return `${orgTransferBackupPrefix}${input.fromOrgId}/${input.toOrgId}/${stamp}-${crypto.randomUUID()}.json`
}

/**
 * Delete every transfer backup naming this owner as source or target. Runs
 * when the owner is deleted or purged, so a backup never outlives the data it
 * copied.
 */
export const deleteOrgTransferBackupsForOwner = Effect.fn(
	'org-transfer/backup.deleteOrgTransferBackupsForOwner',
)(function* (input: {
	bucket: Pick<R2Bucket, 'list' | 'delete'>
	ownerId: string
}) {
	// List everything before deleting: deleting while paging can skip keys.
	const keys: Array<string> = []
	let cursor: string | undefined
	do {
		const page = yield* outbound(
			'org-transfer/backup.deleteOrgTransferBackupsForOwner.list',
			() =>
				input.bucket.list({
					prefix: orgTransferBackupPrefix,
					cursor,
				}),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
		for (const { key } of page.objects) {
			const [fromId, toId] = key
				.slice(orgTransferBackupPrefix.length)
				.split('/')
			if (fromId === input.ownerId || toId === input.ownerId) keys.push(key)
		}
		cursor = page.truncated ? page.cursor : undefined
	} while (cursor)
	for (let index = 0; index < keys.length; index += 1000) {
		yield* outbound(
			'org-transfer/backup.deleteOrgTransferBackupsForOwner.delete',
			() => input.bucket.delete(keys.slice(index, index + 1000)),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
	}
	return keys.length
})

/**
 * Every row the apply will touch, as it was before the batch, ciphertext
 * columns included (still sealed under the source key context). Restoring
 * means writing these rows back; nothing here is plaintext secret material.
 */
export function buildOrgTransferBackup(input: {
	plan: OrgTransferPlan
	actorUserId: string
	createdAt: string
}) {
	const { plan } = input
	return {
		version: 1,
		kind: 'org-resource-transfer',
		createdAt: input.createdAt,
		actorUserId: input.actorUserId,
		from: plan.from,
		to: plan.to,
		moves: plan.moves,
		bucketMerges: {
			secret_buckets: Object.fromEntries(plan.bucketMerges.secret_buckets),
		},
		derivedDeletes: plan.derivedDeletes,
		orphans: plan.orphans,
		droppedCreatorGrants: plan.droppedCreatorGrants,
		jobs: plan.jobs.map((job) => ({
			id: job.id,
			userId: job.user_id,
			callerContextJson: job.callerContextJson,
		})),
	}
}

export const writeOrgTransferBackup = Effect.fn(
	'org-transfer/backup.writeOrgTransferBackup',
)(function* (input: {
	bucket: R2Bucket
	key: string
	backup: ReturnType<typeof buildOrgTransferBackup>
}) {
	yield* r2('org-transfer/backup.writeOrgTransferBackup.put', () =>
		input.bucket.put(input.key, JSON.stringify(input.backup), {
			httpMetadata: { contentType: 'application/json' },
		}),
	).pipe(Effect.mapError(outboundCause))
	const head = yield* r2(
		'org-transfer/backup.writeOrgTransferBackup.head',
		() => input.bucket.head(input.key),
	).pipe(Effect.mapError(outboundCause))
	if (!head)
		return yield* Effect.fail(new Error('Org transfer backup was not written.'))
})
