/**
 * Personal OAuth connections made through another org's OAuth app (ADR 0068
 * amendment 2026-10-29). The connection lives in its owner's personal org
 * (`user_integrations.user_id`) and points at the org's app through
 * `app_owner_id`, which pins it to that org. The person owns it; the org's
 * admins can list and revoke it but never use it or read its tokens.
 *
 * Wiping one deletes the row (and its grants) first, then revokes it upstream
 * best effort, so a provider outage never leaves it usable.
 */
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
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
import { loadPersonalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import {
	resolveIntegrationAccessToken,
	resolveIntegrationRefreshToken,
	resolveUserOauthAppClientSecret,
} from './credentials.ts'
import {
	deleteIntegrationConnection,
	getOauthAppBySlug,
	integrationConnectionDeleteStatements,
} from './repo.ts'
import {
	revokeOauthTokensUpstream,
	type UpstreamRevokeResult,
} from './upstream-revoke.ts'

export type PinnedConnection = {
	credentialId: string
	name: string
	/** The owner's personal org, where the connection and tokens live. */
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
 * name. Metadata only: no token, scope, or host is read.
 */
export const listPinnedConnectionsForOrg = Effect.fn(
	'integrations.pinned-connections.listPinnedConnectionsForOrg',
)(function* (input: {
	db: D1Database
	pinnedOrgId: OwnerId
	appSlug?: string
	/** The owner's personal org. */
	ownerOrgId?: OwnerId
	credentialId?: string
}) {
	const filters: Array<string> = []
	const binds: Array<string> = [input.pinnedOrgId]
	if (input.appSlug) {
		filters.push('i.app_slug = ?')
		binds.push(input.appSlug)
	}
	if (input.ownerOrgId) {
		filters.push('i.user_id = ?')
		binds.push(input.ownerOrgId)
	}
	if (input.credentialId) {
		filters.push('i.id = ?')
		binds.push(input.credentialId)
	}
	const result = yield* d1('integrations.pinned-connections.list', () =>
		input.db
			.prepare(
				`SELECT i.id, i.name, i.user_id, i.app_owner_id, i.app_slug, i.provider,
				i.account_label, i.connected_at, i.created_at,
				u.stable_user_id AS person_id, u.username, u.display_name,
				a.label AS app_label
			FROM user_integrations i
			LEFT JOIN users u ON u.deleted_at IS NULL AND (
				(u.personal_org_id IS NOT NULL AND TRIM(u.personal_org_id) != ''
					AND u.personal_org_id = i.user_id)
				OR ((u.personal_org_id IS NULL OR TRIM(u.personal_org_id) = '')
					AND u.stable_user_id = i.user_id)
			)
			LEFT JOIN user_oauth_apps a
				ON a.user_id = i.app_owner_id AND a.slug = i.app_slug
			WHERE i.app_owner_id = ? AND i.app_owner_id <> i.user_id
				AND i.app_slug IS NOT NULL AND i.deleted_at IS NULL
				AND i.id IS NOT NULL${filters.map((filter) => ` AND ${filter}`).join('')}
			ORDER BY COALESCE(u.username, i.user_id), i.app_slug, i.name`,
			)
			.bind(...binds)
			.all<PinnedRow>(),
	)
	return (result.results ?? []).map((row): PinnedConnection => ({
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
})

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

const readTokensForRevoke = Effect.fn(
	'integrations.pinned-connections.readTokensForRevoke',
)(function* (keyed: KeyedWipeEnv | null, connection: PinnedConnection) {
	if (!keyed) return { accessToken: null, refreshToken: null }
	const env = keyed
	return yield* Effect.all(
		[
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
		],
		{ concurrency: 'unbounded' },
	).pipe(
		Effect.map(([access, refreshToken]) => ({
			accessToken: access?.accessToken ?? null,
			refreshToken,
		})),
		Effect.catch(() =>
			Effect.succeed({ accessToken: null, refreshToken: null }),
		),
	)
})

const readAppForRevoke = Effect.fn(
	'integrations.pinned-connections.readAppForRevoke',
)(function* (keyed: KeyedWipeEnv | null, connection: PinnedConnection) {
	if (!keyed) return null
	const env = keyed
	return yield* Effect.gen(function* () {
		const app = yield* getOauthAppBySlug({
			db: env.APP_DB,
			userId: connection.pinnedOrgId,
			slug: connection.appSlug,
		})
		if (!app) return null
		const clientSecret = yield* resolveUserOauthAppClientSecret({
			env,
			userId: connection.pinnedOrgId,
			slug: connection.appSlug,
		})
		return { app, clientSecret }
	}).pipe(Effect.catch(() => Effect.succeed(null)))
})

type PreparedPinnedWipe = {
	connection: PinnedConnection
	tokens: Effect.Success<ReturnType<typeof readTokensForRevoke>>
	app: Effect.Success<ReturnType<typeof readAppForRevoke>>
	keyMissing: boolean
}

/** Reads what the upstream revoke needs before the row (or app) is gone. */
const preparePinnedWipe = Effect.fn(
	'integrations.pinned-connections.preparePinnedWipe',
)(function* (
	env: WipeEnv,
	connection: PinnedConnection,
): Effect.fn.Return<PreparedPinnedWipe> {
	const [tokens, app] = yield* Effect.all(
		[
			readTokensForRevoke(keyedEnv(env), connection),
			readAppForRevoke(keyedEnv(env), connection),
		],
		{ concurrency: 'unbounded' },
	)
	return { connection, tokens, app, keyMissing: !env.SECRET_STORE_KEY }
})

/** After the local delete: best-effort upstream revoke, then audit. */
const finishPinnedWipe = Effect.fn(
	'integrations.pinned-connections.finishPinnedWipe',
)(function* (input: {
	prepared: PreparedPinnedWipe
	wiped: boolean
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}): Effect.fn.Return<PinnedConnectionWipeResult, unknown> {
	const { connection, tokens, app } = input.prepared
	const { wiped } = input
	const upstream: UpstreamRevokeResult = input.prepared.keyMissing
		? // Tokens could not be read, so the provider grant may still be live.
			{ outcome: 'failed', status: null }
		: app
			? yield* revokeOauthTokensUpstream({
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
		const audit = input.audit
		yield* legacy('orgs.recordOrgAuditEvent', () =>
			recordOrgAuditEvent(audit, {
				orgId: connection.ownerOrgId,
				action: pinnedConnectionAuditActions.wiped,
				resourceType: 'credential',
				resourceId: connection.credentialId,
				details,
			}),
		)
		if (input.reason === 'admin_revoked') {
			yield* legacy('orgs.recordOrgAuditEvent', () =>
				recordOrgAuditEvent(audit, {
					orgId: connection.pinnedOrgId,
					action: pinnedConnectionAuditActions.revoked,
					resourceType: 'credential',
					resourceId: connection.credentialId,
					targetUserId: connection.ownerPersonId,
					details,
				}),
			)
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
})

/**
 * Wipes one pinned connection: reads its tokens and the org app's client
 * credentials host-side, deletes the row and its grants, then revokes it
 * upstream. Audits the wipe in the owner's personal org and, for an admin
 * revoke, the revoke in the pinned org. Tokens never leave this function.
 */
export const wipePinnedConnection = Effect.fn(
	'integrations.pinned-connections.wipePinnedConnection',
)(function* (input: {
	env: WipeEnv
	connection: PinnedConnection
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}) {
	const prepared = yield* preparePinnedWipe(input.env, input.connection)
	const wiped = yield* deleteIntegrationConnection({
		db: input.env.APP_DB,
		userId: input.connection.ownerOrgId,
		name: input.connection.name,
	})
	if (wiped) bumpUsableCredentialsGeneration(input.env.APP_DB)
	return yield* finishPinnedWipe({ ...input, prepared, wiped })
})

/**
 * Plans wipes that commit inside a caller's batch (org transfer): the delete
 * statements join the batch, and `afterCommit` revokes upstream and audits.
 * If the batch fails nothing was deleted or revoked.
 */
export const planPinnedConnectionWipes = Effect.fn(
	'integrations.pinned-connections.planPinnedConnectionWipes',
)(function* (input: {
	env: WipeEnv
	connections: ReadonlyArray<PinnedConnection>
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}): Effect.fn.Return<{
	statements: Array<D1PreparedStatement>
	afterCommit(): Effect.Effect<Array<PinnedConnectionWipeResult>>
}> {
	const prepared: Array<PreparedPinnedWipe> = []
	for (const connection of input.connections) {
		prepared.push(yield* preparePinnedWipe(input.env, connection))
	}
	return {
		statements: prepared.flatMap(({ connection }) =>
			integrationConnectionDeleteStatements({
				db: input.env.APP_DB,
				userId: connection.ownerOrgId,
				name: connection.name,
			}),
		),
		afterCommit: Effect.fn(
			'integrations.pinned-connections.planPinnedConnectionWipes.afterCommit',
		)(function* () {
			if (prepared.length > 0) bumpUsableCredentialsGeneration(input.env.APP_DB)
			const results: Array<PinnedConnectionWipeResult> = []
			for (const item of prepared) {
				results.push(
					yield* finishPinnedWipe({
						...input,
						prepared: item,
						wiped: true,
					}).pipe(
						Effect.catch(() =>
							Effect.succeed({
								credentialId: item.connection.credentialId,
								wiped: true,
								upstream: { outcome: 'failed', status: null },
							} satisfies PinnedConnectionWipeResult),
						),
					),
				)
			}
			return results
		}),
	}
})

/**
 * Wipes every match, one at a time. A failure on one connection does not stop
 * the rest; local failures are rethrown together once every match was tried.
 */
export const wipePinnedConnections = Effect.fn(
	'integrations.pinned-connections.wipePinnedConnections',
)(function* (input: {
	env: WipeEnv
	connections: ReadonlyArray<PinnedConnection>
	reason: PinnedConnectionWipeReason
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}) {
	const results: Array<PinnedConnectionWipeResult> = []
	const failures: Array<unknown> = []
	for (const connection of input.connections) {
		const outcome = yield* wipePinnedConnection({ ...input, connection }).pipe(
			Effect.match({
				onFailure: (error) => {
					failures.push(error)
					console.error('pinned-connection-wipe-failed', {
						credentialId: connection.credentialId,
						pinnedOrgId: connection.pinnedOrgId,
					})
					return null
				},
				onSuccess: (result) => result,
			}),
		)
		if (outcome) results.push(outcome)
	}
	if (failures.length > 0) {
		return yield* Effect.fail(
			new AggregateError(failures, 'Some pinned connections were not wiped.'),
		)
	}
	return results
})

/** Org access ended: wipe the person's connections pinned to `orgId`. */
/** Every member's connection pinned to an org that is being deleted. */
export const wipePinnedConnectionsForOrg = Effect.fn(
	'integrations.pinned-connections.wipePinnedConnectionsForOrg',
)(function* (input: {
	env: WipeEnv
	orgId: OwnerId
	audit: OrgAuditWriter | null
	fetchImpl?: typeof fetch
}) {
	const connections = yield* listPinnedConnectionsForOrg({
		db: input.env.APP_DB,
		pinnedOrgId: input.orgId,
	})
	return yield* wipePinnedConnections({
		env: input.env,
		connections,
		reason: 'org_deleted',
		audit: input.audit,
		fetchImpl: input.fetchImpl,
	})
})

export const wipePinnedConnectionsForMember = Effect.fn(
	'integrations.pinned-connections.wipePinnedConnectionsForMember',
)(function* (input: {
	env: WipeEnv
	orgId: OwnerId
	personId: string
	audit: OrgAuditWriter | null
	reason?: PinnedConnectionWipeReason
	fetchImpl?: typeof fetch
}) {
	const ownerOrgId = yield* legacy('orgs.loadPersonalOrgIdForPerson', () =>
		loadPersonalOrgIdForPerson(
			input.env.APP_DB,
			personIdFromStored(input.personId),
		),
	)
	const connections = yield* listPinnedConnectionsForOrg({
		db: input.env.APP_DB,
		pinnedOrgId: input.orgId,
		ownerOrgId,
	})
	return yield* wipePinnedConnections({
		env: input.env,
		connections,
		reason: input.reason ?? 'member_left',
		audit: input.audit,
		fetchImpl: input.fetchImpl,
	})
})
