import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { AccountConnectionsLoaderData } from '#universal/loader-data.ts'
import { isDiscordGuildRoleSyncConfigured } from '#worker/discord/guild-role.ts'
import {
	getEnabledOauthProviders,
	isOauthProviderId,
	oauthProviderDefinitions,
} from '#app/oauth-providers.ts'
import { listPasskeysForUser } from '#app/passkeys.ts'
import { isUsablePasswordHash } from '#worker/identity/usable-password.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

type ConnectionRow = {
	id: number
	provider_name: string
	provider_display_name: string | null
	created_at: string
}

const listConnections = Effect.fn('account-connections-data.listConnections')(
	function* (db: D1Database, userId: number) {
		const result = yield* d1('account-connections-data.all', () =>
			db
				.prepare(
					`SELECT id, provider_name, provider_display_name, created_at
			 FROM oauth_connections
			 WHERE user_id = ?
			 ORDER BY created_at, id`,
				)
				.bind(userId)
				.all<ConnectionRow>(),
		).pipe(Effect.mapError(outboundCause))
		return result.results ?? []
	},
)

const hasUsablePassword = Effect.fn(
	'account-connections-data.hasUsablePassword',
)(function* (db: D1Database, userId: number) {
	const row = yield* d1('account-connections-data.first', () =>
		db
			.prepare(
				`SELECT password_hash FROM users WHERE id = ?${andLiveDeletedAtSql()}`,
			)
			.bind(userId)
			.first<{ password_hash: string }>(),
	).pipe(Effect.mapError(outboundCause))
	// Sentinel hashes (admin-created / OAuth-created accounts) never verify,
	// so only a real PBKDF2 hash counts as a usable password.
	return isUsablePasswordHash(row?.password_hash)
})

export const loadAccountConnectionsData = Effect.fn(
	'account-connections-data.loadAccountConnectionsData',
)(function* (input: {
	env: Env
	userId: number
}): Effect.fn.Return<AccountConnectionsLoaderData, unknown> {
	const { env, userId } = input
	const [connections, usablePassword, passkeys] = yield* Effect.all(
		[
			listConnections(env.APP_DB, userId),
			hasUsablePassword(env.APP_DB, userId),
			legacy('account-connections-data.listPasskeysForUser', () =>
				listPasskeysForUser(env.APP_DB, userId),
			),
		],
		{ concurrency: 'unbounded' },
	)
	// Disconnecting the last connection is only safe when another first
	// factor (password or passkey) can still sign the account in.
	const canDisconnect =
		usablePassword || passkeys.length > 0 || connections.length > 1
	const connectedProviders = new Set(
		connections.map((connection) => connection.provider_name),
	)
	return {
		ok: true,
		connections: connections.map((connection) => ({
			provider: connection.provider_name,
			label: isOauthProviderId(connection.provider_name)
				? oauthProviderDefinitions[connection.provider_name].label
				: connection.provider_name,
			displayName: connection.provider_display_name,
			createdAt: connection.created_at,
		})),
		canDisconnect,
		hasUsablePassword: usablePassword,
		availableProviders: getEnabledOauthProviders(env)
			.filter((provider) => !connectedProviders.has(provider))
			.map((provider) => ({
				id: provider,
				label: oauthProviderDefinitions[provider].label,
			})),
		canSyncDiscordRoles:
			connectedProviders.has('discord') &&
			isDiscordGuildRoleSyncConfigured(env),
	}
})
