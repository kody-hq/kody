import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { GrantedScopes } from './granted-scopes.ts'
import type { IntegrationRefreshPolicy } from './refresh-policy.ts'
import type { IntegrationConnectTarget } from './repo.ts'
import type { UserOauthApp } from './types.ts'
import type {
	OrgAuditWriter,
	OrgAuditOutboxEvent,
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
	reuseApp?: UserOauthApp
	replacementAudit?: { audit: OrgAuditWriter; event: OrgAuditOutboxEvent }
	/** Marks the durable write before optional follow-up reads. */
	onCommitted?: (credentialId: string) => void
	/** Present only for the host's device completion batch. */
	deviceCompletionKey?: string
	accessTokenEncrypted: string
	refreshTokenEncrypted: string | null
	refreshPolicy: IntegrationRefreshPolicy
	grantedScopes: GrantedScopes | null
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
