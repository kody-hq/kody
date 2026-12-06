import {
	canonicalOrgPermission,
	storedOrgPermission,
	type OrgPermission,
} from '@kody-internal/shared/org-permissions.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	credentialPermissionFamily,
	getOrgCredential,
} from '#worker/credentials/credential-ids.ts'
import { isUnmappableCredentialLockedPermission } from '#worker/credentials/package-unmappable-credentials.ts'
import { compileAccessForConfer } from './access-compile.ts'
import {
	AuthorizationError,
	checkOrgWide,
	checkPermission,
	loadEffectiveFromCompile,
	type EffectivePermissions,
	type OrgResource,
} from './authorize.ts'

export type ConferActor = { env: Env; request: RequestContext }

export type ConferResource =
	| OrgResource
	| { type: 'org'; orgId: RequestContext['org']['id']; id: string }

export type ConferPredicate = {
	sql: string
	binds: ReadonlyArray<string | number | null>
}

const proofBrand: unique symbol = Symbol('confer proof')
export type ConferProof = {
	readonly [proofBrand]: true
	readonly predicates: ReadonlyArray<ConferPredicate>
}

const dbNow = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"

export class ConferConflictError extends McpCallerError {
	constructor() {
		super('Access changed before the write. Refresh and try again.')
	}
}

function uniquePredicates(
	proofs: ReadonlyArray<ConferProof>,
	extra: ReadonlyArray<ConferPredicate>,
) {
	if (proofs.length === 0) throw new Error('A confer proof is required.')
	const predicates = [...proofs.flatMap((proof) => proof.predicates), ...extra]
	return [
		...new Map(
			predicates.map((predicate) => [JSON.stringify(predicate), predicate]),
		).values(),
	]
}

export function conferCommitPredicate(
	proofs: ReadonlyArray<ConferProof>,
	extra: ReadonlyArray<ConferPredicate> = [],
): ConferPredicate {
	const unique = uniquePredicates(proofs, extra)
	return {
		sql: unique.map(({ sql }) => `(${sql})`).join(' AND '),
		binds: unique.flatMap(({ binds }) => binds),
	}
}

/** Put these around the mutation and its audit/epoch statements in one D1 batch. */
export function conferBatchGuard(
	db: D1Database,
	proofs: ReadonlyArray<ConferProof>,
	extra: ReadonlyArray<ConferPredicate> = [],
) {
	if (typeof db.batch !== 'function') {
		throw new Error('A confer guard requires an atomic database batch.')
	}
	// Individual checks stay below D1's parameter limit even for a team with
	// many resources. The sentinel is transactional and absent after commit.
	return {
		before: uniquePredicates(proofs, extra).map(({ sql, binds }) =>
			db
				.prepare(`INSERT INTO access_write_guard (ok)
				VALUES (CASE WHEN ${sql} THEN 1 ELSE 0 END)`)
				.bind(...binds),
		),
		after: db.prepare('DELETE FROM access_write_guard'),
	}
}

export function rethrowConferConflict(error: unknown): never {
	if (
		error instanceof Error &&
		error.message.includes('confer_authority_changed')
	) {
		throw new ConferConflictError()
	}
	throw error
}

export function checkConferPermission(
	access: EffectivePermissions,
	resource: ConferResource,
	permission: OrgPermission,
) {
	if (resource.type !== 'org')
		return checkPermission(access, permission, resource)
	if (
		isUnmappableCredentialLockedPermission(permission) &&
		access.unmappableCredentialLocks?.size
	) {
		return {
			allowed: false as const,
			error: new AuthorizationError({
				code: 'unmappable_credentials',
				orgId: resource.orgId,
				permission,
				resource: null,
				message: `You do not hold ${permission} on every package in this organization.`,
			}),
		}
	}
	return checkOrgWide(access, permission)
}

export function canAdministerOrgCredentialGrants(
	access: EffectivePermissions,
	request: RequestContext,
) {
	return (
		(access.isOwner || access.isAdmin === true) &&
		access.credentialScopes === null &&
		!access.profileChain &&
		(request.credential.kind === 'session' ||
			request.credential.kind === 'mcp-oauth' ||
			request.credential.kind === 'cli')
	)
}

export function isOrgCredentialAccessPermission(
	family: 'secret' | 'integration',
	permission: OrgPermission,
) {
	return (
		permission === `${family}:view` ||
		permission === `${family}:use` ||
		(family === 'secret' && permission === 'secret:read')
	)
}

/**
 * Prove concrete rights on one target. Null expiry is permanent. For a revoke
 * or an action that confers no durable entitlement, pass `'current'`.
 */
export async function assertCanConfer(
	actor: ConferActor,
	resource: ConferResource,
	permissions: ReadonlyArray<OrgPermission>,
	expiry: string | null,
	options?: { orgCredentialGrant: 'manage' | 'permissions' },
): Promise<ConferProof> {
	const { env, request } = actor
	const userId = request.actor?.userId
	if (
		!userId ||
		request.org.id !== resource.orgId ||
		(resource.type === 'org' && resource.id !== resource.orgId)
	) {
		throw new McpCallerError(
			'Access can only be conferred by a person in the target organization.',
		)
	}
	const db = env.APP_DB
	const now = new Date().toISOString()
	const through =
		expiry === 'current'
			? now
			: expiry === null
				? null
				: new Date(expiry).toISOString()
	if (through !== null && through < now) {
		throw new McpCallerError('The requested expiry has already passed.')
	}
	const {
		role,
		current,
		through: lasting,
	} = await compileAccessForConfer({
		db,
		orgId: resource.orgId,
		userId,
		now,
		through,
	})
	const predicates: Array<ConferPredicate> = [
		{
			sql: 'EXISTS (SELECT 1 FROM orgs WHERE id = ? AND access_epoch = ? AND deleted_at IS NULL)',
			binds: [resource.orgId, current.epoch],
		},
		{
			sql: `(SELECT role FROM org_memberships
				WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL) IS ?`,
			binds: [resource.orgId, userId, role],
		},
	]
	const profileOrgId = request.credential.profileId
		? (request.credential.profileOrgId ?? resource.orgId)
		: null
	if (profileOrgId && profileOrgId !== resource.orgId) {
		const parent = await db
			.prepare(
				'SELECT access_epoch FROM orgs WHERE id = ? AND deleted_at IS NULL',
			)
			.bind(profileOrgId)
			.first<{ access_epoch: number }>()
		if (!parent) throw new ConferConflictError()
		predicates.push({
			sql: 'EXISTS (SELECT 1 FROM orgs WHERE id = ? AND access_epoch = ? AND deleted_at IS NULL)',
			binds: [profileOrgId, parent.access_epoch],
		})
	}
	const [access, atExpiry] = await Promise.all([
		loadEffectiveFromCompile(actor, current),
		loadEffectiveFromCompile(actor, lasting, through),
	])
	if (access.profileChain?.inactive) throw new ConferConflictError()
	if (atExpiry.profileChain?.inactive) {
		throw new McpCallerError('The entitlement cannot outlive this profile.')
	}
	const orgCredential =
		options &&
		resource.type === 'credential' &&
		canAdministerOrgCredentialGrants(access, request) &&
		permissions.some(
			(permission) =>
				!checkConferPermission(access, resource, permission).allowed,
		)
			? await getOrgCredential(db, resource.orgId, resource.id)
			: null
	const credentialFamily =
		orgCredential && credentialPermissionFamily(orgCredential.kind)
	for (const permission of permissions) {
		if (
			credentialFamily &&
			(options?.orgCredentialGrant === 'manage'
				? permission === `${credentialFamily}:manage_access`
				: isOrgCredentialAccessPermission(credentialFamily, permission))
		)
			continue
		const decision = checkConferPermission(access, resource, permission)
		if (!decision.allowed) throw decision.error
		if (!checkConferPermission(atExpiry, resource, permission).allowed) {
			throw new McpCallerError(
				`You cannot confer ${permission} for longer than you hold it.`,
			)
		}
	}
	if (access.validUntil) {
		predicates.push({ sql: `${dbNow} < ?`, binds: [access.validUntil] })
	}
	for (const layer of access.profileChain?.layers ?? []) {
		predicates.push({
			sql: `EXISTS (SELECT 1 FROM profiles WHERE id = ? AND org_id = ?
				AND acting_user_id = ? AND revoked_at IS NULL
				AND (expires_at IS NULL OR (expires_at > ${dbNow} AND expires_at >= ?)))`,
			binds: [layer.id, profileOrgId, userId, through],
		})
		for (const permission of permissions) {
			// Re-read the narrowed holdings: profile grant mutations do not bump
			// the person's access epoch.
			predicates.push({
				sql: `EXISTS (SELECT 1 FROM grants g JOIN grant_permissions gp ON gp.grant_id = g.id
					WHERE g.org_id = ? AND g.subject_type = 'profile' AND g.subject_id = ?
					  AND g.deleted_at IS NULL AND gp.permission IN (?, ?)
					  AND ((g.resource_type = 'org' AND g.resource_id = ?) OR
					       (g.resource_type = ? AND g.resource_id = ?))
					  AND (g.expires_at IS NULL OR (g.expires_at > ${dbNow} AND g.expires_at >= ?)))`,
				binds: [
					resource.orgId,
					layer.id,
					permission,
					storedOrgPermission(permission),
					resource.orgId,
					resource.type,
					resource.id,
					through,
				],
			})
		}
	}
	if (request.credential.kind === 'api-token') {
		const token = await db
			.prepare(
				`SELECT scopes_json, max_expires_at FROM api_tokens
				WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND deleted_at IS NULL
				  AND expires_at > ? AND max_expires_at > ?`,
			)
			.bind(request.credential.id, userId, now, now)
			.first<{ scopes_json: string; max_expires_at: string }>()
		if (!token) throw new ConferConflictError()
		const tokenScopes: unknown = JSON.parse(token.scopes_json)
		if (
			!Array.isArray(tokenScopes) ||
			permissions.some(
				(permission) =>
					!tokenScopes.map(canonicalOrgPermission).includes(permission),
			)
		) {
			throw new ConferConflictError()
		}
		if (through === null || through > token.max_expires_at) {
			throw new McpCallerError('The entitlement cannot outlive this API token.')
		}
		predicates.push({
			sql: `EXISTS (SELECT 1 FROM api_tokens WHERE id = ? AND user_id = ?
				AND scopes_json = ? AND revoked_at IS NULL AND deleted_at IS NULL AND expires_at > ${dbNow}
				AND max_expires_at >= ?)`,
			binds: [request.credential.id, userId, token.scopes_json, through],
		})
	}
	return { [proofBrand]: true, predicates }
}
