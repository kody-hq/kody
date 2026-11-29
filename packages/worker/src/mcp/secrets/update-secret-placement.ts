import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	type CredentialFillPlacement,
	serializeCredentialFillPlacement,
} from '#worker/credentials/fill-placement.ts'
import type { CredentialPlacementOrigin } from '#worker/credentials/placement-origin.ts'

/**
 * Update stored fill placement and origin on an existing secret entry. Run it
 * in the same D1 batch as the value write so the two cannot diverge.
 */
export const prepareUpdateSecretEntryPlacementStatement = Effect.fn(
	'secrets-placement.prepareUpdateSecretEntryPlacementStatement',
)(function* (input: {
	db: D1Database
	bucketId: string
	name: string
	placement: CredentialFillPlacement | null
	origin: CredentialPlacementOrigin
	updatedAt?: string
}) {
	const updatedAt =
		input.updatedAt ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	return input.db
		.prepare(
			`UPDATE secret_entries
			SET placement_json = ?, placement_origin = ?, updated_at = ?
			WHERE bucket_id = ? AND name = ? AND deleted_at IS NULL`,
		)
		.bind(
			serializeCredentialFillPlacement(input.placement),
			input.origin,
			updatedAt,
			input.bucketId,
			input.name,
		)
})
