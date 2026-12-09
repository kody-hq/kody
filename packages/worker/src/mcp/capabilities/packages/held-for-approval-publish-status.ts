import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { z } from 'zod'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import {
	loadHeldForApproval,
	type HeldForApproval,
} from '#worker/package-capabilities/held-for-approval.ts'
import { loadPackageAppProfileReview } from '#worker/package-runtime/package-app-profile.ts'

export const heldForApprovalStatusDescription =
	'The new commit is built but not live. This internet-visible app now asks for more capabilities than the approved version, so everyone, members and the owner included, stays on serving_commit until the owner approves at approval_url. Approving moves everyone to held_commit. Test the new version with local dev or a dev check. Different from locked and approval_required, which pause a publish before it starts.'

/** What every `held_for_approval` publish result reports. */
export const heldForApprovalStatusShape = {
	serving_commit: z
		.string()
		.describe('The approved commit everyone still runs.'),
	held_commit: z
		.string()
		.describe(
			'The commit this publish built. It serves nobody until the owner approves its capabilities.',
		),
	approval_url: z
		.string()
		.describe('Owner page that approves held_commit and makes it live.'),
	message: z.string(),
}

export type HeldForApprovalPublishStatus = {
	serving_commit: string
	held_commit: string
	approval_url: string
	message: string
}

export function buildHeldForApprovalPublishStatus(input: {
	held: HeldForApproval
	baseUrl: string
	ownerScope: string
	kodyId: string
}): HeldForApprovalPublishStatus {
	const approvalUrl = buildPackageCapabilityApprovalUrl({
		baseUrl: input.baseUrl,
		username: input.ownerScope,
		kodyId: input.kodyId,
	})
	const { servingCommit, heldCommit } = input.held
	return {
		serving_commit: servingCommit,
		held_commit: heldCommit,
		approval_url: approvalUrl,
		message: `This publish is held for approval and is not live. Commit ${heldCommit.slice(0, 7)} asks for more capabilities than the approved version, so everyone is still on ${servingCommit.slice(0, 7)}. The owner approves it here: ${approvalUrl}`,
	}
}

/**
 * The held state of a package's latest publish, or null when that publish is
 * live. A failed read throws: reporting a held publish as published is worse
 * than failing the call, and a retry of the same commit reads it again.
 */
export async function loadHeldForApprovalPublishStatus(input: {
	env: Env
	baseUrl: string
	ownerUserId: string
	ownerScope: string
	packageId: string
	kodyId: string
}): Promise<HeldForApprovalPublishStatus | null> {
	const held = await loadHeldForApproval({
		env: input.env,
		packageId: input.packageId,
		ownerUserId: input.ownerUserId,
	})
	if (!held) return null
	return buildHeldForApprovalPublishStatus({
		held,
		baseUrl: input.baseUrl,
		ownerScope: input.ownerScope,
		kodyId: input.kodyId,
	})
}

export const appAccessApprovalNoticeSchema = z
	.string()
	.nullable()
	.optional()
	.describe(
		"Set when a private app's static scan was uncertain: the version is live, but the access it asks for beyond what it already has waits for an owner at the linked page. Until then, calls that need that access fail with an error (credential_denied for a credential).",
	)

/**
 * What to tell the publisher when a private app's new access waits for an
 * owner after an uncertain scan (ADR 0104), or null when nothing waits.
 */
export async function loadAppAccessApprovalNotice(input: {
	env: Env
	baseUrl: string
	ownerUserId: string
	ownerScope: string
	packageId: string
	kodyId: string
}): Promise<string | null> {
	let review: Awaited<ReturnType<typeof loadPackageAppProfileReview>>
	try {
		review = await loadPackageAppProfileReview({
			db: input.env.APP_DB,
			orgId: input.ownerUserId,
			packageId: input.packageId,
		})
	} catch (error) {
		// The notice is best-effort: never fail a publish after persistence.
		reportHandledError('package-publish-app-access-approval-notice', error)
		return null
	}
	if (review?.status !== 'pending') return null
	const approvalUrl = buildPackageCapabilityApprovalUrl({
		baseUrl: input.baseUrl,
		username: input.ownerScope,
		kodyId: input.kodyId,
	})
	const why = review.reasons.length > 0 ? ` ${review.reasons.join(' ')}` : ''
	return `Published, but this app's new access waits for an owner: Kody could not check statically what it calls.${why} Until an owner approves at ${approvalUrl}, the app's calls that need more access than it already has fail with an error.`
}
