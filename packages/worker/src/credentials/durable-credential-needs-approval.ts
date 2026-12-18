import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { getPackageApprovalRequest } from '#worker/package-capabilities/approval-requests-repo.ts'
import {
	readPausedExternalPublish,
	readPausedSessionPublish,
} from './credential-needs-approval.ts'

export function credentialNeedsApprovalCredentialId(requestId: string) {
	return `internal:credential-needs-approval:${requestId}`
}

export async function loadDurableCredentialNeedsApproval(input: {
	db: D1Database
	request: RequestContext
	requestId: string
	packageId: string
	commit: string
	baseline: string | null
	uploadedBuildId: string | undefined
}) {
	const { request, requestId } = input
	// Session authentication never supplies a credential id. Only the approval
	// handler stamps this id into the workflow's server-owned lineage.
	if (
		request.credential.kind !== 'session' ||
		request.credential.id !== credentialNeedsApprovalCredentialId(requestId) ||
		request.credential.orgId !== request.org.id ||
		!request.actor
	)
		return null

	const approval = await getPackageApprovalRequest(input.db, {
		id: requestId,
		packageId: input.packageId,
		ownerUserId: request.org.id,
	})
	if (
		!approval ||
		approval.reason !== 'credential_needs_changed' ||
		(approval.status !== 'pending' && approval.status !== 'approved') ||
		approval.pendingCommit !== input.commit ||
		approval.baseCommit !== input.baseline ||
		readPausedSessionPublish(approval.details)
	)
		return null
	const overwrite = readPausedExternalPublish(approval.details)
	if (overwrite.uploadedBuildId !== input.uploadedBuildId) return null
	return { approval, overwrite, actorUserId: request.actor.userId }
}
