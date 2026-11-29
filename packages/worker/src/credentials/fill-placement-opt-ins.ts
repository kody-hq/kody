/**
 * Per-credential owner opt-in for filling into the query, URL path, or body
 * (`credential_fill_placement_opt_ins`). The host may store a value sent
 * there, so placement enforcement honors those parts only when opted in.
 */
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { CredentialFillPlacement } from './fill-placement.ts'

export const optInFillPlacementParts = ['query', 'path', 'body'] as const

export type OptInFillPlacementPart = (typeof optInFillPlacementParts)[number]

export type FillPlacementOptIn = Record<OptInFillPlacementPart, boolean>

/** Who chose an opt-in: the owner, or a Key saved from a sealed token. */
export type FillPlacementOptInSource = 'owner' | 'sealed_token'

export const noFillPlacementOptIn: FillPlacementOptIn = {
	query: false,
	path: false,
	body: false,
}

/** True when `placement` lists a part that needs an owner opt-in. */
export function placementNeedsOptIn(placement: CredentialFillPlacement | null) {
	return (
		placement === null ||
		optInFillPlacementParts.some((part) => placement[part] === true)
	)
}

export const readFillPlacementOptIn = Effect.fn(
	'fill-placement-opt-ins.readFillPlacementOptIn',
)(function* (
	db: D1Database,
	credentialId: string,
): Effect.fn.Return<FillPlacementOptIn, unknown> {
	const row = yield* d1(
		'fill-placement-opt-ins.readFillPlacementOptIn.first',
		() =>
			db
				.prepare(
					`SELECT query, path, body FROM credential_fill_placement_opt_ins
			 WHERE credential_id = ?`,
				)
				.bind(credentialId)
				.first<{ query: number; path: number; body: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) return noFillPlacementOptIn
	return { query: row.query === 1, path: row.path === 1, body: row.body === 1 }
})

/** The query, path, and body parts `placement` lists. Null (anywhere) lists all three. */
export function fillPlacementOptInFromPlacement(
	placement: CredentialFillPlacement | null,
): FillPlacementOptIn {
	return {
		query: placement === null || placement.query === true,
		path: placement === null || placement.path === true,
		body: placement === null || placement.body === true,
	}
}

/** One statement that saves `optIn` as the owner's (deleting the row when empty). */
export function ownerFillPlacementOptInStatement(input: {
	db: D1Database
	credentialId: string
	optIn: FillPlacementOptIn
	source?: FillPlacementOptInSource
	at?: string
}) {
	const { optIn } = input
	if (!optIn.query && !optIn.path && !optIn.body) {
		return input.db
			.prepare(
				`DELETE FROM credential_fill_placement_opt_ins WHERE credential_id = ?`,
			)
			.bind(input.credentialId)
	}
	return input.db
		.prepare(
			`INSERT INTO credential_fill_placement_opt_ins (
				credential_id, query, path, body, source, updated_at
			) VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(credential_id) DO UPDATE SET
				query = excluded.query,
				path = excluded.path,
				body = excluded.body,
				source = excluded.source,
				updated_at = excluded.updated_at`,
		)
		.bind(
			input.credentialId,
			optIn.query ? 1 : 0,
			optIn.path ? 1 : 0,
			optIn.body ? 1 : 0,
			input.source ?? 'owner',
			input.at ??
				new Date(
					Clock.Clock.defaultValue().currentTimeMillisUnsafe(),
				).toISOString(),
		)
}

/**
 * Records the owner's opt-in from the website: exactly the query, path, and
 * body parts `placement` lists.
 */
export const recordOwnerFillPlacementOptIn = Effect.fn(
	'fill-placement-opt-ins.recordOwnerFillPlacementOptIn',
)(function* (input: {
	db: D1Database
	credentialId: string
	placement: CredentialFillPlacement | null
	at?: string
}) {
	yield* d1('fill-placement-opt-ins.recordOwnerFillPlacementOptIn.run', () =>
		ownerFillPlacementOptInStatement({
			db: input.db,
			credentialId: input.credentialId,
			optIn: fillPlacementOptInFromPlacement(input.placement),
			...(input.at ? { at: input.at } : {}),
		}).run(),
	).pipe(Effect.mapError(outboundCause))
})
