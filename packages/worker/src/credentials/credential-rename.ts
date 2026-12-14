/**
 * Renames a credential in place by id. The id, value, grants, package
 * credential mappings, and history stay attached; only the label changes.
 * References that name the credential (placeholders, code, name
 * picks) do not follow, and the result lists the ones Kody stores.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	assertPlaceholderSecretName,
	listKnownSecretNameReferences,
	secretRenameNameReferencesNote,
	type SecretNameReference,
} from '#worker/secrets/secret-name-references.ts'
import { findSecret, renameSecret } from '#worker/secrets/service.ts'
import { renameIntegrationConnection } from '#worker/integrations/credentials.ts'
import { renameMcpServer } from '#worker/mcp-client/settings-service.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	credentialAuditActions,
	recordCredentialAudit,
} from './credential-audit.ts'
import type { OrgCredential } from './credential-ids.ts'
import { assertCredentialManagedInOrg } from './personal-credentials.ts'
import { bumpUsableCredentialsGeneration } from './credential-read-generation.ts'

export const vaultBindingRenameRefusal =
	'A vault binding is named by its provider id, which comes from the provider package (kody.secretProvider.id) and is the {{secret/<provider>:ref}} placeholder prefix, so it cannot be renamed. Bind the provider package you want instead.'

const integrationRenameNameReferencesNote =
	'Renaming keeps the credential id, tokens, grants, package credential mappings, and history. References by name do not follow: {{integration-token:<old name>}} placeholders, --credential key=<old name> picks, and package or execute code that names it keep the old name and must be updated. Picks by id (--credential key=id:<credential id>) keep working.'

const mcpServerRenameNameReferencesNote =
	'Renaming keeps the credential id, OAuth state, grants, package credential mappings, and history. References by name do not follow: --credential key=<old name> picks and package or execute code that names the server keep the old name and must be updated. Picks by id (--credential key=id:<credential id>) keep working.'

export type CredentialRenameResult = {
	name: string
	previousName: string
	knownReferences: Array<SecretNameReference>
	note: string
}

export async function renameOrgCredential(input: {
	env: Env
	orgId: OwnerId
	credential: OrgCredential
	name: string
	pinnedOrgId?: OwnerId
	audit: OrgAuditWriter | null
}): Promise<CredentialRenameResult> {
	const { credential } = input
	const previousName = credential.name
	const toName = input.name.trim()
	if (!toName) throw new McpCallerError('Enter a new name.')
	await assertCredentialManagedInOrg(
		input.env.APP_DB,
		input.orgId,
		credential,
		input.pinnedOrgId,
	)
	switch (credential.kind) {
		case 'secret': {
			const accountSecret = await findSecret({
				env: input.env,
				userId: input.orgId,
				name: previousName,
				scope: 'user',
				includeExpired: true,
			})
			if (accountSecret.credentialId !== credential.id) {
				throw new McpCallerError(
					'Only account secrets can be renamed with credentialUpdate. Rename a package secret from its page on the website.',
				)
			}
			assertPlaceholderSecretName(toName)
			const renamed = await renameSecret({
				env: input.env,
				userId: input.orgId,
				scope: 'user',
				fromName: previousName,
				toName,
				audit: input.audit,
			})
			return {
				name: renamed.name,
				previousName,
				knownReferences:
					previousName === renamed.name
						? []
						: await listKnownSecretNameReferences({
								db: input.env.APP_DB,
								orgId: input.orgId,
								name: previousName,
							}),
				note: secretRenameNameReferencesNote,
			}
		}
		case 'integration':
		case 'mcp-server': {
			let name = toName
			if (credential.kind === 'integration') {
				await renameIntegrationConnection({
					env: input.env,
					userId: input.orgId,
					credentialId: credential.id,
					fromName: previousName,
					toName,
				})
			} else {
				name = (
					await renameMcpServer({
						env: input.env,
						userId: input.orgId,
						id: credential.id,
						name: toName,
					})
				).name
			}
			if (name !== previousName) {
				bumpUsableCredentialsGeneration(input.env.APP_DB)
				await recordCredentialAudit(input.audit, {
					orgId: input.orgId,
					credential: { id: credential.id, kind: credential.kind, name },
					action: credentialAuditActions.renamed,
					details: { previousName, fields: ['name'] },
				})
			}
			return {
				name,
				previousName,
				knownReferences: [],
				note:
					credential.kind === 'integration'
						? integrationRenameNameReferencesNote
						: mcpServerRenameNameReferencesNote,
			}
		}
		case 'vault':
			throw new McpCallerError(vaultBindingRenameRefusal)
		default: {
			const exhaustive: never = credential.kind
			throw new Error(`Unhandled credential kind: ${String(exhaustive)}`)
		}
	}
}
