import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	loadOrgSlug,
	loadOrgUsernameFallback,
} from '#worker/orgs/owner-emails.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { listPendingPackageApprovalRequests } from '#worker/package-capabilities/approval-requests-repo.ts'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'

export async function pendingCredentialApprovalUrl(input: {
	env: Env
	saved: SavedPackageRecord | null
	includeWentPublic?: boolean
}): Promise<string | undefined> {
	const { env, saved } = input
	if (!saved?.isInternetVisible) return
	try {
		const [source, pending] = await Promise.all([
			getEntitySourceById(env.APP_DB, saved.sourceId),
			listPendingPackageApprovalRequests(env.APP_DB, {
				packageId: saved.id,
				ownerUserId: saved.userId,
			}),
		])
		if (!source?.published_commit || source.user_id !== saved.userId) return
		const baseUrl = getAppBaseUrl({ env })
		const hasPendingPublish = pending.some(
			(request) =>
				(request.baseCommit === source.published_commit ||
					request.pendingCommit === source.published_commit) &&
				(request.reason === 'credential_needs_changed' ||
					input.includeWentPublic),
		)
		if (!hasPendingPublish) {
			const { loadCapabilityApprovalSummary } =
				await import('#worker/package-capabilities/capability-approval-service.ts')
			const summary = await loadCapabilityApprovalSummary({
				env,
				ownerUserId: saved.userId,
				savedPackage: saved,
				requestUrl: baseUrl,
			})
			if (
				!summary.publishedCommit ||
				(summary.fingerprintMatchesApproval && !summary.heldForApproval)
			)
				return
		}
		const username =
			(await loadOrgSlug(env.APP_DB, saved.userId)) ??
			(await loadOrgUsernameFallback(env.APP_DB, saved.userId))
		if (username)
			return buildPackageCapabilityApprovalUrl({
				baseUrl,
				username,
				kodyId: saved.kodyId,
			})
	} catch (error) {
		reportHandledError('load-pending-credential-approval-url', error)
	}
}
