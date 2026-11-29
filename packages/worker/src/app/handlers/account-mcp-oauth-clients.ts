import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	getOAuthClientHelpers,
	listUserMcpOauthClients,
	mintUserMcpOauthClient,
	parseClientLabel,
	parseRedirectUriText,
	revokeUserMcpOauthClient,
	type UserMcpOauthClientListItem,
} from '#app/account-mcp-oauth-clients.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import type { AccountMcpOauthClientsLoaderData } from '#universal/loader-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
export const loadClientsPayload = Effect.fn(
	'account-mcp-oauth-clients.loadClientsPayload',
)(function* (
	db: D1Database,
	userId: number,
): Effect.fn.Return<AccountMcpOauthClientsLoaderData, unknown> {
	const clients: Array<UserMcpOauthClientListItem> = yield* legacy(
		'account-mcp-oauth-clients.loadClientsPayload.listUserMcpOauthClients',
		() => listUserMcpOauthClients(db, userId),
	)
	return {
		ok: true as const,
		clients,
	}
})

type ClientOperationContext = {
	request: Request
	env: Env
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
}
export const createAccountMcpOauthClient = Effect.fn(
	'account-mcp-oauth-clients.createAccountMcpOauthClient',
)(function* ({
	request,
	env,
	user,
	label: labelInput,
	redirectUris: redirectUriText,
}: ClientOperationContext & { label: string; redirectUris: string }) {
	const requestIp = getRequestIp(request) ?? undefined

	if (!user.emailVerified) {
		return operationResult(
			{
				ok: false as const,
				error:
					'Verify your email before creating an MCP OAuth client.' as const,
			},
			403,
		)
	}

	const label = parseClientLabel(labelInput)
	if (!label.ok) {
		return operationResult({ ok: false as const, error: label.error }, 400)
	}
	const redirectUris = parseRedirectUriText(redirectUriText)
	if (!redirectUris.ok) {
		return operationResult(
			{ ok: false as const, error: redirectUris.error },
			400,
		)
	}

	let helpers: ReturnType<typeof getOAuthClientHelpers>
	const outcome1 = yield* Effect.sync(() => {
		helpers = getOAuthClientHelpers(env)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				return {
					value: operationResult(
						{
							ok: false as const,
							error: 'OAuth client registration is unavailable.' as const,
						},
						503,
					),
				}
			}),
		),
	)
	if (outcome1) return outcome1.value

	const minted = yield* legacy(
		'account-mcp-oauth-clients.createAccountMcpOauthClient.mintUserMcpOauthClient',
		() =>
			mintUserMcpOauthClient({
				db: env.APP_DB,
				helpers,
				userId: user.userId,
				label: label.label,
				redirectUris: redirectUris.uris,
			}),
	)
	if (!minted.ok) {
		return operationResult(
			{ ok: false as const, error: minted.error },
			minted.status,
		)
	}

	yield* Effect.forkDetach(
		legacy(
			'account-mcp-oauth-clients.createAccountMcpOauthClient.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'mcp_oauth_client_create',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: new URL(request.url).pathname,
					clientId: minted.client.clientId,
				}),
		),
		{ startImmediately: true },
	)
	return operationResult({
		ok: true as const,
		createdClient: minted.client,
	})
})
export const revokeAccountMcpOauthClient = Effect.fn(
	'account-mcp-oauth-clients.revokeAccountMcpOauthClient',
)(function* ({
	request,
	env,
	user,
	id: clientId,
}: ClientOperationContext & { id: string }) {
	const requestIp = getRequestIp(request) ?? undefined

	const id = clientId.trim()
	if (!id) {
		return operationResult(
			{ ok: false as const, error: 'OAuth client id is required.' as const },
			400,
		)
	}

	let helpers: ReturnType<typeof getOAuthClientHelpers>
	const outcome2 = yield* Effect.sync(() => {
		helpers = getOAuthClientHelpers(env)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				return {
					value: operationResult(
						{
							ok: false as const,
							error: 'OAuth client registration is unavailable.' as const,
						},
						503,
					),
				}
			}),
		),
	)
	if (outcome2) return outcome2.value

	const revoked = yield* legacy(
		'account-mcp-oauth-clients.revokeAccountMcpOauthClient.revokeUserMcpOauthClient',
		() =>
			revokeUserMcpOauthClient({
				db: env.APP_DB,
				helpers,
				userId: user.userId,
				id,
			}),
	)
	if (!revoked.ok) {
		return operationResult(
			{ ok: false as const, error: revoked.error },
			revoked.status,
		)
	}

	yield* Effect.forkDetach(
		legacy(
			'account-mcp-oauth-clients.revokeAccountMcpOauthClient.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'mcp_oauth_client_revoke',
					result: 'success',
					email: user.email,
					ip: requestIp,
					path: new URL(request.url).pathname,
				}),
		),
		{ startImmediately: true },
	)
	return operationResult({ ok: true as const, revokedClientId: id })
})
