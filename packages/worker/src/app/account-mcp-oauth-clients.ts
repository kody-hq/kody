import * as Result from 'effect/Result'
import {
	d1,
	outboundCause,
	outbound,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import * as DateTime from 'effect/DateTime'
import * as Cause from 'effect/Cause'
import * as Exit from 'effect/Exit'
import { deleteMcpEventSubscriptionsForOauthClient } from '#mcp/events/subscriptions-repo.ts'

export const maxUserMcpOauthClients = 10
export const maxRedirectUris = 8
export const maxClientLabelLength = 80

export type McpOauthClientHelpers = {
	createClient(clientInfo: {
		clientName: string
		redirectUris: Array<string>
		tokenEndpointAuthMethod: 'client_secret_basic'
		grantTypes: Array<string>
		responseTypes: Array<string>
	}): Promise<{ clientId: string; clientSecret?: string }>
	deleteClient(clientId: string): Promise<void>
}

export type UserMcpOauthClientListItem = {
	id: string
	label: string
	clientId: string
	redirectUris: Array<string>
	createdAt: string
	revokedAt: string | null
}

type UserMcpOauthClientRow = {
	id: string
	client_id: string
	label: string
	redirect_uris_json: string
	created_at: string
	revoked_at: string | null
}

export function parseClientLabel(value: string | null | undefined) {
	const label = value?.trim() ?? ''
	if (!label) {
		return { ok: false as const, error: 'Enter a label for this client.' }
	}
	if (label.length > maxClientLabelLength) {
		return {
			ok: false as const,
			error: `Label must be ${maxClientLabelLength} characters or fewer.`,
		}
	}
	return { ok: true as const, label }
}

export function parseRedirectUriText(value: string | null | undefined) {
	const lines = (value ?? '')
		.split(/\r?\n/u)
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
	if (lines.length === 0) {
		return {
			ok: false as const,
			error: 'Enter at least one redirect URI.',
		}
	}
	if (lines.length > maxRedirectUris) {
		return {
			ok: false as const,
			error: `Enter at most ${maxRedirectUris} redirect URIs.`,
		}
	}

	const uris: Array<string> = []
	const seen = new Set<string>()
	for (const line of lines) {
		const parsed = parseRedirectUri(line)
		if (!parsed.ok) return parsed
		if (seen.has(parsed.uri)) continue
		seen.add(parsed.uri)
		uris.push(parsed.uri)
	}
	return { ok: true as const, uris }
}

function parseRedirectUri(value: string) {
	let url: URL
	{
		const attempt = Result.try({
			try: () => new URL(value),
			catch: (error) => error,
		})
		if (Result.isFailure(attempt)) {
			return { ok: false as const, error: `Invalid redirect URI: ${value}` }
		} else {
			url = attempt.success
		}
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		return {
			ok: false as const,
			error: `Redirect URIs must use http or https: ${value}`,
		}
	}
	if (url.username || url.password) {
		return {
			ok: false as const,
			error: `Redirect URIs cannot include credentials: ${value}`,
		}
	}
	if (url.hash) {
		return {
			ok: false as const,
			error: `Redirect URIs cannot include a fragment: ${value}`,
		}
	}
	if (!url.hostname) {
		return { ok: false as const, error: `Invalid redirect URI: ${value}` }
	}
	return { ok: true as const, uri: url.toString() }
}

export function getOAuthClientHelpers(env: Env) {
	const helpers = (
		env as Env & {
			OAUTH_PROVIDER?: McpOauthClientHelpers
		}
	).OAUTH_PROVIDER
	if (!helpers) {
		throw new Error('OAuth provider helpers are not available.')
	}
	return helpers
}

export const listUserMcpOauthClients = Effect.fn(
	'account-mcp-oauth-clients.listUserMcpOauthClients',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<Array<UserMcpOauthClientListItem>, unknown> {
	const result = yield* d1('account-mcp-oauth-clients.all', () =>
		db
			.prepare(
				`SELECT id, client_id, label, redirect_uris_json, created_at, revoked_at
			FROM user_mcp_oauth_clients
			WHERE user_id = ?
			ORDER BY CASE WHEN revoked_at IS NULL THEN 0 ELSE 1 END, created_at DESC`,
			)
			.bind(userId)
			.all<UserMcpOauthClientRow>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map(toListItem)
})

export const listActiveUserMcpOauthClientIds = Effect.fn(
	'account-mcp-oauth-clients.listActiveUserMcpOauthClientIds',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<Array<string>, unknown> {
	const result = yield* d1('account-mcp-oauth-clients.all', () =>
		db
			.prepare(
				`SELECT client_id FROM user_mcp_oauth_clients WHERE user_id = ? AND revoked_at IS NULL`,
			)
			.bind(userId)
			.all<{ client_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map((row) => row.client_id)
})

export const listOwnedUserMcpOauthClientIds = Effect.fn(
	'account-mcp-oauth-clients.listOwnedUserMcpOauthClientIds',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<Array<string>, unknown> {
	const result = yield* d1('account-mcp-oauth-clients.all', () =>
		db
			.prepare(`SELECT client_id FROM user_mcp_oauth_clients WHERE user_id = ?`)
			.bind(userId)
			.all<{ client_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? []).map((row) => row.client_id)
})

export const userOwnsMcpOauthClient = Effect.fn(
	'account-mcp-oauth-clients.userOwnsMcpOauthClient',
)(function* (
	db: D1Database,
	userId: number,
	clientId: string,
): Effect.fn.Return<boolean, unknown> {
	const row = yield* d1('account-mcp-oauth-clients.first', () =>
		db
			.prepare(
				`SELECT client_id
			FROM user_mcp_oauth_clients
			WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL`,
			)
			.bind(userId, clientId)
			.first<{ client_id: string }>(),
	).pipe(Effect.mapError(outboundCause))
	return row?.client_id === clientId
})

export const markUserMcpOauthClientRevokedByClientId = Effect.fn(
	'account-mcp-oauth-clients.markUserMcpOauthClientRevokedByClientId',
)(function* (
	db: D1Database,
	userId: number,
	clientId: string,
): Effect.fn.Return<void, unknown> {
	yield* d1('account-mcp-oauth-clients.run', () =>
		db
			.prepare(
				`UPDATE user_mcp_oauth_clients
			SET revoked_at = ?
			WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL`,
			)
			.bind(
				DateTime.toDate(DateTime.nowUnsafe()).toISOString(),
				userId,
				clientId,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
})

const discardCreatedProviderClient = Effect.fn(
	'account-mcp-oauth-clients.discardCreatedProviderClient',
)(function* (input: {
	db: D1Database
	helpers: McpOauthClientHelpers
	userId: number
	clientId: string
	label: string
	redirectUris: Array<string>
}) {
	yield* Effect.gen(function* () {
		yield* outbound(
			'account-mcp-oauth-clients.deleteClient',
			() => input.helpers.deleteClient(input.clientId),
			{ timeout: Infinity },
		).pipe(Effect.mapError(outboundCause))
	}).pipe(
		Effect.catchCause(() =>
			Effect.gen(function* () {
				const now = (yield* DateTime.nowAsDate).toISOString()
				yield* d1('account-mcp-oauth-clients.run', () =>
					input.db
						.prepare(
							`INSERT INTO user_mcp_oauth_clients (
					id, user_id, client_id, label, redirect_uris_json, created_at, revoked_at
				) VALUES (?, ?, ?, ?, ?, ?, ?)`,
						)
						.bind(
							crypto.randomUUID(),
							input.userId,
							input.clientId,
							input.label,
							JSON.stringify(input.redirectUris),
							now,
							now,
						)
						.run(),
				).pipe(Effect.mapError(outboundCause))
			}),
		),
	)
})

export const mintUserMcpOauthClient = Effect.fn(
	'account-mcp-oauth-clients.mintUserMcpOauthClient',
)(function* (input: {
	db: D1Database
	helpers: McpOauthClientHelpers
	userId: number
	label: string
	redirectUris: Array<string>
}): Effect.fn.Return<
	| {
			ok: true
			client: UserMcpOauthClientListItem & { clientSecret: string }
	  }
	| { ok: false; error: string; status: number },
	unknown
> {
	const existing = yield* d1('account-mcp-oauth-clients.first', () =>
		input.db
			.prepare(
				`SELECT COUNT(*) AS count
			FROM user_mcp_oauth_clients
			WHERE user_id = ? AND revoked_at IS NULL`,
			)
			.bind(input.userId)
			.first<{ count: number }>(),
	).pipe(Effect.mapError(outboundCause))
	if ((existing?.count ?? 0) >= maxUserMcpOauthClients) {
		return {
			ok: false,
			error: `You can have at most ${maxUserMcpOauthClients} active MCP OAuth clients.`,
			status: 400,
		}
	}

	const created = yield* outbound(
		'account-mcp-oauth-clients.createClient',
		() =>
			input.helpers.createClient({
				clientName: input.label,
				redirectUris: input.redirectUris,
				tokenEndpointAuthMethod: 'client_secret_basic',
				grantTypes: ['authorization_code', 'refresh_token'],
				responseTypes: ['code'],
			}),
		{ timeout: Infinity },
	).pipe(Effect.mapError(outboundCause))
	if (!created.clientSecret) {
		yield* discardCreatedProviderClient({
			db: input.db,
			helpers: input.helpers,
			userId: input.userId,
			clientId: created.clientId,
			label: input.label,
			redirectUris: input.redirectUris,
		})
		return {
			ok: false,
			error: 'The OAuth provider did not return a client secret.',
			status: 500,
		}
	}

	const id = crypto.randomUUID()
	const createdAt = (yield* DateTime.nowAsDate).toISOString()
	const attempt3 = yield* Effect.gen(function* () {
		const inserted = yield* d1('account-mcp-oauth-clients.run', () =>
			input.db
				.prepare(
					`INSERT INTO user_mcp_oauth_clients (
					id, user_id, client_id, label, redirect_uris_json, created_at
				)
				SELECT ?, ?, ?, ?, ?, ?
				WHERE (
					SELECT COUNT(*)
					FROM user_mcp_oauth_clients
					WHERE user_id = ? AND revoked_at IS NULL
				) < ?`,
				)
				.bind(
					id,
					input.userId,
					created.clientId,
					input.label,
					JSON.stringify(input.redirectUris),
					createdAt,
					input.userId,
					maxUserMcpOauthClients,
				)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((inserted.meta.changes ?? 0) === 0) {
			yield* discardCreatedProviderClient({
				db: input.db,
				helpers: input.helpers,
				userId: input.userId,
				clientId: created.clientId,
				label: input.label,
				redirectUris: input.redirectUris,
			})
			return {
				kind: 'return',
				value: {
					ok: false,
					error: `You can have at most ${maxUserMcpOauthClients} active MCP OAuth clients.`,
					status: 400,
				},
			} as const
		}

		return { kind: 'continue' } as const
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				yield* discardCreatedProviderClient({
					db: input.db,
					helpers: input.helpers,
					userId: input.userId,
					clientId: created.clientId,
					label: input.label,
					redirectUris: input.redirectUris,
				})
				return yield* Effect.fail(error)
			}),
		),
	)
	if (attempt3.kind === 'return') return attempt3.value

	return {
		ok: true,
		client: {
			id,
			label: input.label,
			clientId: created.clientId,
			clientSecret: created.clientSecret,
			redirectUris: input.redirectUris,
			createdAt,
			revokedAt: null,
		},
	}
})

export const revokeUserMcpOauthClient = Effect.fn(
	'account-mcp-oauth-clients.revokeUserMcpOauthClient',
)(function* (input: {
	db: D1Database
	helpers: McpOauthClientHelpers
	userId: number
	id: string
}): Effect.fn.Return<
	{ ok: true } | { ok: false; error: string; status: number },
	unknown
> {
	const row = yield* d1('account-mcp-oauth-clients.first', () =>
		input.db
			.prepare(
				`SELECT id, client_id, revoked_at
			FROM user_mcp_oauth_clients
			WHERE id = ? AND user_id = ?`,
			)
			.bind(input.id, input.userId)
			.first<{ id: string; client_id: string; revoked_at: string | null }>(),
	).pipe(Effect.mapError(outboundCause))
	if (!row) {
		return { ok: false, error: 'OAuth client not found.', status: 404 }
	}
	if (row.revoked_at) {
		// Retry cleanup: a prior revoke may have marked the client revoked
		// before subscription rows were deleted.
		yield* deleteMcpEventSubscriptionsForOauthClient({
			db: input.db,
			oauthClientId: row.client_id,
		})
		return { ok: false, error: 'OAuth client is already revoked.', status: 400 }
	}

	yield* outbound(
		'account-mcp-oauth-clients.deleteClient',
		() => input.helpers.deleteClient(row.client_id),
		{ timeout: Infinity },
	).pipe(Effect.mapError(outboundCause))
	yield* d1('account-mcp-oauth-clients.run', () =>
		input.db
			.prepare(
				`UPDATE user_mcp_oauth_clients
			SET revoked_at = ?
			WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
			)
			.bind(
				DateTime.toDate(DateTime.nowUnsafe()).toISOString(),
				input.id,
				input.userId,
			)
			.run(),
	).pipe(Effect.mapError(outboundCause))
	yield* deleteMcpEventSubscriptionsForOauthClient({
		db: input.db,
		oauthClientId: row.client_id,
	})
	return { ok: true }
})

export const deleteOwnedMcpOauthClients = Effect.fn(
	'account-mcp-oauth-clients.deleteOwnedMcpOauthClients',
)(function* (input: {
	db: D1Database
	helpers: Pick<McpOauthClientHelpers, 'deleteClient'>
	userId: number
	warnings: Array<string>
}): Effect.fn.Return<number, unknown> {
	let clientIds: Array<string>
	{
		const attempt4 = yield* Effect.exit(
			Effect.gen(function* () {
				return yield* listOwnedUserMcpOauthClientIds(input.db, input.userId)
			}),
		)
		if (Exit.isFailure(attempt4)) {
			const error = Cause.squash(attempt4.cause)

			input.warnings.push(
				`MCP OAuth client listing failed: ${error instanceof Error ? error.message : String(error)}`,
			)
			return 0
		} else {
			clientIds = attempt4.value
		}
	}

	let deleted = 0
	for (const clientId of clientIds) {
		yield* Effect.gen(function* () {
			yield* outbound(
				'account-mcp-oauth-clients.deleteClient',
				() => input.helpers.deleteClient(clientId),
				{ timeout: Infinity },
			).pipe(Effect.mapError(outboundCause))
			deleted += 1
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.sync(() => {
					const error = Cause.squash(caughtCause)

					input.warnings.push(
						`MCP OAuth client delete failed for ${clientId}: ${error instanceof Error ? error.message : String(error)}`,
					)
				}),
			),
		)
	}
	return deleted
})

function toListItem(row: UserMcpOauthClientRow): UserMcpOauthClientListItem {
	return {
		id: row.id,
		label: row.label,
		clientId: row.client_id,
		redirectUris: parseStoredRedirectUris(row.redirect_uris_json),
		createdAt: row.created_at,
		revokedAt: row.revoked_at,
	}
}

function parseStoredRedirectUris(value: string) {
	const decoded = Result.try({
		try: (): unknown => JSON.parse(value),
		catch: (error) => error,
	})
	return Result.isSuccess(decoded) && Array.isArray(decoded.success)
		? decoded.success.filter((entry) => typeof entry === 'string')
		: []
}
