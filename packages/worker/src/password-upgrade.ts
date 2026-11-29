import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { utcSqliteTimestamp } from '@kody-internal/shared/date-keys.ts'
import {
	createPasswordHash,
	passwordHashNeedsUpgrade,
} from '@kody-internal/shared/password-hash.ts'
import { type AppDatabase, usersTable } from './db.ts'

/**
 * Transparently re-hash a verified password when the stored hash predates the
 * current PBKDF2 settings. `password_changed_at` is untouched: the credential
 * itself did not change, only its storage format. The write is a compare-and-
 * swap on the original hash so a concurrent password change is never
 * overwritten; a zero-row update means the hash moved on and is ignored.
 */
export const upgradePasswordHashIfNeeded = Effect.fn(
	'password-upgrade.upgradePasswordHashIfNeeded',
)(function* (
	db: AppDatabase,
	userId: number,
	verifiedPassword: string,
	storedHash: string,
) {
	if (!passwordHashNeedsUpgrade(storedHash)) return
	const passwordHash = yield* legacy(
		'password-upgrade.upgradePasswordHashIfNeeded.createPasswordHash',
		() => createPasswordHash(verifiedPassword),
	)
	yield* outbound(
		'password-upgrade.upgradePasswordHashIfNeeded.updateMany',
		() =>
			db.updateMany(
				usersTable,
				{
					password_hash: passwordHash,
					updated_at: utcSqliteTimestamp(),
				},
				{ where: { id: userId, password_hash: storedHash } },
			),
		{ timeout: 5000 },
	).pipe(Effect.mapError(outboundCause))
})
