/**
 * Renames a credential in place by id. The id, value, grants, package
 * credential mappings, and history stay attached; only the label changes.
 * References that name the credential (placeholders, code, name
 * picks) do not follow, and the result lists the ones Kody stores.
 */
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	assertPlaceholderSecretName,
	listKnownSecretNameReferences,
	secretRenameNameReferencesNote,
	type SecretNameReference,
} from '#mcp/secrets/secret-name-references.ts'
import { findSecret, renameSecret } from '#mcp/secrets/service.ts'
import { renameIntegrationConnection } from '#worker/integrations/credentials.ts'
import { renameMcpServer } from '#worker/mcp-client/settings-service.ts'
import type { OrgAuditWriter } from '#worker/orgs/org-audit.ts'
import {
	credentialAuditActions,
	recordCredentialAudit,
} from './credential-audit.ts'
import type { OrgCredential } from './credential-ids.ts'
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

export const renameOrgCredential = Effect.fn(
	'credential-rename.renameOrgCredential',
)(function* (input: {
	env: Env
	orgId: OwnerId
	credential: OrgCredential
	name: string
	audit: OrgAuditWriter | null
}): Effect.fn.Return<CredentialRenameResult, unknown> {
	const { credential } = input
	const previousName = credential.name
	const toName = input.name.trim()
	if (!toName)
		return yield* Effect.fail(new McpCallerError('Enter a new name.'))
	switch (credential.kind) {
		case 'secret': {
			const accountSecret = yield* legacy('findSecret', () =>
				findSecret({
					env: input.env,
					userId: input.orgId,
					name: previousName,
					scope: 'user',
					includeExpired: true,
				}),
			)
			if (accountSecret.credentialId !== credential.id) {
				return yield* Effect.fail(
					new McpCallerError(
						'Only account secrets can be renamed with credentialUpdate. Rename a package secret from its page on the website.',
					),
				)
			}
			assertPlaceholderSecretName(toName)
			const renamed = yield* legacy('renameSecret', () =>
				renameSecret({
					env: input.env,
					userId: input.orgId,
					scope: 'user',
					fromName: previousName,
					toName,
					audit: input.audit,
				}),
			)
			return {
				name: renamed.name,
				previousName,
				knownReferences:
					previousName === renamed.name
						? []
						: yield* legacy('listKnownSecretNameReferences', () =>
								listKnownSecretNameReferences({
									db: input.env.APP_DB,
									orgId: input.orgId,
									name: previousName,
								}),
							),
				note: secretRenameNameReferencesNote,
			}
		}
		case 'integration':
		case 'mcp-server': {
			let name = toName
			if (credential.kind === 'integration') {
				yield* legacy('renameIntegrationConnection', () =>
					renameIntegrationConnection({
						env: input.env,
						userId: input.orgId,
						credentialId: credential.id,
						fromName: previousName,
						toName,
					}),
				)
			} else {
				name = (yield* legacy('renameMcpServer', () =>
					renameMcpServer({
						env: input.env,
						userId: input.orgId,
						id: credential.id,
						name: toName,
					}),
				)).name
			}
			if (name !== previousName) {
				bumpUsableCredentialsGeneration(input.env.APP_DB)
				yield* recordCredentialAudit(input.audit, {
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
			return yield* Effect.fail(new McpCallerError(vaultBindingRenameRefusal))
		default: {
			const exhaustive: never = credential.kind
			return yield* Effect.fail(
				new Error(`Unhandled credential kind: ${String(exhaustive)}`),
			)
		}
	}
})
