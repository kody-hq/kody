import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
export type PasskeyRow = {
	id: string
	aaguid: string
	public_key: string
	user_id: number
	webauthn_user_handle: string
	counter: number
	device_type: string
	backed_up: number
	transports: string | null
	name: string
	created_at: string
	last_used_at: string | null
}

const passkeySelectColumns = `id, aaguid, public_key, user_id, webauthn_user_handle, counter,
				device_type, backed_up, transports, name, created_at, last_used_at`

export const listPasskeysForUser = Effect.fn('passkeys.listPasskeysForUser')(
	function* (db: D1Database, userId: number) {
		const result = yield* d1('passkeys.listPasskeysForUser.all', () =>
			db
				.prepare(
					`SELECT ${passkeySelectColumns}
			 FROM passkeys
			 WHERE user_id = ?
			 ORDER BY created_at DESC, id DESC`,
				)
				.bind(userId)
				.all<PasskeyRow>(),
		).pipe(Effect.mapError(outboundCause))
		return result.results
	},
)

export const findPasskeyById = Effect.fn('passkeys.findPasskeyById')(function* (
	db: D1Database,
	id: string,
) {
	return yield* d1('passkeys.findPasskeyById.first', () =>
		db
			.prepare(
				`SELECT ${passkeySelectColumns}
			 FROM passkeys
			 WHERE id = ?`,
			)
			.bind(id)
			.first<PasskeyRow>(),
	).pipe(Effect.mapError(outboundCause))
})

export const createPasskey = Effect.fn('passkeys.createPasskey')(function* (
	db: D1Database,
	input: {
		id: string
		aaguid: string
		publicKey: string
		userId: number
		webauthnUserId: string
		counter: number
		deviceType: string
		backedUp: boolean
		transports: string | null
		name: string
	},
) {
	yield* d1('passkeys.createPasskey.run', () =>
		db
			.prepare(
				`INSERT INTO passkeys (
				id, aaguid, public_key, user_id, webauthn_user_handle, counter,
				device_type, backed_up, transports, name
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				input.id,
				input.aaguid,
				input.publicKey,
				input.userId,
				input.webauthnUserId,
				input.counter,
				input.deviceType,
				input.backedUp ? 1 : 0,
				input.transports,
				input.name,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const updatePasskeyCounter = Effect.fn('passkeys.updatePasskeyCounter')(
	function* (db: D1Database, id: string, counter: number) {
		yield* d1('passkeys.updatePasskeyCounter.run', () =>
			db
				.prepare(
					`UPDATE passkeys
			 SET counter = ?, last_used_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
			 WHERE id = ?`,
				)
				.bind(counter, id)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	},
)

/** Ownership is enforced in the WHERE clause: cross-user renames are no-ops. */
export const renamePasskeyForUser = Effect.fn('passkeys.renamePasskeyForUser')(
	function* (db: D1Database, id: string, userId: number, name: string) {
		const result = yield* d1('passkeys.renamePasskeyForUser.run', () =>
			db
				.prepare(
					`UPDATE passkeys
			 SET name = ?, updated_at = CURRENT_TIMESTAMP
			 WHERE id = ? AND user_id = ?`,
				)
				.bind(name, id, userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (result.meta?.changes ?? 0) > 0
	},
)

/** Ownership is enforced in the WHERE clause: cross-user deletes are no-ops. */
export const deletePasskeyForUser = Effect.fn('passkeys.deletePasskeyForUser')(
	function* (db: D1Database, id: string, userId: number) {
		const result = yield* d1('passkeys.deletePasskeyForUser.run', () =>
			db
				.prepare(`DELETE FROM passkeys WHERE id = ? AND user_id = ?`)
				.bind(id, userId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		return (result.meta?.changes ?? 0) > 0
	},
)

export const deletePasskeysForUser = Effect.fn(
	'passkeys.deletePasskeysForUser',
)(function* (db: D1Database, userId: number) {
	const result = yield* d1('passkeys.deletePasskeysForUser.run', () =>
		db.prepare(`DELETE FROM passkeys WHERE user_id = ?`).bind(userId).run(),
	).pipe(Effect.mapError(outboundCause))
	return result.meta?.changes ?? 0
})
