// effect-edge: Cloudflare waitUntil schedules the observation write
/**
 * Durable observe-mode records for fill placement: which request parts were
 * filled and which would have been blocked under the stored placement. Used by
 * the credential page and to narrow legacy credentials (migration 0195). Never
 * enforces.
 * Remove when: every secret credential row has a stored placement (null placements backfilled).
 */
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { waitUntil } from 'cloudflare:workers'

export type FillPlacementPartKey = 'headers' | 'query' | 'path' | 'body'

export type FillPlacementObservationView = {
	filledLastSeen: Partial<Record<FillPlacementPartKey, string>>
	wouldBlockLastSeen: Partial<Record<FillPlacementPartKey, string>>
	updatedAt: string
}

function readPartMap(json: string | null | undefined) {
	if (!json) return {} as Partial<Record<FillPlacementPartKey, string>>
	return Result.match(
		Result.try({
			try: () => {
				const parsed = JSON.parse(json) as unknown
				if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
					return {}
				}
				const out: Partial<Record<FillPlacementPartKey, string>> = {}
				for (const key of ['headers', 'query', 'path', 'body'] as const) {
					const value = (parsed as Record<string, unknown>)[key]
					if (typeof value === 'string' && value.length > 0) out[key] = value
				}
				return out
			},
			catch: (error) => error,
		}),
		{
			onSuccess: (value) => value,
			onFailure: () => {
				return {}
			},
		},
	)
}

export const readFillPlacementObservation = Effect.fn(
	'fill-placement-observations.readFillPlacementObservation',
)(function* (
	db: D1Database,
	credentialId: string,
): Effect.fn.Return<FillPlacementObservationView | null, unknown> {
	const row = yield* d1(
		'fill-placement-observations.readFillPlacementObservation.first',
		() =>
			db
				.prepare(
					`SELECT filled_last_seen_json, would_block_last_seen_json, updated_at
			 FROM credential_fill_placement_observations
			 WHERE credential_id = ?`,
				)
				.bind(credentialId)
				.first<{
					filled_last_seen_json: string
					would_block_last_seen_json: string
					updated_at: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return null
	return {
		filledLastSeen: readPartMap(row.filled_last_seen_json),
		wouldBlockLastSeen: readPartMap(row.would_block_last_seen_json),
		updatedAt: row.updated_at,
	}
})

export const recordFillPlacementObservation = Effect.fn(
	'fill-placement-observations.recordFillPlacementObservation',
)(function* (input: {
	db: D1Database
	credentialId: string
	filledParts?: ReadonlyArray<FillPlacementPartKey>
	wouldBlockParts?: ReadonlyArray<FillPlacementPartKey>
	at?: string
}): Effect.fn.Return<void, unknown> {
	const credentialId = input.credentialId.trim()
	if (!credentialId) return
	const at = input.at ?? new Date(yield* Clock.currentTimeMillis).toISOString()
	const filledPatch: Partial<Record<FillPlacementPartKey, string>> = {}
	const wouldBlockPatch: Partial<Record<FillPlacementPartKey, string>> = {}
	for (const part of input.filledParts ?? []) {
		filledPatch[part] = at
	}
	for (const part of input.wouldBlockParts ?? []) {
		wouldBlockPatch[part] = at
	}
	if (
		Object.keys(filledPatch).length === 0 &&
		Object.keys(wouldBlockPatch).length === 0
	) {
		return
	}
	// Atomic json_patch merge so concurrent waitUntil writes for different
	// parts on the same credential cannot overwrite each other.
	yield* d1(
		'fill-placement-observations.recordFillPlacementObservation.run',
		() =>
			input.db
				.prepare(
					`INSERT INTO credential_fill_placement_observations (
				credential_id, filled_last_seen_json, would_block_last_seen_json, updated_at
			) VALUES (?, ?, ?, ?)
			ON CONFLICT(credential_id) DO UPDATE SET
				filled_last_seen_json = json_patch(
					COALESCE(credential_fill_placement_observations.filled_last_seen_json, '{}'),
					excluded.filled_last_seen_json
				),
				would_block_last_seen_json = json_patch(
					COALESCE(credential_fill_placement_observations.would_block_last_seen_json, '{}'),
					excluded.would_block_last_seen_json
				),
				updated_at = excluded.updated_at`,
				)
				.bind(
					credentialId,
					JSON.stringify(filledPatch),
					JSON.stringify(wouldBlockPatch),
					at,
				)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

/**
 * Schedule a durable observation write after the response path. Never throws.
 */
export function scheduleFillPlacementObservation(input: {
	env: Pick<Env, 'APP_DB'>
	credentialId: string | null | undefined
	filledParts?: ReadonlyArray<FillPlacementPartKey>
	wouldBlockParts?: ReadonlyArray<FillPlacementPartKey>
}): void {
	const credentialId = input.credentialId?.trim()
	if (!credentialId) return
	if (
		(input.filledParts?.length ?? 0) === 0 &&
		(input.wouldBlockParts?.length ?? 0) === 0
	) {
		return
	}
	waitUntil(
		runEdge(
			recordFillPlacementObservation({
				db: input.env.APP_DB,
				credentialId,
				filledParts: input.filledParts,
				wouldBlockParts: input.wouldBlockParts,
			}).pipe(
				Effect.catch((error) =>
					Effect.sync(() => {
						console.error('credential-fill-placement-observation-failed', {
							credentialId,
							error: error instanceof Error ? error.message : String(error),
						})
					}),
				),
			),
		),
	)
}
