import {
	credentialAuditActions,
	sameStringSet,
	type CredentialAuditChange,
	type CredentialDetailField,
} from '#worker/credentials/credential-audit.ts'
import type { JoinedIntegration, UserIntegrationConnection } from './types.ts'

/** Comparable OAuth app settings, without timestamps or connection counts. */
export function oauthAppAuditShape(app: JoinedIntegration['app'] | null) {
	if (!app) return null
	const settings: Record<string, unknown> = { ...app }
	delete settings['createdAt']
	delete settings['updatedAt']
	delete settings['connectionCount']
	return JSON.stringify(
		Object.keys(settings)
			.sort()
			.map((key) => [key, settings[key]]),
	)
}

type ConnectionDetails = Pick<
	UserIntegrationConnection,
	'description' | 'accountLabel' | 'scopes' | 'requiredHosts'
>

/** Compare only persisted fields. The audit contains names, never their values. */
export function integrationAuditChange(input: {
	orgId: string
	before: ConnectionDetails | null
	after: ConnectionDetails &
		Pick<UserIntegrationConnection, 'credentialId' | 'name'>
	configChanged: boolean
}): CredentialAuditChange | null {
	const { after } = input
	const credential = {
		id: after.credentialId,
		kind: 'integration' as const,
		name: after.name,
	}
	if (!input.before) {
		return {
			orgId: input.orgId,
			credential,
			action: credentialAuditActions.created,
			details: { fields: [] },
		}
	}
	const fields: Array<CredentialDetailField> = []
	if (input.before.description !== after.description) fields.push('description')
	if (input.before.accountLabel !== after.accountLabel) {
		fields.push('account_label')
	}
	if (!sameStringSet(input.before.scopes, after.scopes)) fields.push('scopes')
	if (!sameStringSet(input.before.requiredHosts, after.requiredHosts)) {
		fields.push('hosts')
	}
	if (input.configChanged) {
		// Names the field only. App settings never go into audit details.
		fields.push('config')
	}
	if (fields.length === 0) return null
	return {
		orgId: input.orgId,
		credential,
		action: credentialAuditActions.detailsUpdated,
		details: { fields },
	}
}
