import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	packageMutationResult,
	type PackageMutationResult,
} from './package-mutation-result.ts'
import type {
	AuthenticatedAppUser,
	readAuthenticatedAppUser,
} from '#app/authenticated-user.ts'
import { loadWritableAccountSavedPackage } from '#app/account-package-write-access.ts'
import {
	approveCredentialNeedsRequest,
	approveWentPublicRequest,
	loadPendingPackageApprovals,
} from '#app/account-package-approval-requests.ts'
import { routes } from '#universal/routes.ts'
import {
	approvePackageCapabilitySet,
	CapabilityApprovalError,
	clearInternetVisible,
	loadCapabilityApprovalSummary,
} from '#worker/package-capabilities/capability-approval-service.ts'
import { buildPackageCapabilityApprovalUrl } from '#worker/package-capabilities/capability-approval-url.ts'
import { getPackageApprovalRequest } from '#worker/package-capabilities/approval-requests-repo.ts'
import {
	applyMatchingPinInternetVisible,
	attemptSelfPublish,
	explainSelfPublishBlocker,
} from '#worker/package-capabilities/self-publish.ts'
import {
	enqueueWentPublicApproval,
	getPendingWentPublicApproval,
} from '#worker/package-capabilities/went-public-approval.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import { loadPackageSecurityAuditState } from '#worker/package-capabilities/security-audit-state.ts'
import { loadPackageSecurityAuditNextStep } from '#worker/package-capabilities/security-audit-next-step.ts'
import type { AccountPackageApproveCapabilitiesLoaderData } from '#universal/loader-data.ts'
import { logOrgAuditEvent } from '#worker/orgs/org-audit.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import { viewerCanManageSavedPackage } from '#app/package-viewer-access.ts'

type AuthenticatedUser = NonNullable<
	Effect.Success<ReturnType<typeof readAuthenticatedAppUser>>
>

export const loadAccountPackageApproveCapabilitiesData = Effect.fn(
	'account-package-capability-approval.loadAccountPackageApproveCapabilitiesData',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	packageId: string
}): Effect.fn.Return<
	AccountPackageApproveCapabilitiesLoaderData | { ok: false; error: string },
	unknown
> {
	const savedPackage = yield* legacy(
		'account-package-capability-approval.getSavedPackageByIdInAnyOrg',
		() => getSavedPackageByIdInAnyOrg(input.env.APP_DB, input.packageId),
	)
	if (
		!savedPackage ||
		!(yield* legacy(
			'account-package-capability-approval.viewerCanManageSavedPackage',
			() =>
				viewerCanManageSavedPackage({
					env: input.env,
					viewer: input.user.mcpUser,
					ownerId: savedPackage.userId,
					packageId: savedPackage.id,
				}),
		))
	) {
		return { ok: false, error: 'Package not found.' }
	}

	const binding = yield* legacy(
		'account-package-capability-approval.loadOrgBindingForOrg',
		() =>
			loadOrgBindingForOrg(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				savedPackage.userId,
			),
	)
	const username = binding?.org.slug ?? input.user.username
	const summary = yield* legacy(
		'account-package-capability-approval.loadCapabilityApprovalSummary',
		() =>
			loadCapabilityApprovalSummary({
				env: input.env,
				ownerUserId: savedPackage.userId,
				savedPackage,
				requestUrl: input.request.url,
			}),
	)

	const packageHref = routes.communityPackage.href({
		username,
		kodyId: savedPackage.kodyId,
	})
	const settingsHref = routes.communityPackageSettings.href({
		username,
		kodyId: savedPackage.kodyId,
	})
	const approveHref = routes.communityPackageApproveCapabilities.href({
		username,
		kodyId: savedPackage.kodyId,
	})

	const approvalUrl = buildPackageCapabilityApprovalUrl({
		baseUrl: new URL(input.request.url).origin,
		username,
		kodyId: savedPackage.kodyId,
	})

	const [pendingApprovals, securityAudit] = yield* Effect.all(
		[
			loadPendingPackageApprovals({
				env: input.env,
				ownerUserId: savedPackage.userId,
				packageId: savedPackage.id,
				publishedCommit: summary.publishedCommit,
			}),
			legacy(
				'account-package-capability-approval.loadPackageSecurityAuditState',
				() =>
					loadPackageSecurityAuditState({
						db: input.env.APP_DB,
						ownerUserId: savedPackage.userId,
						packageId: savedPackage.id,
						packageName: savedPackage.name,
						publishedCommit: summary.publishedCommit,
						fingerprint: summary.capabilitySet.fingerprint,
						approvalUrl,
					}),
			),
		],
		{ concurrency: 'unbounded' },
	)

	// A pending went_public request means the owner asked to go public. One
	// Approve always covers that request: when the capability set still needs
	// approval it records both; when the set already matches it only turns
	// internet-visible on. Leaving this null after a matching pin made the
	// main Approve re-pin capabilities and never flip internet_visible.
	const goPublicRequestId = !savedPackage.isInternetVisible
		? (pendingApprovals.find((approval) => approval.reason === 'went_public')
				?.id ?? null)
		: null

	// Show why Approve is needed when going public is pending, or when the
	// capability set still needs a pin before internet-visible serving.
	const showSelfPublishBlocker =
		goPublicRequestId != null ||
		(!savedPackage.isInternetVisible && !summary.fingerprintMatchesApproval)

	// Informational only: never let detail evaluation take down Approve.
	// Omit approvalUrl so the page does not say "Owner approves at" itself.
	let selfPublishBlockerDetail: Awaited<
		ReturnType<typeof explainSelfPublishBlocker>
	> = null
	if (showSelfPublishBlocker) {
		{
			const attempt2 = yield* Effect.exit(
				Effect.gen(function* () {
					return yield* legacy(
						'account-package-capability-approval.explainSelfPublishBlocker',
						() =>
							explainSelfPublishBlocker({
								env: input.env,
								savedPackage,
								summary,
							}),
					)
				}),
			)
			if (Exit.isFailure(attempt2)) {
				selfPublishBlockerDetail = null
			} else {
				selfPublishBlockerDetail = attempt2.value
			}
		}
	}

	return {
		ok: true,
		pendingApprovals,
		goPublicRequestId,
		email: input.user.email,
		package: {
			id: savedPackage.id,
			name: savedPackage.name,
			kodyId: savedPackage.kodyId,
			sourceId: savedPackage.sourceId,
			hasApp: savedPackage.hasApp,
			isInternetVisible: savedPackage.isInternetVisible,
		},
		publishedCommit: summary.publishedCommit,
		fingerprint: summary.capabilitySet.fingerprint,
		entries: summary.capabilitySet.entries,
		unboundNeeds: summary.declarations?.unboundNeeds ?? [],
		declaredFields: summary.declarations?.manifestFields ?? [],
		fingerprintMatchesApproval: summary.fingerprintMatchesApproval,
		// Timestamp for the matching fingerprint row, not the chronologically
		// latest approval (which may be a different capability set).
		latestApprovedAt: summary.matchingApproval?.approvedAt ?? null,
		securityAudit,
		selfPublishBlocker:
			showSelfPublishBlocker && selfPublishBlockerDetail
				? {
						blocker: selfPublishBlockerDetail.blocker,
						message: selfPublishBlockerDetail.message,
						reasons: selfPublishBlockerDetail.reasons,
					}
				: null,
		settingsHref,
		packageHref,
		approveHref,
	}
})

type PackageDecisionAuditAction =
	| 'package.capabilities.approve'
	| 'package.went_public.approve'

const auditPackageDecision = Effect.fn(
	'account-package-capability-approval.auditPackageDecision',
)(function* (input: {
	env: Env
	user: AuthenticatedUser
	ownerUserId: string
	actorUserId: string
	savedPackage: { id: string; kodyId: string }
	action: PackageDecisionAuditAction
	result: 'success' | 'failure'
	details: Record<string, unknown>
}) {
	yield* legacy('account-package-capability-approval.logOrgAuditEvent', () =>
		logOrgAuditEvent({
			env: input.env,
			orgId: input.ownerUserId,
			action: input.action,
			result: input.result,
			actorUserId: input.actorUserId,
			actorUsername: input.user.username,
			credentialKind: 'session',
			resourceType: 'package',
			resourceId: input.savedPackage.id,
			details: {
				packageId: input.savedPackage.id,
				kodyId: input.savedPackage.kodyId,
				...input.details,
			},
		}),
	).pipe(
		Effect.catch((error: unknown) =>
			Effect.sync(() => {
				console.error('Failed to audit package approval decision:', {
					packageId: input.savedPackage.id,
					action: input.action,
					error: getErrorMessage(error),
				})
			}),
		),
	)
})

type CapabilityMutationContext = {
	env: Env
	request: Request
	user: AuthenticatedUser
	packageId: string
}
type CapabilityChange =
	| {
			action: 'set-internet-visible'
			internetVisible: boolean
			confirmName: string
	  }
	| { action: 'approve-capabilities'; fingerprint: string }
	| {
			action: 'approve-capabilities-and-go-public'
			fingerprint: string
			requestId: string
	  }
	| {
			action: 'approve-credential-needs' | 'approve-went-public'
			requestId: string
	  }
export function setAccountPackageInternetVisible(
	input: CapabilityMutationContext & {
		internetVisible: boolean
		confirmName: string
	},
) {
	return changePackageCapabilityApproval({
		...input,
		action: 'set-internet-visible',
	})
}
export function approveAccountPackageCapabilities(
	input: CapabilityMutationContext & { fingerprint: string },
) {
	return changePackageCapabilityApproval({
		...input,
		action: 'approve-capabilities',
	})
}
export function approveAccountPackageCapabilitiesAndGoPublic(
	input: CapabilityMutationContext & { fingerprint: string; requestId: string },
) {
	return changePackageCapabilityApproval({
		...input,
		action: 'approve-capabilities-and-go-public',
	})
}
export function approveAccountPackageCredentialNeeds(
	input: CapabilityMutationContext & { requestId: string },
) {
	return changePackageCapabilityApproval({
		...input,
		action: 'approve-credential-needs',
	})
}
export function approveAccountPackageWentPublic(
	input: CapabilityMutationContext & { requestId: string },
) {
	return changePackageCapabilityApproval({
		...input,
		action: 'approve-went-public',
	})
}
const changePackageCapabilityApproval = Effect.fn(
	'account-package-capability-approval.changePackageCapabilityApproval',
)(function* (
	input: CapabilityMutationContext & CapabilityChange,
): Effect.fn.Return<PackageMutationResult, unknown> {
	const action = input.action
	const packageId = input.packageId.trim()
	if (!packageId) {
		return packageMutationResult(
			{ ok: false, error: 'Package id is required.' },
			400,
		)
	}

	const resolved = yield* loadWritableAccountSavedPackage({
		env: input.env,
		user: input.user,
		packageId,
		permission: 'package:publish',
	})
	if (!resolved.ok)
		return packageMutationResult(
			{ ok: false, error: 'Package not found.' },
			404,
		)
	const { savedPackage, ownerUserId, actorUserId } = resolved.package

	const binding = yield* legacy(
		'account-package-capability-approval.loadOrgBindingForOrg',
		() =>
			loadOrgBindingForOrg(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				ownerUserId,
			),
	)
	const username = binding?.org.slug ?? input.user.username
	const approvalUrl = buildPackageCapabilityApprovalUrl({
		baseUrl: new URL(input.request.url).origin,
		username,
		kodyId: savedPackage.kodyId,
	})

	const audit = (
		auditAction: PackageDecisionAuditAction,
		result: 'success' | 'failure',
		details: Record<string, unknown>,
	) =>
		auditPackageDecision({
			env: input.env,
			user: input.user,
			ownerUserId,
			actorUserId,
			savedPackage,
			action: auditAction,
			result,
			details,
		})

	const approveCapabilities = Effect.fn(
		'account-package-capability-approval.approveCapabilities',
	)(function* (
		expectedFingerprint: string,
		options: { enqueueWentPublic?: boolean } = {},
	) {
		return yield* Effect.gen(function* () {
			const approved = yield* legacy(
				'account-package-capability-approval.approvePackageCapabilitySet',
				() =>
					approvePackageCapabilitySet({
						env: input.env,
						ownerUserId,
						actorUserId,
						savedPackage,
						requestUrl: input.request.url,
						expectedFingerprint,
						recordPin: true,
						...options,
					}),
			)
			yield* audit('package.capabilities.approve', 'success', {
				fingerprint: approved.capabilitySet.fingerprint,
				publishedCommit: approved.approval.publishedCommit,
				approvalId: approved.approval.id,
			})
			return { ok: true as const, approved }
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.gen(function* () {
					const error = Cause.squash(caughtCause)

					if (error instanceof CapabilityApprovalError) {
						yield* audit('package.capabilities.approve', 'failure', {
							fingerprint: expectedFingerprint,
							error: error.message,
						})
						return {
							ok: false as const,
							response: packageMutationResult(
								{ ok: false, error: error.message, approvalUrl },
								400,
							),
						}
					}
					return yield* Effect.fail(error)
				}),
			),
		)
	})

	const approveWentPublic = Effect.fn(
		'account-package-capability-approval.approveWentPublic',
	)(function* (requestId: string) {
		const approved = yield* approveWentPublicRequest({
			env: input.env,
			request: input.request,
			savedPackage,
			ownerUserId,
			actorUserId,
			requestId,
		})
		yield* audit(
			'package.went_public.approve',
			approved.ok ? 'success' : 'failure',
			approved.ok ? { requestId } : { requestId, error: approved.error },
		)
		return approved
	})

	const accepted = () => packageMutationResult({ ok: true, packageId })

	if (
		action === 'approve-credential-needs' ||
		action === 'approve-went-public' ||
		action === 'approve-capabilities-and-go-public'
	) {
		const requestId = 'requestId' in input ? input.requestId.trim() : ''
		if (!requestId) {
			return packageMutationResult(
				{ ok: false, error: 'Approval request id is required.' },
				400,
			)
		}
		if (action === 'approve-capabilities-and-go-public') {
			// A request turned off in another tab gets no pin either.
			const pending = yield* legacy(
				'account-package-capability-approval.getPendingWentPublicApproval',
				() =>
					getPendingWentPublicApproval({
						env: input.env,
						ownerUserId,
						packageId: savedPackage.id,
					}),
			)
			if (pending?.id !== requestId) {
				// A repeat of a combined approval that already landed succeeds.
				const earlier = yield* legacy(
					'account-package-capability-approval.getPackageApprovalRequest',
					() =>
						getPackageApprovalRequest(input.env.APP_DB, {
							id: requestId,
							packageId: savedPackage.id,
							ownerUserId,
						}),
				)
				if (
					earlier?.reason === 'went_public' &&
					earlier.status === 'approved' &&
					savedPackage.isInternetVisible
				) {
					return accepted()
				}
				return packageMutationResult(
					{
						ok: false,
						error:
							'The request to make this package internet-visible changed. Reload the page.',
						approvalUrl,
					},
					409,
				)
			}
			// One click, two decisions: the capability pin, then this exact
			// went_public request. Each keeps its own checks and audit event.
			// The pin does not enqueue, so a request turned off meanwhile stays
			// off and approving it below fails.
			const capabilities = yield* approveCapabilities(
				'fingerprint' in input ? input.fingerprint.trim() : '',
				{ enqueueWentPublic: false },
			)
			if (!capabilities.ok) return capabilities.response
		}
		const approved =
			action === 'approve-credential-needs'
				? yield* approveCredentialNeedsRequest({
						env: input.env,
						request: input.request,
						savedPackage,
						ownerUserId,
						actorUserId,
						requestId,
					})
				: yield* approveWentPublic(requestId)
		if (!approved.ok) {
			return packageMutationResult(
				{ ok: false, error: approved.error, approvalUrl },
				approved.status,
			)
		}
		return accepted()
	}

	if (action === 'approve-capabilities') {
		const capabilities = yield* approveCapabilities(
			'fingerprint' in input ? input.fingerprint.trim() : '',
		)
		if (!capabilities.ok) return capabilities.response
		return accepted()
	}

	const internetVisible =
		'internetVisible' in input && input.internetVisible === true
	const confirmName = 'confirmName' in input ? input.confirmName.trim() : ''

	if (!internetVisible) {
		if (confirmName !== savedPackage.kodyId) {
			return packageMutationResult(
				{
					ok: false,
					error: `Type the package slug "${savedPackage.kodyId}" to turn off internet-visible serving.`,
				},
				400,
			)
		}
		const changed = yield* legacy(
			'account-package-capability-approval.clearInternetVisible',
			() =>
				clearInternetVisible({
					env: input.env,
					ownerUserId,
					packageId,
					actorUserId,
				}),
		)
		if (!changed) {
			return packageMutationResult(
				{ ok: false, error: 'Package not found.' },
				404,
			)
		}
		return accepted()
	}

	if (confirmName !== savedPackage.kodyId) {
		return packageMutationResult(
			{
				ok: false,
				error: `Type the package slug "${savedPackage.kodyId}" to continue. Review and approve the capability summary first.`,
				approvalUrl,
			},
			400,
		)
	}
	return yield* Effect.gen(function* () {
		const summary = yield* legacy(
			'account-package-capability-approval.loadCapabilityApprovalSummary',
			() =>
				loadCapabilityApprovalSummary({
					env: input.env,
					ownerUserId,
					savedPackage,
					requestUrl: input.request.url,
				}),
		)
		const { publishedCommit } = summary
		if (!publishedCommit) {
			return packageMutationResult(
				{
					ok: false,
					error: 'Publish the package before making it internet-visible.',
				},
				400,
			)
		}
		// Same evaluation as packageUpdate: empty capability set + passing
		// audit self-publishes and clears a pending went_public ask.
		const selfPublishRequest = binding
			? deriveRequestContext({
					user: input.user.mcpUser,
					source: { kind: 'session' },
					orgBinding: binding,
				})
			: input.user.request
		const attempt = yield* legacy(
			'account-package-capability-approval.attemptSelfPublish',
			() =>
				attemptSelfPublish({
					env: input.env,
					request: selfPublishRequest,
					requestUrl: input.request.url,
					ownerUserId,
					actorUserId,
					savedPackage,
					summary,
					approvalUrl,
				}),
		)
		if (attempt.status === 'self_published') {
			return accepted()
		}
		if (attempt.status === 'failed') {
			// Same as packageUpdate: do not recreate a went_public ask or apply
			// a matching pin after a concurrent clear superseded the request.
			const pending = yield* legacy(
				'account-package-capability-approval.getPendingWentPublicApproval',
				() =>
					getPendingWentPublicApproval({
						env: input.env,
						ownerUserId,
						packageId: savedPackage.id,
					}),
			)
			if (!pending) {
				return packageMutationResult(
					{
						ok: false,
						error: `${attempt.error} Nothing is pending; try turning internet-visible on again.`,
						approvalUrl,
					},
					400,
				)
			}
			return packageMutationResult(
				{
					ok: false,
					error: attempt.error,
					approvalUrl,
				},
				400,
			)
		}
		if (summary.fingerprintMatchesApproval) {
			// Capability set already approved, turn internet-visible on now
			// (same as packageUpdate when the pin matches).
			const applied = yield* legacy(
				'account-package-capability-approval.applyMatchingPinInternetVisible',
				() =>
					applyMatchingPinInternetVisible({
						env: input.env,
						requestUrl: input.request.url,
						ownerUserId,
						actorUserId,
						savedPackage,
						fingerprint: summary.capabilitySet.fingerprint,
					}),
			)
			if (!applied.ok) {
				yield* audit('package.went_public.approve', 'failure', {
					error: applied.error,
				})
				return packageMutationResult(
					{ ok: false, error: applied.error, approvalUrl },
					400,
				)
			}
			yield* audit('package.went_public.approve', 'success', {})
			return accepted()
		}
		// Record the ask so the approval page offers one Approve for the
		// capability set and going public together.
		yield* legacy(
			'account-package-capability-approval.enqueueWentPublicApproval',
			() =>
				enqueueWentPublicApproval({
					env: input.env,
					ownerUserId,
					savedPackage,
					publishedCommit,
					fingerprint: summary.capabilitySet.fingerprint,
					requestedByUserId: actorUserId,
				}),
		)
		const securityAudit = yield* legacy(
			'account-package-capability-approval.loadPackageSecurityAuditNextStep',
			() =>
				loadPackageSecurityAuditNextStep({
					db: input.env.APP_DB,
					ownerUserId,
					packageId: savedPackage.id,
					packageName: savedPackage.name,
					publishedCommit,
					fingerprint: summary.capabilitySet.fingerprint,
					approvalUrl,
				}),
		)
		const blockerStep =
			attempt.status === 'blocked'
				? attempt.detail.message
				: 'Review the credentials and capabilities on the approval page. One Approve records them and makes this package internet-visible.'
		const approvalStep =
			attempt.status === 'blocked'
				? `${blockerStep} One Approve records the capability set and makes this package internet-visible.`
				: blockerStep
		return packageMutationResult(
			{
				ok: false,
				error: securityAudit
					? `${approvalStep} No security audit is recorded for this version yet; the approval page has a prompt to copy for your agent.`
					: approvalStep,
				approvalUrl,
				...(securityAudit ? { securityAudit } : {}),
				...(attempt.status === 'blocked'
					? {
							selfPublishBlocker: attempt.blocker,
							selfPublishBlockerReasons: attempt.reasons,
							selfPublishBlockerMessage: attempt.detail.message,
						}
					: {}),
			},
			400,
		)
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.gen(function* () {
				const error = Cause.squash(caughtCause)

				if (error instanceof CapabilityApprovalError) {
					return packageMutationResult(
						{ ok: false, error: error.message, approvalUrl },
						400,
					)
				}
				return yield* Effect.fail(error)
			}),
		),
	)
})
