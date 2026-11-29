// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { buildMcpServerAuthorizeUrl } from '#worker/mcp-client/authorize-consent.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { requireAuthenticatedPageUser } from '#app/page-auth.ts'
import { callCapabilityAsWebsite } from '#app/website-capability.ts'
import { mcpServerAddCapability } from '#mcp/capabilities/mcp-servers/mcp-server-add.ts'
import { mcpServerReconnectCapability } from '#mcp/capabilities/mcp-servers/mcp-server-reconnect.ts'
import { mcpServerRemoveCapability } from '#mcp/capabilities/mcp-servers/mcp-server-remove.ts'
import { mcpServerSetEnabledCapability } from '#mcp/capabilities/mcp-servers/mcp-server-set-enabled.ts'
import {
	mcpOAuthReturnCookie,
	readMcpOAuthReturnCookie,
} from '#universal/mcp-oauth-return.ts'
import { orgSectionRestPath } from '#universal/org-section-hrefs.ts'
import { routes } from '#universal/routes.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import { createMcpClientHubClient } from '#worker/mcp-client/hub-client.ts'
import { mcpOAuthAttemptActorFromIds } from '#worker/mcp-client/oauth-attempt.ts'
import { enrichMcpOAuthProviderError } from '#worker/mcp-client/oauth-provider-error.ts'
import { extractMcpServerIdFromOAuthState } from '#worker/mcp-client/oauth-state.ts'
import { normalizeMcpPreRegisteredOAuthClientInput } from '#worker/mcp-client/preregistered-oauth-client.ts'
import { getMcpServerOwnerId } from '#worker/mcp-client/settings-repo.ts'
import {
	getMcpServerSettingById,
	resolveMcpServerOAuthClientUrls,
	setMcpServerLastError,
	setMcpServerPreRegisteredOAuthClient,
	setMcpServerUsage,
} from '#worker/mcp-client/settings-service.ts'
import type { McpServerConnectResult } from '#worker/mcp-client/types.ts'
import {
	orgAuditWriterFromRequest,
	recordOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { waitUntil } from 'cloudflare:workers'

type AuthenticatedUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

/**
 * The request to finish an MCP OAuth callback as. The callback URL has no
 * org, so the session binds the person's signup org; the pending state lives
 * in the hub of the org that owns the server named in `state`. That org is
 * used when the person can write its integrations, the same check the
 * consent page made before sending them to the provider. Rejects when the
 * person cannot, so the caller falls back to the session request.
 */
const callbackRequestForServer = Effect.fn(
	'account-mcp-servers.callbackRequestForServer',
)(function* (input: {
	env: Env
	url: URL
	user: AuthenticatedUser
}): Effect.fn.Return<RequestContext, unknown> {
	const fallback = input.user.request
	const serverId = extractMcpServerIdFromOAuthState(
		input.url.searchParams.get('state'),
	)
	if (!serverId) return fallback
	const ownerId = yield* legacy(
		'account-mcp-servers.callbackRequestForServer.getMcpServerOwnerId',
		() =>
			getMcpServerOwnerId({
				db: input.env.APP_DB,
				id: serverId,
			}),
	)
	if (!ownerId || ownerId === fallback.org.id) return fallback
	const orgBinding = yield* legacy(
		'account-mcp-servers.callbackRequestForServer.loadOrgBindingForOrg',
		() =>
			loadOrgBindingForOrg(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				ownerId,
			),
	)
	if (!orgBinding) return fallback
	const request = deriveRequestContext({
		user: input.user.mcpUser,
		source: { kind: 'session' },
		orgBinding,
	})
	yield* legacy('account-mcp-servers.callbackRequestForServer.authorize', () =>
		authorize({ env: input.env, request }, 'integration:write'),
	)
	return request
})

/**
 * Completes the OAuth authorization redirect from a remote MCP server. The
 * browser session cookie identifies the user; the hub of the org that owns
 * the server holds the pending OAuth state matching the `state` parameter.
 */
export function createAccountMcpServersOauthCallbackHandler(env: Env) {
	return ({ request }: { request: Request }) =>
		runEdge(
			Effect.gen(function* () {
				if (request.method === 'HEAD') {
					return new Response(null, { status: 200 as const })
				}

				const user = yield* legacy(
					'account-mcp-servers.createAccountMcpServersOauthCallbackHandler.requireAuthenticatedPageUser',
					() => requireAuthenticatedPageUser(request, env),
				)
				if (user instanceof Response) {
					return user
				}

				const callbackRequest = yield* callbackRequestForServer({
					env,
					url: new URL(request.url),
					user,
				}).pipe(Effect.catch(() => Effect.succeed(user.request)))
				const ownerId = ownerIdFromCaller({
					request: callbackRequest,
					user: user.mcpUser,
				})
				const hub = createMcpClientHubClient({
					env,
					userId: ownerId,
					waitUntil,
				})
				const oauth = resolveMcpServerOAuthClientUrls({
					env,
					requestUrl: request.url,
				})
				const {
					authSuccess,
					authError,
					serverName,
					serverId,
					authorizationNeeded,
					lastError,
				} = yield* legacy(
					'account-mcp-servers.createAccountMcpServersOauthCallbackHandler.handleOAuthCallback',
					() =>
						hub.handleOAuthCallback({
							url: request.url,
							callbackUrl: oauth.callbackUrl,
							actor: mcpOAuthAttemptActorFromIds({
								ownerOrgId: ownerId,
								personId: user.mcpUser.userId,
							}),
						}),
				).pipe(
					Effect.catch((error) =>
						Effect.succeed({
							authSuccess: false,
							authError: getErrorMessage(error),
							serverName: null,
							serverId: null,
							authorizationNeeded: false,
							lastError: null,
						}),
					),
				)
				const enrichedAuthError = authError
					? enrichMcpOAuthProviderError(authError, oauth)
					: authError

				if (serverId && authSuccess && !lastError) {
					yield* legacy(
						'account-mcp-servers.createAccountMcpServersOauthCallbackHandler.setMcpServerLastError',
						() =>
							setMcpServerLastError({
								env,
								userId: ownerId,
								id: serverId,
								lastError: null,
							}),
					).pipe(Effect.catch(Effect.fnUntraced(function* () {})))
				} else if (serverId && lastError) {
					yield* legacy(
						'account-mcp-servers.createAccountMcpServersOauthCallbackHandler.setMcpServerLastError',
						() =>
							setMcpServerLastError({
								env,
								userId: ownerId,
								id: serverId,
								lastError: enrichedAuthError
									? { ...lastError, message: enrichedAuthError }
									: lastError,
							}),
					).pipe(Effect.catch(Effect.fnUntraced(function* () {})))
				}

				const returnToOnboarding =
					readMcpOAuthReturnCookie(request.headers.get('Cookie')) != null
				const orgSlug = callbackRequest.org.slug?.trim() || user.username
				const target = returnToOnboarding
					? new URL(routes.onboardingStep2.href(), request.url)
					: new URL(
							orgSectionRestPath(
								orgSlug,
								'mcp-servers',
								serverId ? serverId : '',
							),
							request.url,
						)
				if (authorizationNeeded) {
					target.searchParams.set('auth', serverId ? 'required' : 'retry')
				} else if (authSuccess) {
					target.searchParams.set('auth', 'success')
					if (serverName) {
						target.searchParams.set('server', serverName)
					}
				} else {
					target.searchParams.set('auth', 'error')
					target.searchParams.set(
						'reason',
						enrichedAuthError ?? 'Authorization failed.',
					)
				}
				const headers = new Headers({ Location: target.toString() })
				if (returnToOnboarding) {
					headers.append(
						'Set-Cookie',
						mcpOAuthReturnCookie({
							value: '',
							secure: new URL(request.url).protocol === 'https:',
						}),
					)
				}
				return new Response(null, { status: 303 as const, headers })
			}),
		)
}

const handleAddAction = Effect.fn('account-mcp-servers.handleAddAction')(
	function* (input: {
		env: Env
		user: AuthenticatedUser
		name: string
		url: string
		bearerToken?: string
		request: Request
	}) {
		const bearerToken = input.bearerToken?.trim()
		const added = yield* legacy(
			'account-mcp-servers.handleAddAction.callCapabilityAsWebsite',
			() =>
				callCapabilityAsWebsite(input, mcpServerAddCapability, {
					name: input.name.trim(),
					url: input.url.trim(),
					...(bearerToken ? { bearerToken } : {}),
				}),
		)
		return operationResult({
			ok: true as const,
			selectedServerId: added.id,
			name: added.name,
			state: added.state,
			toolCount: added.toolCount,
			error: added.error,
			authUrl: added.authUrl,
		})
	},
)

const handleConnectionAction = Effect.fn(
	'account-mcp-servers.handleConnectionAction',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	id: string
	request: Request
	kind: 'reconnect' | 'refresh'
}) {
	if (input.kind === 'reconnect') {
		const result = yield* legacy(
			'account-mcp-servers.handleConnectionAction.callCapabilityAsWebsite',
			() =>
				callCapabilityAsWebsite(input, mcpServerReconnectCapability, {
					server: input.id,
				}),
		)
		return operationResult({
			ok: true as const,
			selectedServerId: result.id,
			name: result.name,
			state: result.state,
			toolCount: result.toolCount,
			error: result.error,
			authUrl: result.authUrl,
		})
	}
	const setting = yield* requireSetting(input)
	const ownerOrgId = ownerIdFromCaller({
		request: input.user.request,
		user: input.user.mcpUser,
	})
	const hub = createMcpClientHubClient({
		env: input.env,
		userId: ownerOrgId,
		waitUntil,
	})
	const result = yield* legacy(
		'account-mcp-servers.handleConnectionAction.refreshServer',
		() => hub.refreshServer({ serverId: setting.id }),
	)
	if (result.state === 'ready') {
		yield* legacy(
			'account-mcp-servers.handleConnectionAction.setMcpServerLastError',
			() =>
				setMcpServerLastError({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					id: setting.id,
					lastError: null,
				}),
		).pipe(Effect.catch(Effect.fnUntraced(function* () {})))
	} else if (result.lastError) {
		yield* legacy(
			'account-mcp-servers.handleConnectionAction.setMcpServerLastError',
			() =>
				setMcpServerLastError({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					id: setting.id,
					lastError: result.lastError!,
				}),
		).pipe(Effect.catch(Effect.fnUntraced(function* () {})))
	}
	return operationResult(connectionOutcome(input, setting, result))
})

const handleSetEnabledAction = Effect.fn(
	'account-mcp-servers.handleSetEnabledAction',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	id: string
	enabled: boolean
	request: Request
}) {
	const updated = yield* legacy(
		'account-mcp-servers.handleSetEnabledAction.callCapabilityAsWebsite',
		() =>
			callCapabilityAsWebsite(input, mcpServerSetEnabledCapability, {
				server: input.id,
				enabled: input.enabled,
			}),
	)
	return operationResult({ ok: true as const, selectedServerId: updated.id })
})

const handleSetUsageAction = Effect.fn(
	'account-mcp-servers.handleSetUsageAction',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	id: string
	usageMode: 'any' | 'packages'
	allowedPackageIds: string[]
	request: Request
}) {
	const setting = yield* requireSetting(input)
	const usageMode = input.usageMode.trim()
	if (usageMode !== 'any' && usageMode !== 'packages') {
		return yield* Effect.fail(new Error('Usage must be any or packages.'))
	}
	const allowedPackageIds =
		usageMode === 'packages' ? input.allowedPackageIds : []
	const updated = yield* legacy(
		'account-mcp-servers.handleSetUsageAction.setMcpServerUsage',
		() =>
			setMcpServerUsage({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				id: setting.id,
				usageMode,
				allowedPackageIds,
				audit: orgAuditWriterFromRequest(input.env, input.user.request),
			}),
	)
	return operationResult({ ok: true as const, selectedServerId: updated.id })
})

const handleDeleteAction = Effect.fn('account-mcp-servers.handleDeleteAction')(
	function* (input: {
		env: Env
		user: AuthenticatedUser
		id: string
		request: Request
	}) {
		const deleted = yield* legacy(
			'account-mcp-servers.handleDeleteAction.callCapabilityAsWebsite',
			() =>
				callCapabilityAsWebsite(input, mcpServerRemoveCapability, {
					server: input.id,
				}),
		)
		if (!deleted.removed) {
			return operationResult(
				{ ok: false as const, error: 'MCP server not found.' as const },
				404,
			)
		}
		return operationResult({ ok: true as const, deletedServerId: deleted.id })
	},
)

/**
 * Save, replace, or remove a server's pre-registered OAuth client. Only this
 * settings page can do it; no capability takes a client secret. The secret
 * is never echoed: responses carry the client id alone.
 */
const handleOAuthClientAction = Effect.fn(
	'account-mcp-servers.handleOAuthClientAction',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	id: string
	clientId?: string
	clientSecret?: string
	request: Request
	kind: 'set' | 'remove'
}) {
	yield* legacy('account-mcp-servers.handleOAuthClientAction.authorize', () =>
		authorize(
			{ env: input.env, request: input.user.request },
			'integration:write',
		),
	)
	const setting = yield* requireSetting(input)
	let client: { clientId: string; clientSecret: string } | null = null
	if (input.kind === 'set') {
		const parsed = normalizeMcpPreRegisteredOAuthClientInput({
			clientId: input.clientId,
			clientSecret: input.clientSecret,
		})
		if (!parsed.ok) {
			return operationResult({ ok: false as const, error: parsed.error }, 400)
		}
		client = { clientId: parsed.clientId, clientSecret: parsed.clientSecret }
	}
	const change = yield* legacy(
		'account-mcp-servers.handleOAuthClientAction.setMcpServerPreRegisteredOAuthClient',
		() =>
			setMcpServerPreRegisteredOAuthClient({
				env: input.env,
				userId: ownerIdFromCaller({
					request: input.user.request,
					user: input.user.mcpUser,
				}),
				personId: input.user.mcpUser.userId,
				id: setting.id,
				callbackUrl: resolveMcpServerOAuthClientUrls({
					env: input.env,
					requestUrl: input.request.url,
				}).callbackUrl,
				client,
			}),
	)
	if (!change.changed) {
		return operationResult(
			{
				ok: false as const,
				error: 'This server has no OAuth client configured.' as const,
			},
			400,
		)
	}
	yield* legacy(
		'account-mcp-servers.handleOAuthClientAction.recordOrgAuditEvent',
		() =>
			recordOrgAuditEvent(
				orgAuditWriterFromRequest(input.env, input.user.request),
				{
					orgId: input.user.request.org.id,
					action: client
						? change.previousClientId
							? 'mcp_server.oauth_client_replaced'
							: 'mcp_server.oauth_client_set'
						: 'mcp_server.oauth_client_removed',
					resourceType: 'mcp_server',
					resourceId: setting.id,
					details: {
						serverName: setting.name,
						clientId: client?.clientId ?? change.previousClientId,
					},
				},
			),
	)
	return operationResult({
		...connectionOutcome(input, setting, change.connection),
		oauthClientId: client?.clientId ?? null,
	})
})

const requireSetting = Effect.fn('account-mcp-servers.requireSetting')(
	function* (input: { env: Env; user: AuthenticatedUser; id: string }) {
		const id = input.id.trim()
		if (!id) {
			return yield* Effect.fail(new Error('MCP server id is required.'))
		}
		const setting = yield* legacy(
			'account-mcp-servers.requireSetting.getMcpServerSettingById',
			() =>
				getMcpServerSettingById({
					env: input.env,
					userId: ownerIdFromCaller({
						request: input.user.request,
						user: input.user.mcpUser,
					}),
					id,
				}),
		)
		if (!setting) {
			return yield* Effect.fail(new Error('MCP server not found.'))
		}
		return setting
	},
)

const mcpSettingsOperation = Effect.fn(
	'account-mcp-servers.mcpSettingsOperation',
)(function* <T>(run: () => Effect.Effect<T, unknown>) {
	return yield* Effect.gen(function* () {
		return yield* run()
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				return operationResult(
					{
						ok: false as const,
						error:
							error instanceof Error
								? error.message
								: 'Unable to update MCP server settings.',
					},
					error instanceof AuthorizationError ? 403 : 400,
				)
			}),
		),
	)
})

export function addAccountMcpServer(
	input: Parameters<typeof handleAddAction>[0],
) {
	return mcpSettingsOperation(() => handleAddAction({ ...input }))
}

export function reconnectAccountMcpServer(
	input: Omit<Parameters<typeof handleConnectionAction>[0], 'kind'>,
) {
	return mcpSettingsOperation(() =>
		handleConnectionAction({ ...input, kind: 'reconnect' }),
	)
}

export function refreshAccountMcpServer(
	input: Omit<Parameters<typeof handleConnectionAction>[0], 'kind'>,
) {
	return mcpSettingsOperation(() =>
		handleConnectionAction({ ...input, kind: 'refresh' }),
	)
}

export function setAccountMcpServerEnabled(
	input: Parameters<typeof handleSetEnabledAction>[0],
) {
	return mcpSettingsOperation(() => handleSetEnabledAction({ ...input }))
}

export function setAccountMcpServerUsage(
	input: Parameters<typeof handleSetUsageAction>[0],
) {
	return mcpSettingsOperation(() => handleSetUsageAction({ ...input }))
}

export function deleteAccountMcpServer(
	input: Parameters<typeof handleDeleteAction>[0],
) {
	return mcpSettingsOperation(() => handleDeleteAction({ ...input }))
}

export function setAccountMcpServerOAuthClient(
	input: Omit<Parameters<typeof handleOAuthClientAction>[0], 'kind'>,
) {
	return mcpSettingsOperation(() =>
		handleOAuthClientAction({ ...input, kind: 'set' }),
	)
}

export function removeAccountMcpServerOAuthClient(
	input: Omit<Parameters<typeof handleOAuthClientAction>[0], 'kind'>,
) {
	return mcpSettingsOperation(() =>
		handleOAuthClientAction({ ...input, kind: 'remove' }),
	)
}

function connectionOutcome(
	input: { env: Env; request: Request; user: AuthenticatedUser },
	setting: { id: string; name: string },
	connection: McpServerConnectResult,
) {
	const oauth = resolveMcpServerOAuthClientUrls({
		env: input.env,
		requestUrl: input.request.url,
	})
	return {
		ok: true as const,
		selectedServerId: setting.id,
		name: setting.name,
		state: connection.state,
		toolCount: connection.toolCount,
		error: connection.error,
		authUrl: connection.authorizationPending
			? buildMcpServerAuthorizeUrl({
					appOrigin: oauth.clientOrigin,
					orgSlug: input.user.request.org.slug?.trim() || input.user.username,
					serverId: setting.id,
				})
			: null,
	}
}
