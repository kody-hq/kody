import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	isOauthProviderId,
	type OauthProviderId,
} from '#app/oauth-providers.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	maybeRemoveDiscordGuildRoles,
	maybeSyncDiscordGuildRolesForUser,
	summarizeDiscordGuildRoleSync,
} from '#worker/discord/guild-role.ts'
type ConnectionContext = {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
export const syncAccountDiscordRole = Effect.fn(
	'account-connections.syncAccountDiscordRole',
)(function* ({ request, env, user }: ConnectionContext) {
	const connection = yield* d1(
		'account-connections.syncAccountDiscordRole.first',
		() =>
			env.APP_DB.prepare(
				`SELECT provider_id FROM oauth_connections
		 WHERE user_id = ? AND provider_name = 'discord'`,
			)
				.bind(user.userId)
				.first<{ provider_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!connection) {
		return operationResult(
			{ ok: false as const, error: 'Discord is not connected.' as const },
			404,
		)
	}
	const summary = yield* legacy(
		'account-connections.syncAccountDiscordRole.maybeSyncDiscordGuildRolesForUser',
		() =>
			maybeSyncDiscordGuildRolesForUser({
				env,
				userId: user.userId,
				discordUserId: connection.provider_id,
			}),
	)
	const result =
		'status' in summary ? summary : summarizeDiscordGuildRoleSync(summary)
	yield* Effect.forkDetach(
		legacy('account-connections.syncAccountDiscordRole.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'discord_member_role_sync',
				result: result.status === 'assigned' ? 'success' : 'failure',
				email: user.email,
				ip: getRequestIp(request) ?? undefined,
				path: new URL(request.url).pathname,
				reason: `status=${result.status}`,
			}),
		),
		{ startImmediately: true },
	)
	return operationResult({
		ok: true as const,
		discordMemberRole: result,
	})
})
export const disconnectAccountProvider = Effect.fn(
	'account-connections.disconnectAccountProvider',
)(function* ({
	request,
	env,
	user,
	provider,
}: ConnectionContext & { provider: OauthProviderId }) {
	if (!isOauthProviderId(provider))
		return operationResult(
			{ ok: false as const, error: 'Invalid provider.' as const },
			400,
		)
	const existing = yield* d1(
		'account-connections.disconnectAccountProvider.first',
		() =>
			env.APP_DB.prepare(
				`SELECT id, provider_id FROM oauth_connections
	 WHERE user_id = ? AND provider_name = ?`,
			)
				.bind(user.userId, provider)
				.first<{ id: number; provider_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!existing) {
		return operationResult(
			{ ok: false as const, error: 'Connection not found.' as const },
			404,
		)
	}

	// Removing this provider must leave at least one working sign-in
	// method: a usable password, a passkey, or another connection. The
	// guard lives inside the DELETE itself so concurrent disconnects
	// cannot both pass a separate pre-check and remove every method.
	const result = yield* d1(
		'account-connections.disconnectAccountProvider.run',
		() =>
			env.APP_DB.prepare(
				`DELETE FROM oauth_connections
	 WHERE user_id = ?1 AND provider_name = ?2
	 AND (
		EXISTS (
			SELECT 1 FROM users
			WHERE id = ?1 AND password_hash LIKE 'pbkdf2_sha256$%'
				AND deleted_at IS NULL
		)
		OR EXISTS (SELECT 1 FROM passkeys WHERE user_id = ?1)
		OR EXISTS (
			SELECT 1 FROM oauth_connections
			WHERE user_id = ?1 AND provider_name != ?2
		)
	 )`,
			)
				.bind(user.userId, provider)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	if ((result.meta?.changes ?? 0) === 0) {
		return operationResult(
			{
				ok: false as const,
				error:
					'This connection is your only way to sign in. Set a password or register a passkey first.' as const,
			},
			400,
		)
	}

	if (provider === 'discord') {
		yield* legacy(
			'account-connections.disconnectAccountProvider.maybeRemoveDiscordGuildRoles',
			() =>
				maybeRemoveDiscordGuildRoles({
					env,
					discordUserId: existing.provider_id,
				}),
		)
	}

	yield* Effect.forkDetach(
		legacy('account-connections.disconnectAccountProvider.logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(env),
				category: 'auth',
				action: 'oauth_connection_removed',
				result: 'success',
				email: user.email,
				ip: getRequestIp(request) ?? undefined,
				path: new URL(request.url).pathname,
				reason: `provider=${provider}`,
			}),
		),
		{ startImmediately: true },
	)
	return operationResult({ ok: true as const })
})
