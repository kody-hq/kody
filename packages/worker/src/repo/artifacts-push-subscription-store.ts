import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'

export type EntitySourceArtifactsPushSubscriptionRow = {
	source_id: string
	user_id: string
	repo_id: string
	subscription_id: string
	created_at: string
	updated_at: string
}

function mapRow(
	row: Record<string, unknown>,
): EntitySourceArtifactsPushSubscriptionRow {
	return {
		source_id: String(row['source_id']),
		user_id: String(row['user_id']),
		repo_id: String(row['repo_id']),
		subscription_id: String(row['subscription_id']),
		created_at: String(row['created_at']),
		updated_at: String(row['updated_at']),
	}
}

export const getArtifactsPushSubscriptionBySourceId = Effect.fn(
	'repo.getArtifactsPushSubscriptionBySourceId',
)(function* (db: D1Database, sourceId: string) {
	return yield* d1('artifacts-push-subscription.get', () =>
		db
			.prepare(
				`SELECT * FROM entity_source_artifacts_push_subscriptions
				WHERE source_id = ?
				LIMIT 1`,
			)
			.bind(sourceId)
			.first<Record<string, unknown>>(),
	).pipe(
		Effect.map((result) => (result ? mapRow(result) : null)),
		Effect.catch((error) => {
			const cause = outboundCause(error)
			if (
				cause instanceof Error &&
				cause.message.includes(
					'no such table: entity_source_artifacts_push_subscriptions',
				)
			) {
				return Effect.succeed(null)
			}
			return Effect.fail(error)
		}),
	)
})

export const upsertArtifactsPushSubscription = Effect.fn(
	'repo.upsertArtifactsPushSubscription',
)(function* (db: D1Database, row: EntitySourceArtifactsPushSubscriptionRow) {
	yield* d1('artifacts-push-subscription.upsert', () =>
		db
			.prepare(
				`INSERT INTO entity_source_artifacts_push_subscriptions (
					source_id, user_id, repo_id, subscription_id, created_at, updated_at
				) VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT(source_id) DO UPDATE SET
					user_id = excluded.user_id,
					repo_id = excluded.repo_id,
					subscription_id = excluded.subscription_id,
					updated_at = excluded.updated_at`,
			)
			.bind(
				row.source_id,
				row.user_id,
				row.repo_id,
				row.subscription_id,
				row.created_at,
				row.updated_at,
			)
			.run(),
	)
})

export const deleteArtifactsPushSubscriptionBySourceId = Effect.fn(
	'repo.deleteArtifactsPushSubscriptionBySourceId',
)(function* (db: D1Database, input: { sourceId: string; userId: string }) {
	return yield* d1('artifacts-push-subscription.delete', () =>
		db
			.prepare(
				`DELETE FROM entity_source_artifacts_push_subscriptions
					WHERE source_id = ? AND user_id = ?`,
			)
			.bind(input.sourceId, input.userId)
			.run(),
	).pipe(
		Effect.map((result) => (result.meta.changes ?? 0) > 0),
		Effect.catch((error) => {
			const cause = outboundCause(error)
			if (
				cause instanceof Error &&
				cause.message.includes(
					'no such table: entity_source_artifacts_push_subscriptions',
				)
			) {
				return Effect.succeed(false)
			}
			return Effect.fail(error)
		}),
	)
})
