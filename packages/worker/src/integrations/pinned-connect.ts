/**
 * "Connect your own account" through an org's OAuth app (ADR 0068 amendment
 * 2026-10-29). The app and connection live in the same org; the person who
 * connected owns access to their connection.
 * The org app's client id, token URL, and client secret are read host-side
 * from the app row, never from the request, so a member cannot point the
 * org's secret at another token URL, and never sees it.
 */
import { isAuthorized } from '#worker/authorization/authorize.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { McpUserContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { safeParseHost } from '@kody-internal/shared/url-hosts.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { buildConnectOauthHref } from '#universal/oauth-connect.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import {
	getOrgById,
	loadLiveOrgBindingForOrg,
	loadOrgBindingForOrg,
} from '#worker/orgs/repo.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	orgAuditWriterFromRequest,
	recordOrgAuditEvent,
} from '#worker/orgs/org-audit.ts'
import {
	listPinnedConnectionsForOrg,
	wipePinnedConnections,
} from './pinned-connections.ts'
import { bumpUsableCredentialsGeneration } from '#worker/credentials/credential-read-generation.ts'
import { normalizeAllowedHosts } from '#worker/secrets/allowed-hosts.ts'
import {
	emitConnectOauthAuthSucceeded,
	persistConnectedGrant,
} from './connect-oauth-persist.ts'
import {
	IntegrationConnectConflictError,
	resolveUserOauthAppClientSecret,
} from './credentials.ts'
import {
	getJoinedIntegrationByName,
	getOauthAppBySlug,
	upsertIntegrationConnection,
	listOauthAppsWithConnectionCounts,
	getPinnedConnectionName,
	isIntegrationNameTaken,
	readIntegrationConnectTarget,
} from './repo.ts'
import type { UserOauthApp } from './types.ts'
import { grantPinnedConnectionCreatorManage } from './pinned-connection-grants.ts'

/**
 * `/connect/oauth?org=&app=&mode=personal` for the caller's own connection
 * `name` when it is pinned to an org app, so a plain reconnect link (which
 * names only the connection) goes back through that org's app.
 */
export async function pinnedReconnectHref(input: {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
	name: string
}): Promise<string | null> {
	const personalOrgId = personalOrgIdForPerson(input.mcpUser)
	const orgId = input.request.org.id
	const row = await input.env.APP_DB.prepare(
		`SELECT app_owner_id, app_slug FROM user_integrations
		WHERE user_id = ? AND name = ? AND app_slug IS NOT NULL AND deleted_at IS NULL
			AND ((member_connection = 1 AND app_owner_id = user_id AND connected_by_user_id = ?)
				OR (user_id = ? AND app_owner_id <> user_id))`,
	)
		.bind(orgId, input.name, input.mcpUser.userId, personalOrgId)
		.first<{ app_owner_id: string; app_slug: string }>()
	if (!row) return null
	const org = await getOrgById(input.env.APP_DB, row.app_owner_id)
	if (!org) return null
	return buildConnectOauthHref({
		name: row.app_slug,
		appSlug: row.app_slug,
		orgSlug: org.slug,
		mode: 'personal',
	})
}

export type PinnedConnectTarget = {
	orgId: OwnerId
	orgSlug: string
	personId: PersonId
	personalOrgId: OwnerId
	app: UserOauthApp
	connectionName: string
}

type Failure = { ok: false; error: string; status: number }

export async function pinnedConnectionName(appSlug: string, personId: string) {
	const appPart =
		appSlug.length <= 60
			? appSlug
			: `${appSlug.slice(0, 39)}-${(await sha256Hex(appSlug)).slice(0, 22)}`
	return canonicalIntegrationName(`${appPart}-${personId}`)
}

/**
 * Checks the caller may connect their own account through the scoped org's
 * app: a team org (not their personal org), a live binding, and
 * `integration:use` there. Returns the org app without its secret.
 */
/**
 * The caller's live Member or Owner binding to the team org the request is
 * scoped to: who may connect their own account through its OAuth apps.
 */
export async function resolvePinnedConnectOrg(input: {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
}): Promise<
	| {
			ok: true
			orgId: OwnerId
			personId: PersonId
			personalOrgId: OwnerId
	  }
	| Failure
> {
	const orgId = input.request.org.id
	const personId = input.mcpUser.userId
	const personalOrgId = personalOrgIdForPerson(input.mcpUser)
	if (
		orgId === personalOrgId ||
		(await isPersonalOrg(input.env.APP_DB, orgId))
	) {
		return {
			ok: false,
			error:
				'Connecting your own account through an org app works in a team org. In your personal org, connect with your own app instead.',
			status: 400,
		}
	}
	const binding = await loadOrgBindingForOrg(input.env.APP_DB, personId, orgId)
	if (!binding) {
		return {
			ok: false,
			error:
				'You can only connect through the OAuth apps of an org you belong to.',
			status: 403,
		}
	}
	// Members, Admins, and Owners may connect their own account. Billing and outside
	// collaborators may not (ADR 0068 amendment 2026-10-29). `profile:manage`
	// is the permission for acting as yourself in an org, which those roles hold.
	const request =
		input.request ??
		deriveRequestContext({
			user: input.mcpUser,
			source: { kind: 'session' },
			orgBinding: binding,
		})
	if (!(await isAuthorized({ env: input.env, request }, 'profile:manage'))) {
		return {
			ok: false,
			error:
				'Connecting your own account through an org app needs the Member, Admin, or Owner role in that org.',
			status: 403,
		}
	}
	return { ok: true, orgId, personId, personalOrgId }
}

export async function resolvePinnedConnectTarget(input: {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
	appSlug: string
}): Promise<({ ok: true } & PinnedConnectTarget) | Failure> {
	const gate = await resolvePinnedConnectOrg(input)
	if (!gate.ok) return gate
	const { orgId, personId, personalOrgId } = gate
	const [app, org] = await Promise.all([
		getOauthAppBySlug({
			db: input.env.APP_DB,
			userId: orgId,
			slug: input.appSlug,
		}),
		getOrgById(input.env.APP_DB, orgId),
	])
	if (!app || !org) {
		return {
			ok: false,
			error: 'That org OAuth app was not found.',
			status: 404,
		}
	}
	if (app.flow === 'device') {
		return {
			ok: false,
			error:
				'Connecting your own account needs an app that uses the browser sign-in flow.',
			status: 400,
		}
	}
	return {
		ok: true,
		orgId,
		orgSlug: org.slug,
		personId,
		personalOrgId,
		app,
		connectionName: await pinnedConnectionName(app.slug, personId),
	}
}

/** The org app's client secret, host-side only. Null for public clients. */
export async function resolvePinnedConnectClientSecret(input: {
	env: Env
	target: PinnedConnectTarget
}): Promise<string | null> {
	if (input.target.app.flow !== 'confidential') return null
	return resolveUserOauthAppClientSecret({
		env: input.env,
		userId: input.target.orgId,
		app: input.target.app,
	})
}

function readTokenField(payload: Record<string, unknown>, field: string) {
	const value = payload[field]
	return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * Saves the member's connection in the app's org.
 */
export async function savePinnedConnection(input: {
	env: Env
	request: RequestContext
	target: PinnedConnectTarget
	scopes: Array<string>
	allowedHosts: Array<string>
	tokenRecord: Record<string, unknown>
	fetchImpl?: typeof fetch
}): Promise<
	| {
			ok: true
			integrationName: string
			credentialId: string
			refreshTokenSaved: boolean
			allowedHosts: Array<string>
	  }
	| Failure
> {
	const { target } = input
	if (
		target.orgId !== input.request.org.id ||
		target.app.userId !== target.orgId ||
		target.personId !== input.request.actor?.userId
	) {
		return {
			ok: false,
			error: 'The connection must belong to the OAuth app’s organization.',
			status: 403,
		}
	}
	const accessToken = readTokenField(input.tokenRecord, 'access_token')
	const refreshToken = readTokenField(input.tokenRecord, 'refresh_token')
	if (!accessToken) {
		return {
			ok: false,
			error: 'Token payload did not include an access_token.',
			status: 400,
		}
	}
	const db = input.env.APP_DB
	if (!(await loadOrgBindingForOrg(db, target.personId, target.orgId))) {
		throw new Error('The member no longer belongs to this organization.')
	}
	// A renamed pinned connection keeps its name on reconnect.
	const own = await getPinnedConnectionName({
		db,
		personalOrgId: target.personalOrgId,
		personId: target.personId,
		appOwnerId: target.orgId,
		appSlug: target.app.slug,
	})
	if (own && own.user_id !== target.orgId) {
		return {
			ok: false,
			error:
				'This connection must be moved into the organization before reconnecting.',
			status: 409,
		}
	}
	const name = own?.name ?? target.connectionName
	const connectTarget = own
		? await readIntegrationConnectTarget({ db, userId: target.orgId, name })
		: null
	const existing = own
		? await getJoinedIntegrationByName({ db, userId: target.orgId, name })
		: null
	if (
		own &&
		(!connectTarget ||
			existing?.connection.credentialId !== connectTarget.credentialId ||
			connectTarget.appSlug !== target.app.slug ||
			connectTarget.appOwnerId !== target.orgId)
	) {
		throw new IntegrationConnectConflictError()
	}
	if (
		!own &&
		(await isIntegrationNameTaken({ db, userId: target.orgId, name }))
	) {
		return {
			ok: false,
			error: 'That OAuth connection name is already in use.',
			status: 409,
		}
	}
	const allowedHosts = normalizeAllowedHosts([
		...(existing?.connection.requiredHosts ?? input.allowedHosts),
		...[target.app.tokenUrl, target.app.apiBaseUrl]
			.map((url) => (url ? safeParseHost(url) : null))
			.filter((host): host is string => Boolean(host)),
	])
	const now = new Date().toISOString()
	const audit = orgAuditWriterFromRequest(input.env, input.request)
	let committedId: string | undefined
	await persistConnectedGrant({
		env: input.env,
		userId: target.orgId,
		name,
		app: target.app,
		connectTarget,
		accessToken,
		refreshToken,
		tokenRecord: input.tokenRecord,
		requestedScopes: input.scopes,
		audit,
		fetchImpl: input.fetchImpl,
		writeConnection: (signIn) =>
			upsertIntegrationConnection({
				signIn: {
					...signIn,
					onCommitted: (id) => {
						committedId = id
					},
				},
				signInApp: { previous: target.app },
				db,
				memberCreatorId: target.personId,
				row: {
					user_id: target.orgId,
					name,
					app_slug: target.app.slug,
					platform_app_slug: null,
					account_label: existing?.connection.accountLabel ?? null,
					description: existing?.connection.description ?? '',
					scopes_json: JSON.stringify(input.scopes),
					required_hosts_json: JSON.stringify(allowedHosts),
					connected_at: existing?.connection.connectedAt ?? null,
					token_refreshed_at: existing?.connection.tokenRefreshedAt ?? null,
					created_at: existing?.connection.createdAt ?? now,
					updated_at: now,
				},
			}),
	})
	// This read is required for the creator grant. Preserve a read failure
	// for the caller instead of treating it as missing optional metadata.
	const saved = await getJoinedIntegrationByName({
		db,
		userId: target.orgId,
		name,
	})
	if (!saved) throw new Error('The saved OAuth connection is unavailable.')
	const credentialId = saved.connection.credentialId
	if (credentialId !== committedId) throw new IntegrationConnectConflictError()
	if (!existing) {
		await recordOrgAuditEvent(audit, {
			orgId: target.orgId,
			action: 'credential.created',
			resourceType: 'credential',
			resourceId: credentialId,
			details: {
				credentialKind: 'integration',
				name,
				pinnedOrgId: target.orgId,
				appSlug: target.app.slug,
			},
		})
	}
	let checkingCreatorGrant = false
	try {
		const liveBinding = await loadLiveOrgBindingForOrg(
			db,
			target.personId,
			target.orgId,
		)
		if (!liveBinding?.role) {
			throw new Error('The member no longer belongs to this organization.')
		}
		checkingCreatorGrant = true
		const outcome = await grantPinnedConnectionCreatorManage({
			db,
			orgId: target.orgId,
			personId: target.personId,
			credentialId,
			audit,
		})
		checkingCreatorGrant = false
		if (outcome === 'ineligible') {
			throw new Error('The member or connection is no longer eligible.')
		}
	} catch (error) {
		if (existing && checkingCreatorGrant) throw error
		// The binding ended mid-connect: nothing pinned outlives it.
		const orphaned = await listPinnedConnectionsForOrg({
			db,
			pinnedOrgId: target.orgId,
			ownerPersonId: target.personId,
			appSlug: target.app.slug,
		})
		await wipePinnedConnections({
			env: input.env,
			connections: orphaned.filter((row) => row.credentialId === credentialId),
			reason: 'member_left',
			audit,
		})
		throw error
	}
	bumpUsableCredentialsGeneration(db)
	await emitConnectOauthAuthSucceeded({
		credentialId,
		env: input.env,
		userId: target.orgId,
		integration: {
			name,
			lane: 'user',
			account_label: saved.connection.accountLabel,
			description: saved.connection.description.trim() || null,
			provider: saved.app.provider,
			platform_app_slug: null,
			scopes: input.scopes,
			connected_at: saved.connection.connectedAt,
			token_refreshed_at: saved.connection.tokenRefreshedAt,
		},
	})
	return {
		ok: true,
		integrationName: name,
		credentialId,
		refreshTokenSaved: Boolean(refreshToken),
		allowedHosts,
	}
}

/**
 * The team org's OAuth apps the caller may connect their own account
 * through, or null when the request is not a Member/Owner team-org visit.
 */
export async function listPinnedConnectableApps(input: {
	env: Env
	request: RequestContext
	mcpUser: McpUserContext
}) {
	const gate = await resolvePinnedConnectOrg(input)
	if (!gate.ok) return null
	const [apps, org] = await Promise.all([
		listOauthAppsWithConnectionCounts({
			db: input.env.APP_DB,
			userId: gate.orgId,
		}),
		getOrgById(input.env.APP_DB, gate.orgId),
	])
	if (!org) return null
	return {
		orgId: gate.orgId,
		personId: gate.personId,
		personalOrgId: gate.personalOrgId,
		orgSlug: org.slug,
		apps: apps.filter(
			(app) => app.flow !== 'device' && Boolean(app.authorizeUrl?.trim()),
		),
	}
}

export async function loadOwnPinnedConnection(input: {
	env: Pick<Env, 'APP_DB'>
	org: Pick<PinnedConnectTarget, 'orgId' | 'personalOrgId' | 'personId'>
	appSlug: string
}) {
	const { env, org, appSlug } = input
	const own = await getPinnedConnectionName({
		db: env.APP_DB,
		personalOrgId: org.personalOrgId,
		personId: org.personId,
		appOwnerId: org.orgId,
		appSlug,
	})
	if (!own) return null
	const joined = await getJoinedIntegrationByName({
		db: env.APP_DB,
		userId: own.user_id,
		name: own.name,
	})
	return joined?.lane === 'user' &&
		joined.app.userId === org.orgId &&
		joined.app.slug === appSlug
		? joined
		: null
}
