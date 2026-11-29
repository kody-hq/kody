import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { credentialGrantCleanupStatements } from '#worker/credentials/credential-grant-cleanup.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
export const deleteAllPackageScopedSecrets = Effect.fn(
	'packageConfigCleanup.deleteAllPackageScopedSecrets',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	packageId: string
}) {
	const db = input.env.APP_DB
	const liveBucketSql = `FROM secret_buckets
		WHERE user_id = ? AND scope = 'package' AND binding_key = ?${andLiveDeletedAtSql()}`
	const results = yield* outbound(
		'packageConfigCleanup.deleteAllPackageScopedSecrets.batch',
		() =>
			db.batch([
				...credentialGrantCleanupStatements(db, {
					ownerId: input.userId,
					credentialIdSql: `SELECT id FROM secret_entries
				WHERE bucket_id IN (SELECT id ${liveBucketSql})`,
					credentialIdBindings: [input.userId, input.packageId],
				}),
				db
					.prepare(`DELETE ${liveBucketSql}`)
					.bind(input.userId, input.packageId),
			]),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	return results.at(-1)?.meta.changes ?? 0
})

export const removeAllSecretApprovalsForPackage = Effect.fn(
	'packageConfigCleanup.removeAllSecretApprovalsForPackage',
)(function* (input: {
	env: Pick<Env, 'APP_DB'>
	userId: string
	packageId: string
}) {
	const result = yield* outbound(
		'packageConfigCleanup.removeAllSecretApprovalsForPackage.run',
		() =>
			input.env.APP_DB.prepare(
				`UPDATE secret_entries AS e
		SET allowed_packages = (
			SELECT json_group_array(value)
			FROM json_each(e.allowed_packages)
			WHERE value <> ?
		),
		updated_at = CURRENT_TIMESTAMP
		WHERE e.bucket_id IN (
			SELECT id
			FROM secret_buckets
			WHERE user_id = ? AND scope = 'user'
		)
		AND json_valid(e.allowed_packages)
		AND EXISTS (
			SELECT 1
			FROM json_each(e.allowed_packages)
			WHERE value = ?
		)${andLiveDeletedAtSql('e')}`,
			)
				.bind(input.packageId, input.userId, input.packageId)
				.run(),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	return result.meta.changes ?? 0
})
