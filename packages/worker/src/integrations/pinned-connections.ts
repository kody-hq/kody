/**
 * Member OAuth connections made through an org's OAuth app. New connections
 * live alongside the app; legacy connections live in the member's personal org.
 * Remove when: adminPinnedConnectionMigrate reports no legacy connections.
 *
 * Wiping one deletes the row (and its grants) first, then revokes it upstream
 * best effort, so a provider outage never leaves it usable.
 */
import {
	ownerIdFromStored,
	personIdFromStored,
	type OwnerId,
	type PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import {
	recordOrgAuditEvent,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { bumpUsableCredentialsGeneration } from '#worker/credentials/credential-read-generation.ts'
import { credentialGrantCleanupStatements } from '#worker/credentials/credential-grant-cleanup.ts'
import {
	resolveIntegrationAccessToken,
	resolveIntegrationRefreshToken,
	resolveUserOauthAppClientSecret,
} from './credentials.ts'
import {
	getOauthAppBySlug,
	integrationConnectionDeleteStatements,
} from './repo.ts'
import {
	revokeOauthTokensUpstream,
	type UpstreamRevokeResult,
} from './upstream-revoke.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseJsonStringArray } from '@kody-internal/shared/json-parsing.ts'

export type PinnedConnection = {
	credentialId: string
	hosts: Array<string>
	name: string
	/** The org where the connection and tokens live. */
	ownerOrgId: OwnerId
	ownerPersonId: PersonId | null
	ownerUsername: string | null
	ownerDisplayName: string | null
	/** The org that owns the app, and the only org it works in. */
	pinnedOrgId: OwnerId
	appSlug: string
	appLabel: string | null
	provider: string | null
	accountLabel: string | null
	connectedAt: string | null
	createdAt: string
}

export type PinnedConnectionWipeReason =
	| 'admin_revoked'
	| 'owner_disconnected'
	| 'member_left'
	| 'app_deleted'
	| 'org_deleted'

export const pinnedConnectionAuditActions = {
	revoked: 'credential.pinned_connection_revoked',
	wiped: 'credential.pinned_connection_wiped',
} as const

type PinnedRow = {
	id: string
	required_hosts_json: string | null
	name: string
	user_id: string
	app_owner_id: string
	app_slug: string
	provider: string | null
	account_label: string | null
	connected_at: string | null
	created_at: string
	person_id: string | null
	username: string | null
	display_name: string | null
	app_label: string | null
}

/**
 * Pinned personal connections on `pinnedOrgId`'s apps, newest owner first by
 * name. Metadata only: no tokens or secrets are read.
 */
export async function listPinnedConnectionsForOrg(input: {
	db: D1Database
	pinnedOrgId: OwnerId
	appSlug?: string
	ownerPersonId?: PersonId
	credentialId?: string
}): Promise<Array<PinnedConnection>> {
	const filters: Array<string> = []
	const binds: Array<string> = [input.pinnedOrgId]
	if (input.appSlug) {
		filters.push('i.app_slug = ?')
		binds.push(input.appSlug)
	}
	if (input.ownerPersonId) {
		filters.push(`((i.member_connection = 1 AND i.connected_by_user_id = ?)
			OR (i.app_owner_id <> i.user_id AND EXISTS (
				SELECT 1 FROM users owner WHERE owner.stable_user_id = ?
					AND COALESCE(NULLIF(TRIM(owner.personal_org_id), ''), owner.stable_user_id) = i.user_id
			)))`)
		binds.push(input.ownerPersonId, input.ownerPersonId)
	}
	if (input.credentialId) {
		filters.push('i.id = ?')
		binds.push(input.credentialId)
	}
	const result = await input.db
		.prepare(
			`SELECT i.id, i.name, i.user_id, i.app_owner_id, i.app_slug, i.provider, i.required_hosts_json,
				i.account_label, i.connected_at, i.created_at,
				CASE WHEN i.member_connection = 1 THEN i.connected_by_user_id ELSE u.stable_user_id END AS person_id,
				u.username, u.display_name,
				a.label AS app_label
			FROM user_integrations i
			LEFT JOIN users u ON u.deleted_at IS NULL AND (
				(i.member_connection = 1 AND u.stable_user_id = i.connected_by_user_id)
				OR (i.app_owner_id <> i.user_id
					AND COALESCE(NULLIF(TRIM(u.personal_org_id), ''), u.stable_user_id) = i.user_id)
			)
			LEFT JOIN user_oauth_apps a
				ON a.user_id = i.app_owner_id AND a.slug = i.app_slug
			WHERE i.app_owner_id = ? AND (i.app_owner_id <> i.user_id OR i.member_connection = 1)
				AND i.app_slug IS NOT NULL AND i.deleted_at IS NULL
				AND i.id IS NOT NULL${filters.map((filter) => ` AND ${filter}`).join('')}
			ORDER BY COALESCE(u.username, i.user_id), i.app_slug, i.name`,
		)
		.bind(...binds)
		.all<PinnedRow>()
	return (result.results ?? []).map((row) => ({
		hosts: parseJsonStringArray(row.required_hosts_json),
		credentialId: row.id,
		name: row.name,
		ownerOrgId: ownerIdFromStored(row.user_id),
		ownerPersonId: row.person_id ? personIdFromStored(row.person_id) : null,
		ownerUsername: row.username,
		ownerDisplayName: row.display_name,
		pinnedOrgId: ownerIdFromStored(row.app_owner_id),
		appSlug: row.app_slug,
		appLabel: row.app_label,
		provider: row.provider,
		accountLabel: row.account_label,
		connectedAt: row.connected_at,
		createdAt: row.created_at,
	}))
}

export type PinnedConnectionWipeResult = {
	credentialId: string
	wiped: boolean
	upstream: UpstreamRevokeResult
}

/**
 * Without `SECRET_STORE_KEY` the local wipe still runs; upstream is skipped
 * and recorded as `failed`.
 */
type WipeEnv = Pick<Env, 'APP_DB'> & { SECRET_STORE_KEY?: string | undefined }
type KeyedWipeEnv = Pick<Env, 'APP_DB' | 'SECRET_STORE_KEY'>

function keyedEnv(env: WipeEnv): KeyedWipeEnv | null {
	return env.SECRET_STORE_KEY
		? { APP_DB: env.APP_DB, SECRET_STORE_KEY: env.SECRET_STORE_KEY }
		: null
}

async function readTokensForRevoke(
	keyed: KeyedWipeEnv | null,
	connection: PinnedConnection,
) {
	if (!keyed) return { accessToken: null, refreshToken: null }
	const env = keyed
	try {
		const [access, refreshToken] = await Promise.all([
			resolveIntegrationAccessToken({
				env,
				userId: connection.ownerOrgId,
				name: connection.name,
			}),
			resolveIntegrationRefreshToken({
				env,
				userId: connection.ownerOrgId,
				name: connection.name,
			}),
		])
		return {
			accessToken: access?.accessToken ?? null,
			refreshToken,
		}
	} catch (error) {
		reportHandledError('read-tokens-for-revoke', error)
		return { accessToken: null, refreshToken: null }
	}
}

async function readAppForRevoke(
	keyed: KeyedWipeEnv | null,
	connection: PinnedConnection,
) {
	if (!keyed) return null
	const env = keyed
	try {
		const app = await getOauthAppBySlug({
			db: env.APP_DB,
			userId: connection.pinnedOrgId,
			slug: connection.appSlug,
		})
		if (!app) return null
		const clientSecret = await resolveUserOauthAppClientSecret({
			env,
			userId: connection.pinnedOrgId,
			app,
		})
		return { app, clientSecret }
	} catch (error) {
		reportHandledError('read-app-for-revoke', error)
		return null
	}
}

type PreparedPinnedWipe = {
	connection: PinnedConnection
	tokens: Awaited<ReturnType<typeof readTokensForRevoke>>
	app: Awaited<ReturnType<typeof readAppForRevoke>>
	keyMissing: boolean
}

/** Reads what the upstream revoke needs before the row (or app) is gone. */
async function preparePinnedWipe(
	env: WipeEnv,
	connection: PinnedConnection,
): Promise<PreparedPinnedWipe> {
	const [tokens, app] = await Promise.all([
		readTokensForRevoke(keyedEnv(env), connection),
		readAppForRevoke(keyedEnv(env), connection),
	])
	return { connection, tokens, app, keyMissing: !env.SECRET_STORE_KEY }
}

/** After the local delete: best-effort upstream revoke, then audit. */
async function finishPinnedWipe(input: {
	prepared: PreparedPinnedWipe
	wiped: boolean
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}): Promise<PinnedConnectionWipeResult> {
	const { connection, tokens, app } = input.prepared
	const { wiped } = input
	const upstream: UpstreamRevokeResult = input.prepared.keyMissing
		? // Tokens could not be read, so the provider grant may still be live.
			{ outcome: 'failed', status: null }
		: app
			? await revokeOauthTokensUpstream({
					app: {
						provider: app.app.provider ?? connection.provider,
						tokenUrl: app.app.tokenUrl,
						clientId: app.app.clientId,
					},
					clientSecret: app.clientSecret,
					accessToken: tokens.accessToken,
					refreshToken: tokens.refreshToken,
					fetchImpl: input.fetchImpl,
				})
			: { outcome: 'unsupported', status: null }
	if (!wiped) return { credentialId: connection.credentialId, wiped, upstream }
	const details = {
		credentialKind: 'integration',
		reason: input.reason,
		pinnedOrgId: connection.pinnedOrgId,
		appSlug: connection.appSlug,
		upstreamRevocation: upstream.outcome,
		upstreamStatus: upstream.status,
	}
	if (input.audit) {
		await recordOrgAuditEvent(input.audit, {
			orgId: connection.ownerOrgId,
			action: pinnedConnectionAuditActions.wiped,
			resourceType: 'credential',
			resourceId: connection.credentialId,
			details,
		})
		if (input.reason === 'admin_revoked') {
			await recordOrgAuditEvent(input.audit, {
				orgId: connection.pinnedOrgId,
				action: pinnedConnectionAuditActions.revoked,
				resourceType: 'credential',
				resourceId: connection.credentialId,
				targetUserId: connection.ownerPersonId,
				details,
			})
		}
	}
	if (upstream.outcome === 'failed') {
		console.warn('pinned-connection-upstream-revoke-failed', {
			credentialId: connection.credentialId,
			pinnedOrgId: connection.pinnedOrgId,
			appSlug: connection.appSlug,
			status: upstream.status,
		})
	}
	return { credentialId: connection.credentialId, wiped, upstream }
}

/**
 * Wipes one pinned connection: reads its tokens and the org app's client
 * credentials host-side, deletes the row and its grants, then revokes it
 * upstream. Audits the wipe in the owner's personal org and, for an admin
 * revoke, the revoke in the pinned org. Tokens never leave this function.
 */
export async function wipePinnedConnection(input: {
	env: WipeEnv
	connection: PinnedConnection
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}): Promise<PinnedConnectionWipeResult> {
	const prepared = await preparePinnedWipe(input.env, input.connection)
	const db = input.env.APP_DB
	const results = await db.batch(
		pinnedConnectionDeleteStatements(db, input.connection),
	)
	const wiped = (results.at(-1)?.meta.changes ?? 0) > 0
	if (wiped) bumpUsableCredentialsGeneration(input.env.APP_DB)
	return finishPinnedWipe({ ...input, prepared, wiped })
}

function pinnedConnectionDeleteStatements(
	db: D1Database,
	connection: PinnedConnection,
) {
	return [
		...(connection.ownerOrgId === connection.pinnedOrgId
			? []
			: credentialGrantCleanupStatements(db, {
					ownerId: connection.pinnedOrgId,
					credentialIdSql: `SELECT id FROM user_integrations
				WHERE id = ? AND user_id = ? AND app_owner_id = ? AND deleted_at IS NULL`,
					credentialIdBindings: [
						connection.credentialId,
						connection.ownerOrgId,
						connection.pinnedOrgId,
					],
				})),
		...integrationConnectionDeleteStatements({
			db,
			userId: connection.ownerOrgId,
			name: connection.name,
			pinned: {
				id: connection.credentialId,
				appOwnerId: connection.pinnedOrgId,
			},
		}),
	]
}

/**
 * Plans wipes that commit inside a caller's batch (org transfer): the delete
 * statements join the batch, and `afterCommit` revokes upstream and audits.
 * If the batch fails nothing was deleted or revoked.
 */
export async function planPinnedConnectionWipes(input: {
	env: WipeEnv
	connections: ReadonlyArray<PinnedConnection>
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}): Promise<{
	statements: Array<D1PreparedStatement>
	afterCommit(): Promise<Array<PinnedConnectionWipeResult>>
}> {
	const prepared: Array<PreparedPinnedWipe> = []
	for (const connection of input.connections) {
		prepared.push(await preparePinnedWipe(input.env, connection))
	}
	return {
		statements: prepared.flatMap(({ connection }) =>
			pinnedConnectionDeleteStatements(input.env.APP_DB, connection),
		),
		async afterCommit() {
			if (prepared.length > 0) bumpUsableCredentialsGeneration(input.env.APP_DB)
			const results: Array<PinnedConnectionWipeResult> = []
			for (const item of prepared) {
				results.push(
					await finishPinnedWipe({
						...input,
						prepared: item,
						wiped: true,
					}).catch((error): PinnedConnectionWipeResult => {
						reportHandledError('finish-pinned-wipe-upstream-revoke', error)
						return {
							credentialId: item.connection.credentialId,
							wiped: true,
							upstream: { outcome: 'failed', status: null },
						}
					}),
				)
			}
			return results
		},
	}
}

/**
 * Wipes every match, one at a time. A failure on one connection does not stop
 * the rest; local failures are rethrown together once every match was tried.
 */
export async function wipePinnedConnections(input: {
	env: WipeEnv
	connections: ReadonlyArray<PinnedConnection>
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}): Promise<Array<PinnedConnectionWipeResult>> {
	const results: Array<PinnedConnectionWipeResult> = []
	const failures: Array<unknown> = []
	for (const connection of input.connections) {
		try {
			results.push(await wipePinnedConnection({ ...input, connection }))
		} catch (error) {
			failures.push(error)
			console.error('pinned-connection-wipe-failed', {
				credentialId: connection.credentialId,
				pinnedOrgId: connection.pinnedOrgId,
			})
		}
	}
	if (failures.length > 0) {
		throw new AggregateError(
			failures,
			'Some pinned connections were not wiped.',
		)
	}
	return results
}

/** Org access ended: wipe the person's connections pinned to `orgId`. */
/** Every member's connection pinned to an org that is being deleted. */
export async function wipePinnedConnectionsForOrg(input: {
	env: WipeEnv
	orgId: OwnerId
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}) {
	const connections = await listPinnedConnectionsForOrg({
		db: input.env.APP_DB,
		pinnedOrgId: input.orgId,
	})
	return wipePinnedConnections({
		env: input.env,
		connections,
		reason: 'org_deleted',
		audit: input.audit,
		fetchImpl: input.fetchImpl,
	})
}

export async function wipePinnedConnectionsForMember(input: {
	env: WipeEnv
	orgId: OwnerId
	personId: string
	audit: OrgAuditWriter | null
	reason?: PinnedConnectionWipeReason
	fetchImpl?: typeof fetch
}) {
	const connections = await listPinnedConnectionsForOrg({
		db: input.env.APP_DB,
		pinnedOrgId: input.orgId,
		ownerPersonId: personIdFromStored(input.personId),
	})
	return wipePinnedConnections({
		env: input.env,
		connections,
		reason: input.reason ?? 'member_left',
		audit: input.audit,
		fetchImpl: input.fetchImpl,
	})
}
