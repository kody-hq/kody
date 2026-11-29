// effect-edge: credential disconnection callbacks must return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Schema from 'effect/Schema'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	packageAppOauthClaimLabel,
	packageAppOauthClaimLabels,
} from '#app/package-app-oauth-consent-copy.ts'
import {
	listLivePackageAppOauthGrantsForPerson,
	findPackageAppGrantCredentialMapping,
	hasCredentialMappingOutsidePackageAppRevoke,
	revokePackageAppOauthGrantScope,
	revokePackageAppOauthGrantsForPersonApp,
	type PackageAppOauthGrant,
} from '#app/package-app-oauth-grants.ts'
import {
	readPackageAppOauthScope,
	visitorNeedKeysOfScopes,
} from '#app/package-app-oauth-scopes.ts'
import { resolvePackageAppOrgOwnerByHandle } from '#app/package-app-owner.ts'
import { listPackageAppRunApprovals } from '#app/package-app-run-consent.ts'
import { deleteMcpEventSubscriptionsForOauthClient } from '#mcp/events/subscriptions-repo.ts'
import { getSecretContextForAccountSecret } from '#app/account-secrets-data.ts'
import { deleteSecret } from '#mcp/secrets/service.ts'
import { resolvePackageListIconUrl } from '#universal/identity-icon-urls.ts'
import type {
	AccountConnectedAppsLoaderData,
	AccountConnectedAppView,
} from '#universal/loader-data.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	loadInboundMcpConnectionState,
	revokeConnectedMcpAgent,
} from '#worker/connected-mcp-agents.ts'
import type {
	OAuthGrantHelpers,
	OAuthGrantListHelpers,
} from '#worker/oauth-grants.ts'
import { resolveOAuthHelpers } from '#worker/oauth-helpers.ts'
import {
	loadInvokeManifestBySourceId,
	resolveSavedPackageForPackageAppSlug,
} from '#worker/package-invocations/module-artifacts.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	personalOrgId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { isPackageCredentialSuppliersEnabled } from '#worker/credentials/credential-suppliers-flag.ts'
import { deleteIntegration } from '#worker/integrations/service.ts'
import { deleteMcpServer } from '#worker/mcp-client/settings-service.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	disconnectCredentialAfterRevoke,
	disconnectSelectedCredentials as deleteSelectedCredentials,
} from '#app/package-app-credential-disconnect.ts'

type ConnectedAppsUser = NonNullable<
	Awaited<ReturnType<typeof readAuthenticatedAppUser>>
>

type MutationContext = {
	request: Request
	env: Env
	user: ConnectedAppsUser
}

/**
 * `/account/connected-apps`: every package app the person signed in to with
 * Kody, and every agent (MCP OAuth client) they approved in any org. Both
 * belong to the person, so the page is not scoped to an org.
 */
export const loadAccountConnectedAppsData = Effect.fn(
	'account-connected-apps.loadAccountConnectedAppsData',
)(function* (input: {
	env: Env
	user: ConnectedAppsUser
}): Effect.fn.Return<AccountConnectedAppsLoaderData, unknown> {
	const personId = input.user.mcpUser.userId
	const [grants, runApprovals, agentState] = yield* Effect.all(
		[
			legacy(
				'account-connected-apps.loadAccountConnectedAppsData.listLivePackageAppOauthGrantsForPerson',
				() =>
					listLivePackageAppOauthGrantsForPerson({
						db: input.env.APP_DB,
						personId,
					}),
			),
			legacy(
				'account-connected-apps.loadAccountConnectedAppsData.listPackageAppRunApprovals',
				() => listPackageAppRunApprovals(input.env.APP_DB, personId),
			),
			legacy(
				'account-connected-apps.loadAccountConnectedAppsData.resolveOAuthHelpers',
				() => resolveOAuthHelpers<OAuthGrantListHelpers>(input.env),
			)
				.pipe(
					Effect.flatMap((helpers) =>
						legacy(
							'account-connected-apps.loadAccountConnectedAppsData.loadInboundMcpConnectionState',
							() =>
								loadInboundMcpConnectionState(
									helpers,
									personalOrgId(personId),
									{
										env: input.env,
									},
								),
						),
					),
				)
				.pipe(
					Effect.catch(() =>
						Effect.succeed({
							uniqueClientCount: 0,
							agents: [],
							listingFailed: true,
						}),
					),
				),
		],
		{ concurrency: 'unbounded' },
	)
	const orgsByHandle = new Map<
		string,
		ReturnType<typeof resolvePackageAppOrgOwnerByHandle>
	>()
	const resolveOrg = (handle: string) => {
		let org = orgsByHandle.get(handle)
		if (!org) {
			org = resolvePackageAppOrgOwnerByHandle({ env: input.env, handle })
			orgsByHandle.set(handle, org)
		}
		return org
	}
	const apps = yield* Effect.forEach(
		grants,
		(grant) =>
			describeAppGrant(
				input.env,
				input.user.request,
				personId,
				grant,
				resolveOrg,
			),
		{ concurrency: connectedAppLookupConcurrency },
	)
	return {
		ok: true as const,
		apps,
		runApprovals: runApprovals.map(
			({ packageId, name, publisher, publisherName }) => ({
				packageId,
				appName: getPackageNameLeaf(name),
				publisher,
				publisherName,
			}),
		),
		agents: agentState.agents.map((agent) => ({
			clientId: agent.clientId,
			label: agent.label,
			kind: agent.kind,
			connectedAt: agent.connectedAt,
			lastUsedAt: agent.lastUsedAt,
		})),
		agentsUnavailable: agentState.listingFailed === true,
	}
})

const connectedAppLookupConcurrency = 8

function isOptionalPackageAppScope(scope: string) {
	const parsed = readPackageAppOauthScope(scope)
	return parsed !== null && parsed !== 'profile'
}

const describeAppGrant = Effect.fn('account-connected-apps.describeAppGrant')(
	function* (
		env: Env,
		request: ConnectedAppsUser['request'],
		personId: PersonId,
		grant: PackageAppOauthGrant,
		resolveOrg: (
			handle: string,
		) => ReturnType<typeof resolvePackageAppOrgOwnerByHandle>,
	): Effect.fn.Return<AccountConnectedAppView, unknown> {
		let appName = grant.kodyId
		let publisherName = grant.orgUsername
		let iconUrl: string | null = null
		const needDescriptions: Record<string, string> = {}
		let disconnectableCredentials: Array<DisconnectableCredential> = []
		let suppliersEnabled = false
		yield* Effect.gen(function* () {
			const org = yield* legacy(
				'account-connected-apps.describeAppGrant.resolveOrg',
				() => resolveOrg(grant.orgUsername),
			)
			if (org) {
				publisherName = org.displayName || grant.orgUsername
				suppliersEnabled = yield* legacy(
					'account-connected-apps.describeAppGrant.isPackageCredentialSuppliersEnabled',
					() =>
						isPackageCredentialSuppliersEnabled({
							db: env.APP_DB,
							orgId: org.userId,
							request,
						}),
				)
				const lookup = yield* legacy(
					'account-connected-apps.describeAppGrant.resolveSavedPackageForPackageAppSlug',
					() =>
						resolveSavedPackageForPackageAppSlug({
							db: env.APP_DB,
							userId: org.userId,
							slug: grant.kodyId,
						}),
				)
				if (lookup) {
					appName = getPackageNameLeaf(lookup.savedPackage.name)
					const source = yield* legacy(
						'account-connected-apps.describeAppGrant.getEntitySourceById',
						() => getEntitySourceById(env.APP_DB, lookup.savedPackage.sourceId),
					)
					iconUrl = resolvePackageListIconUrl({
						username: grant.orgUsername,
						kodyId: grant.kodyId,
						listingId: null,
						listingIconCommit: null,
						publishedCommit: source?.published_commit ?? null,
					})
					if (visitorNeedKeysOfScopes(grant.scopes).length > 0) {
						const { manifest } = yield* legacy(
							'account-connected-apps.describeAppGrant.loadInvokeManifestBySourceId',
							() =>
								loadInvokeManifestBySourceId({
									env,
									userId: org.userId,
									sourceId: lookup.savedPackage.sourceId,
								}),
						)
						for (const [key, need] of Object.entries(
							manifest.kody.app?.visitorNeeds ?? {},
						)) {
							needDescriptions[key] = need.description
						}
					}
				}
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					// The grant still lists (and can be revoked) when the app is gone.
				}),
			),
		)
		const orderedScopes = [...grant.scopes].sort()
		const optionalScopes = orderedScopes.filter(isOptionalPackageAppScope)
		if (suppliersEnabled) {
			disconnectableCredentials = yield* loadDisconnectableCredentials({
				env,
				personId,
				grantId: grant.id,
			})
		}
		const baseAllows = packageAppOauthClaimLabels(['profile']).map((label) => ({
			label,
			scope: null,
		}))
		return {
			appKey: `${grant.orgUsername}/${grant.kodyId}`,
			appName,
			publisherName,
			iconUrl,
			allows: [
				...baseAllows,
				...(yield* Effect.forEach(
					optionalScopes,
					Effect.fnUntraced(function* (scope) {
						return {
							label: packageAppOauthClaimLabel(scope, needDescriptions),
							scope,
							disconnectableCredentials:
								suppliersEnabled && scope.startsWith('need:')
									? yield* loadDisconnectableCredentials({
											env,
											personId,
											grantId: grant.id,
											needKey: scope.slice('need:'.length),
										})
									: [],
						}
					}),
					{ concurrency: 'unbounded' },
				)),
			],
			disconnectableCredentials,
			connectedAt: grant.createdAt,
			lastUsedAt: grant.lastUsedAt,
		}
	},
)

type DisconnectableCredential = { id: string; name: string }

const loadDisconnectableCredentials = Effect.fn(
	'account-connected-apps.loadDisconnectableCredentials',
)(function* (input: {
	env: Env
	personId: PersonId
	grantId: string
	needKey?: string
}): Effect.fn.Return<Array<DisconnectableCredential>, unknown> {
	const credentialIds =
		input.needKey === undefined
			? yield* loadDisconnectableMappingIds(input.env.APP_DB, input.grantId)
			: yield* legacy(
					'account-connected-apps.loadDisconnectableCredentials.findPackageAppGrantCredentialMapping',
					() =>
						findPackageAppGrantCredentialMapping({
							db: input.env.APP_DB,
							grantId: input.grantId,
							needKey: input.needKey!,
						}),
				)
	const ownerId = personalOrgId(input.personId)
	const candidates: Array<DisconnectableCredential> = []
	for (const id of new Set(credentialIds)) {
		if (
			yield* legacy(
				'account-connected-apps.loadDisconnectableCredentials.hasCredentialMappingOutsidePackageAppRevoke',
				() =>
					hasCredentialMappingOutsidePackageAppRevoke({
						db: input.env.APP_DB,
						credentialId: id,
						grantId: input.grantId,
						personId: input.personId,
						personOrgId: ownerId,
						needKey: input.needKey,
					}),
			)
		) {
			continue
		}
		const credential = yield* findPersonCredential({
			env: input.env,
			ownerId,
			id,
		})
		if (credential) candidates.push({ id, name: credential.name })
	}
	return candidates.sort((left, right) => left.name.localeCompare(right.name))
})

type PersonCredential = { id: string; name: string; family: string }

const findPersonCredential = Effect.fn(
	'account-connected-apps.findPersonCredential',
)(function* (input: {
	env: Env
	ownerId: string
	id: string
}): Effect.fn.Return<PersonCredential | null, unknown> {
	return yield* d1('account-connected-apps.findPersonCredential.first', () =>
		input.env.APP_DB.prepare(
			`SELECT id, name, family
		 FROM (
		   SELECT entry.id, entry.name, 'secret' AS family
		   FROM secret_entries AS entry
		   JOIN secret_buckets AS bucket ON bucket.id = entry.bucket_id
		   WHERE bucket.user_id = ? AND bucket.scope = 'user'
		     AND bucket.binding_key = '' AND bucket.deleted_at IS NULL
		     AND entry.deleted_at IS NULL
		   UNION ALL
		   SELECT id, name, 'integration' AS family
		   FROM user_integrations
		   WHERE user_id = ? AND deleted_at IS NULL
		   UNION ALL
		   SELECT id, name, 'mcp' AS family
		   FROM mcp_server_settings
		   WHERE user_id = ? AND deleted_at IS NULL
		 )
		 WHERE id = ?
		 LIMIT 1`,
		)
			.bind(input.ownerId, input.ownerId, input.ownerId, input.id)
			.first<PersonCredential>(),
	).pipe(Effect.mapError(outboundCause))
})

const deletePersonCredential = Effect.fn(
	'account-connected-apps.deletePersonCredential',
)(function* (input: {
	env: Env
	user: ConnectedAppsUser
	credentialId: string
}) {
	const ownerId = personalOrgId(input.user.mcpUser.userId)
	const credential = yield* findPersonCredential({
		env: input.env,
		ownerId,
		id: input.credentialId,
	})
	if (!credential) return false
	const audit = orgAuditWriterFromRequest(input.env, input.user.request)
	if (credential.family === 'secret') {
		return yield* legacy(
			'account-connected-apps.deletePersonCredential.deleteSecret',
			() =>
				deleteSecret({
					env: input.env,
					userId: ownerId,
					scope: 'user',
					name: credential.name,
					storageContext: getSecretContextForAccountSecret({
						scope: 'user',
						packageId: null,
					}),
					audit,
				}),
		)
	}
	if (credential.family === 'integration') {
		return yield* legacy(
			'account-connected-apps.deletePersonCredential.deleteIntegration',
			() =>
				deleteIntegration({
					env: input.env,
					userId: ownerId,
					name: credential.name,
					audit,
				}),
		)
	}
	return yield* legacy(
		'account-connected-apps.deletePersonCredential.deleteMcpServer',
		() =>
			deleteMcpServer({
				env: input.env,
				userId: ownerId,
				id: credential.id,
				audit,
			}),
	)
})

function parseAppKey(appKey: string) {
	const [orgUsername, kodyId, extra] = appKey.split('/')
	if (!orgUsername || !kodyId || extra !== undefined) return null
	return { orgUsername, kodyId }
}

/** Revoke a person's Sign in with Kody grant for one app. */
export const revokeAccountConnectedApp = Effect.fn(
	'account-connected-apps.revokeAccountConnectedApp',
)(function* ({
	request,
	env,
	user,
	appKey,
	disconnectCredentialIds = [],
}: MutationContext & {
	appKey: string
	disconnectCredentialIds?: Array<string>
}) {
	const parsed = parseAppKey(appKey)
	if (!parsed) {
		return operationResult(
			{ ok: false as const, error: 'Connected app not found.' as const },
			404,
		)
	}
	const grant = yield* legacy(
		'account-connected-apps.revokeAccountConnectedApp.listLivePackageAppOauthGrantsForPerson',
		() =>
			listLivePackageAppOauthGrantsForPerson({
				db: env.APP_DB,
				personId: user.mcpUser.userId,
			}),
	).pipe(
		Effect.map((grants) =>
			grants.find(
				(item) =>
					item.orgUsername === parsed.orgUsername &&
					item.kodyId === parsed.kodyId,
			),
		),
	)
	const mappings = new Set(
		grant ? yield* loadDisconnectableMappingIds(env.APP_DB, grant.id) : [],
	)
	yield* legacy(
		'account-connected-apps.revokeAccountConnectedApp.revokePackageAppOauthGrantsForPersonApp',
		() =>
			revokePackageAppOauthGrantsForPersonApp({
				db: env.APP_DB,
				personId: user.mcpUser.userId,
				orgUsername: parsed.orgUsername,
				kodyId: parsed.kodyId,
			}),
	)
	if (disconnectCredentialIds.length > 0 && grant) {
		yield* legacy(
			'account-connected-apps.revokeAccountConnectedApp.disconnectCredentialAfterRevoke',
			() =>
				disconnectCredentialAfterRevoke(() =>
					runEdge(
						disconnectSelectedCredentials({
							env,
							user,
							appKey: parsed,
							grantId: grant.id,
							credentialIds: disconnectCredentialIds.filter((id) =>
								mappings.has(id),
							),
						}),
					),
				),
		)
	}
	yield* Effect.forkDetach(
		legacy(
			'account-connected-apps.revokeAccountConnectedApp.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'package_app_grant_revoke',
					result: 'success',
					email: user.email,
					ip: getRequestIp(request) ?? undefined,
					path: new URL(request.url).pathname,
					clientId: appKey,
				}),
		),
		{ startImmediately: true },
	)
	return operationResult({ ok: true as const })
})

export const revokeAccountConnectedAppScope = Effect.fn(
	'account-connected-apps.revokeAccountConnectedAppScope',
)(function* ({
	request,
	env,
	user,
	appKey,
	scope,
	disconnectCredentialIds = [],
}: MutationContext & {
	appKey: string
	scope: string
	disconnectCredentialIds?: Array<string>
}) {
	const parsed = parseAppKey(appKey)
	if (!parsed || !isOptionalPackageAppScope(scope)) {
		return operationResult(
			{ ok: false as const, error: 'Connected app scope not found.' as const },
			404,
		)
	}
	const grant = yield* legacy(
		'account-connected-apps.revokeAccountConnectedAppScope.listLivePackageAppOauthGrantsForPerson',
		() =>
			listLivePackageAppOauthGrantsForPerson({
				db: env.APP_DB,
				personId: user.mcpUser.userId,
			}),
	).pipe(
		Effect.map((grants) =>
			grants.find(
				(item) =>
					item.orgUsername === parsed.orgUsername &&
					item.kodyId === parsed.kodyId,
			),
		),
	)
	const mappedIds =
		grant && scope.startsWith('need:')
			? new Set(
					yield* legacy(
						'account-connected-apps.revokeAccountConnectedAppScope.findPackageAppGrantCredentialMapping',
						() =>
							findPackageAppGrantCredentialMapping({
								db: env.APP_DB,
								grantId: grant.id,
								needKey: scope.slice('need:'.length),
							}),
					),
				)
			: new Set<string>()
	const revoked = yield* legacy(
		'account-connected-apps.revokeAccountConnectedAppScope.revokePackageAppOauthGrantScope',
		() =>
			revokePackageAppOauthGrantScope({
				db: env.APP_DB,
				personId: user.mcpUser.userId,
				orgUsername: parsed.orgUsername,
				kodyId: parsed.kodyId,
				scope,
			}),
	)
	if (!revoked) {
		return operationResult(
			{ ok: false as const, error: 'Connected app scope not found.' as const },
			404,
		)
	}
	if (scope.startsWith('need:') && disconnectCredentialIds.length > 0) {
		if (grant) {
			yield* legacy(
				'account-connected-apps.revokeAccountConnectedAppScope.disconnectCredentialAfterRevoke',
				() =>
					disconnectCredentialAfterRevoke(() =>
						runEdge(
							disconnectSelectedCredentials({
								env,
								user,
								appKey: parsed,
								grantId: grant.id,
								needKey: scope.slice('need:'.length),
								credentialIds: disconnectCredentialIds.filter((id) =>
									mappedIds.has(id),
								),
							}),
						),
					),
			)
		}
	}
	yield* Effect.forkDetach(
		legacy(
			'account-connected-apps.revokeAccountConnectedAppScope.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'package_app_grant_scope_revoke',
					result: 'success',
					email: user.email,
					ip: getRequestIp(request) ?? undefined,
					path: new URL(request.url).pathname,
					clientId: appKey,
				}),
		),
		{ startImmediately: true },
	)
	return operationResult({ ok: true as const })
})

const loadDisconnectableMappingIds = Effect.fn(
	'account-connected-apps.loadDisconnectableMappingIds',
)(function* (db: D1Database, grantId: string) {
	const result = yield* d1(
		'account-connected-apps.loadDisconnectableMappingIds.all',
		() =>
			db
				.prepare(
					`SELECT credential_ids_json
			 FROM package_app_grant_credential_mappings
			 WHERE grant_id = ?`,
				)
				.bind(grantId)
				.all<{ credential_ids_json: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const decodeJson = Schema.decodeUnknownEffect(
		Schema.fromJsonString(Schema.Unknown),
	)
	const rows = yield* Effect.forEach(
		result.results ?? [],
		(row) =>
			decodeJson(row.credential_ids_json).pipe(
				Effect.map((parsed) =>
					Array.isArray(parsed)
						? parsed.filter(
								(id): id is string => typeof id === 'string' && id.length > 0,
							)
						: [],
				),
				Effect.catch(() => Effect.succeed([])),
			),
		{ concurrency: 1 },
	)
	return rows.flat()
})

const disconnectSelectedCredentials = Effect.fn(
	'account-connected-apps.disconnectSelectedCredentials',
)(function* (input: {
	env: Env
	user: ConnectedAppsUser
	appKey: { orgUsername: string; kodyId: string }
	grantId: string
	credentialIds: ReadonlyArray<string>
	needKey?: string
}) {
	const owner = yield* legacy(
		'account-connected-apps.disconnectSelectedCredentials.resolvePackageAppOrgOwnerByHandle',
		() =>
			resolvePackageAppOrgOwnerByHandle({
				env: input.env,
				handle: input.appKey.orgUsername,
			}),
	)
	if (
		!owner ||
		!(yield* legacy(
			'account-connected-apps.disconnectSelectedCredentials.isPackageCredentialSuppliersEnabled',
			() =>
				isPackageCredentialSuppliersEnabled({
					db: input.env.APP_DB,
					orgId: owner.userId,
					request: input.user.request,
				}),
		))
	) {
		return
	}
	yield* legacy(
		'account-connected-apps.disconnectSelectedCredentials.deleteSelectedCredentials',
		() =>
			deleteSelectedCredentials({
				selectedCredentialIds: input.credentialIds,
				mappedCredentialIds: new Set(input.credentialIds),
				isReferenced: (credentialId) =>
					hasCredentialMappingOutsidePackageAppRevoke({
						db: input.env.APP_DB,
						credentialId,
						grantId: input.grantId,
						personId: input.user.mcpUser.userId,
						personOrgId: personalOrgId(input.user.mcpUser.userId),
						needKey: input.needKey,
					}),
				deleteCredential: (credentialId) =>
					runEdge(
						deletePersonCredential({
							env: input.env,
							user: input.user,
							credentialId,
						}),
					),
			}),
	)
})

/** Disconnect an agent from every org the person approved it for. */
export const revokeAccountConnectedAppAgent = Effect.fn(
	'account-connected-apps.revokeAccountConnectedAppAgent',
)(function* ({
	request,
	env,
	user,
	clientId,
}: MutationContext & { clientId: string }) {
	const helpers = yield* legacy(
		'account-connected-apps.revokeAccountConnectedAppAgent.resolveOAuthHelpers',
		() => resolveOAuthHelpers<OAuthGrantHelpers>(env),
	)
	if (!helpers) {
		return operationResult(
			{
				ok: false as const,
				error: 'Connected agent listing is unavailable.' as const,
			},
			503,
		)
	}
	const personId = personalOrgId(user.mcpUser.userId)
	const revoked = yield* legacy(
		'account-connected-apps.revokeAccountConnectedAppAgent.revokeConnectedMcpAgent',
		() =>
			revokeConnectedMcpAgent({
				helpers,
				userId: personId,
				clientId,
				env,
			}),
	)
	yield* legacy(
		'account-connected-apps.revokeAccountConnectedAppAgent.deleteMcpEventSubscriptionsForOauthClient',
		() =>
			deleteMcpEventSubscriptionsForOauthClient({
				db: env.APP_DB,
				oauthClientId: clientId,
				userId: personId,
			}),
	)
	if ('error' in revoked) {
		return operationResult(
			{ ok: false as const, error: 'Connected agent not found.' as const },
			404,
		)
	}
	yield* Effect.forkDetach(
		legacy(
			'account-connected-apps.revokeAccountConnectedAppAgent.logAuditEvent',
			() =>
				logAuditEvent({
					db: auditDatabaseFromEnv(env),
					category: 'oauth',
					action: 'mcp_inbound_grant_revoke',
					result: 'success',
					email: user.email,
					ip: getRequestIp(request) ?? undefined,
					path: new URL(request.url).pathname,
					clientId,
				}),
		),
		{ startImmediately: true },
	)
	return operationResult({ ok: true as const })
})
