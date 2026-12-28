import { McpCallerError } from '#worker/errors/caller-error.ts'
import { andActiveOrgSql } from '#worker/soft-delete/live-sql.ts'
import type { PlatformConnectionAccess } from './platform-connection-access.ts'
import type { GrantedScopes } from './granted-scopes.ts'
import type { IntegrationRefreshPolicy } from './refresh-policy.ts'
import type { IntegrationConnectTarget } from './repo.ts'
import type { UserOauthApp } from './types.ts'
import {
	planOrgAuditOutbox,
	type OrgAuditWriter,
	type OrgAuditOutboxEvent,
} from '#worker/orgs/org-audit.ts'

/** Permission to attach this connection to this exact app, without editing it. */
export type AuthorizedAppReuse = {
	app: UserOauthApp
	target: IntegrationConnectTarget | null
}

export class IntegrationConnectConflictError extends McpCallerError {
	constructor() {
		super('This connection changed while signing in. Please reopen it.')
	}
}

/** Host only. A null target means this sign-in must create a new connection. */
export type ConnectionSignIn = {
	userId: string
	name: string
	target: IntegrationConnectTarget | null
	platformAccess?: PlatformConnectionAccess
	browserAttemptId?: string
	reuseApp?: UserOauthApp
	replacementAudit?: { audit: OrgAuditWriter; event: OrgAuditOutboxEvent }
	/** Marks the durable write before optional follow-up reads. */
	onCommitted?: (credentialId: string, reviewPreviousGrant: boolean) => void
	/** Present only for the host's device completion batch. */
	deviceCompletionKey?: string
	accessTokenEncrypted: string
	refreshTokenEncrypted: string | null
	refreshPolicy: IntegrationRefreshPolicy
	grantedScopes: GrantedScopes | null
}

/**
 * Select one replacement audit after the guarded connection write, before
 * replacing the tokens clears the old lease and rotation flag. Both the
 * browser and its recovery receipt use the selected outbox id. A snapshot
 * taken before the code exchange can miss an intervening renewal.
 */
export function planExactReplacement(
	db: D1Database,
	target: IntegrationConnectTarget,
	replacement: NonNullable<ConnectionSignIn['replacementAudit']>,
) {
	const { audit, event } = replacement
	const clean = planOrgAuditOutbox(audit, event)
	const warning = planOrgAuditOutbox(audit, {
		...event,
		details: {
			...event.details,
			previousGrantVersion: target.grantVersion,
			previousGrantRevocation: 'unconfirmed',
		},
	})
	const statement = db
		.prepare(`INSERT INTO org_audit_outbox (id, org_id, payload_json, created_at)
			SELECT json_extract(payload, '$.id'), ?, payload, json_extract(payload, '$.createdAt')
			FROM (
				SELECT CASE WHEN refresh_rotation_uncertain OR token_refresh_lease_id IS NOT NULL
					OR pending_source_id IS NOT NULL THEN ? ELSE ? END AS payload
				FROM user_integrations WHERE user_id = ? AND id = ? AND deleted_at IS NULL
					AND oauth_grant_version = ? AND changes() > 0
			) RETURNING id`)
		.bind(
			event.orgId,
			JSON.stringify(warning.payload),
			JSON.stringify(clean.payload),
			event.orgId,
			target.credentialId,
			target.grantVersion,
		)
	return { statement, audit, clean, warning }
}

/**
 * Put the identity check on the first write in the D1 batch. A provider
 * round trip can outlive a reconnect, a rename, a deletion or a transfer.
 * Later statements require a successful preceding write in this same batch.
 */
export function connectionSignInGuard(
	signIn: ConnectionSignIn,
	memberCreatorId?: string,
) {
	const guard = targetGuard(signIn, memberCreatorId)
	const access = signIn.platformAccess
	if (!access) return guard
	if (
		access.orgId !== signIn.userId ||
		access.name !== signIn.name ||
		access.credentialId !== (signIn.target?.credentialId ?? null)
	)
		throw new IntegrationConnectConflictError()
	return {
		sql: `${guard.sql} AND EXISTS (
			SELECT 1 FROM orgs o
			LEFT JOIN org_memberships m ON m.org_id = o.id AND m.user_id = ? AND m.deleted_at IS NULL
			WHERE o.id = ?${andActiveOrgSql('o')} AND o.access_epoch = ? AND m.role IS ?
			  AND (? IS NULL OR ? > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
		)`,
		args: [
			...guard.args,
			access.actorId,
			access.orgId,
			access.epoch,
			access.role,
			access.validUntil,
			access.validUntil,
		],
	}
}

function targetGuard(signIn: ConnectionSignIn, memberCreatorId?: string) {
	const { userId, name, target } = signIn
	// Even a deleted row owns its primary key until purged.
	if (!target)
		return {
			sql: 'NOT EXISTS (SELECT 1 FROM user_integrations WHERE user_id = ? AND name = ?)',
			args: [userId, name],
		}
	return {
		sql: `EXISTS (SELECT 1 FROM user_integrations
			WHERE user_id = ? AND name = ? AND deleted_at IS NULL AND deleting_at IS NULL
			AND id = ? AND oauth_grant_version = ? AND app_slug IS ? AND platform_app_slug IS ?
			AND app_owner_id IS ? AND scopes_json = ? AND required_hosts_json = ?
			AND account_label IS ? AND description IS ?
			AND member_connection = ? AND (? IS NULL OR connected_by_user_id = ?))`,
		args: [
			userId,
			name,
			target.credentialId,
			target.grantVersion,
			target.appSlug,
			target.platformAppSlug,
			target.appOwnerId,
			target.scopesJson,
			target.requiredHostsJson,
			target.accountLabel,
			target.description,
			memberCreatorId === undefined ? 0 : 1,
			memberCreatorId ?? null,
			memberCreatorId ?? null,
		],
	}
}
