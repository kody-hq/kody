import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	AuthorizationError,
	authorize,
} from '#worker/authorization/authorize.ts'
import {
	credentialPermissionFamily,
	credentialResource,
	getOrgCredential,
	missingCredentialResource,
} from '#worker/credentials/credential-ids.ts'
import { renameOrgCredential } from '#worker/credentials/credential-rename.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { loadPinnedCredentialEditTarget } from '#worker/credentials/credential-edit-target.ts'

/** Website rename of a credential by id; needs Write on it. */
export async function renameCredentialFromWebsite(input: {
	env: Env
	user: AuthenticatedAppUser
	credentialId: string
	name: string
}) {
	const { request } = input.user
	const orgId = ownerIdFromCaller({ request, user: input.user.mcpUser })
	try {
		const id = input.credentialId
		const orgCredential = await getOrgCredential(input.env.APP_DB, orgId, id)
		const pinned = orgCredential
			? null
			: await loadPinnedCredentialEditTarget({
					env: input.env,
					request,
					credentialId: id,
				})
		const credential = orgCredential ?? pinned?.credential
		if (!credential?.live) {
			await authorize(
				{ env: input.env, request },
				'secret:write',
				missingCredentialResource(request.org.id, input.credentialId),
			)
			return operationResult(
				{ ok: false, error: 'No credential with that id in this org.' },
				404,
			)
		}
		await authorize(
			{ env: input.env, request },
			`${credentialPermissionFamily(credential.kind)}:write`,
			credentialResource(request.org.id, credential),
		)
		const renamed = await renameOrgCredential({
			env: input.env,
			orgId: pinned?.orgId ?? orgId,
			pinnedOrgId: pinned?.pinnedOrgId,
			credential,
			name: input.name,
			audit: orgAuditWriterFromRequest(input.env, request),
		})
		return operationResult({
			ok: true,
			name: renamed.name,
			previousName: renamed.previousName,
			note: renamed.note,
		})
	} catch (error) {
		if (error instanceof AuthorizationError)
			return operationResult({ ok: false, error: error.message }, 403)
		if (error instanceof McpCallerError)
			return operationResult({ ok: false, error: error.message }, 400)
		throw error
	}
}
