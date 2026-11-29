import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	buildDefaultPasskeyName,
	validatePasskeyName,
} from '#app/passkey-label.ts'
import {
	deletePasskeyForUser,
	listPasskeysForUser,
	renamePasskeyForUser,
	type PasskeyRow,
} from '#app/passkeys.ts'
import type { AccountPasskeysLoaderData } from '#universal/loader-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'

function displayPasskeyName(passkey: PasskeyRow) {
	const stored = passkey.name.trim()
	if (stored) return stored
	return buildDefaultPasskeyName({
		aaguid: passkey.aaguid,
		deviceType: passkey.device_type,
	})
}

export const loadPasskeysPayload = Effect.fn(
	'account-passkeys.loadPasskeysPayload',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<AccountPasskeysLoaderData, unknown> {
	const passkeys = yield* legacy(
		'account-passkeys.loadPasskeysPayload.listPasskeysForUser',
		() => listPasskeysForUser(db, userId),
	)
	return {
		ok: true as const,
		passkeys: passkeys.map((passkey) => ({
			id: passkey.id,
			name: displayPasskeyName(passkey),
			deviceType: passkey.device_type,
			backedUp: passkey.backed_up === 1,
			createdAt: passkey.created_at,
			lastUsedAt: passkey.last_used_at,
		})),
	}
})

export const deleteAccountPasskey = Effect.fn(
	'account-passkeys.deleteAccountPasskey',
)(function* ({
	env,
	request,
	user,
	passkeyId,
}: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	passkeyId: string
}) {
	const requestIp = getRequestIp(request) ?? undefined
	const deleted = yield* legacy(
		'account-passkeys.deleteAccountPasskey.deletePasskeyForUser',
		() => deletePasskeyForUser(env.APP_DB, passkeyId, user.userId),
	)
	if (!deleted) {
		return {
			ok: false as const,
			code: 'not_found' as const,
			error: 'Passkey not found.' as const,
		}
	}

	yield* Effect.forkDetach(
		legacy('account-passkeys.deleteAccountPasskey.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'account',
				action: 'passkey_delete',
				result: 'success',
				email: user.email,
				ip: requestIp,
				path: '/account/passkeys',
			}),
		),
		{ startImmediately: true },
	)
	return { ok: true as const }
})
export const renameAccountPasskey = Effect.fn(
	'account-passkeys.renameAccountPasskey',
)(function* ({
	env,
	request,
	user,
	passkeyId,
	name,
}: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	passkeyId: string
	name?: string
}) {
	const requestIp = getRequestIp(request) ?? undefined
	const validated = validatePasskeyName(name)
	if (!validated.ok) {
		return { ok: false as const, error: validated.error }
	}

	const renamed = yield* legacy(
		'account-passkeys.renameAccountPasskey.renamePasskeyForUser',
		() =>
			renamePasskeyForUser(env.APP_DB, passkeyId, user.userId, validated.name),
	)
	if (!renamed) {
		return {
			ok: false as const,
			code: 'not_found' as const,
			error: 'Passkey not found.' as const,
		}
	}

	yield* Effect.forkDetach(
		legacy('account-passkeys.renameAccountPasskey.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'account',
				action: 'passkey_rename',
				result: 'success',
				email: user.email,
				ip: requestIp,
				path: '/account/passkeys',
			}),
		),
		{ startImmediately: true },
	)
	return { ok: true as const }
})
