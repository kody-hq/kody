/**
 * Applies approval bundle decisions through the per-item approval paths.
 * A denial also supersedes the request when the item is a paused publish.
 * Successful actions enqueue an audit entry and finalize any matching claim.
 */
import {
	classifyRetryableD1Error,
	runD1WithRetry,
} from '@kody-internal/shared/d1-retry.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	approveCredentialNeedsRequest,
	approveWentPublicRequest,
} from '#app/account-package-approval-requests.ts'
import { loadWritableAccountSavedPackage } from '#app/account-package-write-access.ts'
import {
	loadApprovalItemView,
	type ApprovalViewer,
} from '#worker/approval-bundles/item-views.ts'
import {
	approvalPackageIds,
	claimApprovalBundleDecision,
	type ApprovalBundleDecisionRecord,
	finalizeApprovalBundleDecisionStatement,
	getApprovalBundleForPerson,
	listApprovalBundleDecisions,
	listPackageDependencyEdges,
	releaseApprovalBundleDecision,
	type ApprovalBundleRecord,
} from '#worker/approval-bundles/repo.ts'
import { approvalBundleExpiresAt } from '#worker/approval-bundles/service.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { approveCredentialProposal } from '#worker/credentials/credential-approval.ts'
import { getRecordedCredentialProposal } from '#worker/credentials/agent-credential-proposals.ts'
import { loadPackageMappingScopeForRequest } from '#worker/credentials/package-mapping-scope-access.ts'
import {
	logOrgAuditEvent,
	orgAuditWriterFromRequest,
	runAppDbBatchWithOrgAudit,
} from '#worker/orgs/org-audit.ts'
import { loadOrgBindingForSlug } from '#worker/orgs/repo.ts'
import {
	getPackageApprovalRequestForOwner,
	resolvePackageApprovalRequest,
} from '#worker/package-capabilities/approval-requests-repo.ts'
import {
	approvePackageCapabilitySet,
	CapabilityApprovalError,
} from '#worker/package-capabilities/capability-approval-service.ts'
import {
	denyPackageAppProfileReview,
	loadPackageAppProfileReview,
} from '#worker/package-runtime/package-app-profile.ts'
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import {
	approvalOverloadedMessage,
	approvalBundleApproveConcurrency,
	approvalItemKey,
	parseApprovalItemKey,
	type ApprovalBundleApproveAllEvent,
	type ApprovalBundleDecisionRequest,
	type ApprovalBundleDecisionResponse,
	type ApprovalItemRef,
	type ApprovalItemType,
	type ApprovalItemView,
} from '#universal/approval-bundles.ts'

/** The signed-in person bound to the org named by `orgSlug`; null when not a member. */
export async function loadApprovalViewerForSlug(input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug: string
}): Promise<ApprovalViewer | null> {
	const binding = await loadOrgBindingForSlug(
		input.env.APP_DB,
		input.user.mcpUser.userId,
		input.orgSlug,
	)
	if (!binding) return null
	return {
		env: input.env,
		baseUrl: getAppBaseUrl({ env: input.env, requestUrl: input.request.url }),
		request: deriveRequestContext({
			user: input.user.mcpUser,
			source: { kind: 'session' },
			orgBinding: binding,
		}),
	}
}

type DecisionResult =
	| { ok: true; status: 200; body: ApprovalBundleDecisionResponse }
	| {
			ok: false
			status: 400 | 404 | 409
			body: ApprovalBundleDecisionResponse
	  }

type ApproveOutcome =
	| { ok: true; publishWorkflowId?: string }
	| { ok: false; error: string }

function failure(
	status: 400 | 404 | 409,
	error: string,
	item: ApprovalItemView | null,
): DecisionResult {
	return { ok: false, status, body: { ok: false, error, item } }
}

async function approveItem(input: {
	viewer: ApprovalViewer
	request: Request
	user: AuthenticatedAppUser
	ref: ApprovalItemRef
	fingerprint: string
	bundleClaim: { decidedAt: string; finish: (() => Promise<void>) | null }
}): Promise<ApproveOutcome> {
	const { viewer, ref } = input
	const notFound = { ok: false as const, error: 'This item is not available.' }
	switch (ref.type) {
		case 'publish': {
			const approval = await getPackageApprovalRequestForOwner(
				viewer.env.APP_DB,
				{ id: ref.requestId, ownerUserId: viewer.request.org.id },
			)
			if (!approval) return notFound
			const writable = await loadWritableAccountSavedPackage({
				env: viewer.env,
				user: input.user,
				packageId: approval.packageId,
				permission: 'package:publish',
			})
			if (
				!writable.ok ||
				writable.package.ownerUserId !== viewer.request.org.id
			) {
				return notFound
			}
			const args = {
				env: viewer.env,
				request: input.request,
				savedPackage: writable.package.savedPackage,
				ownerUserId: writable.package.ownerUserId,
				actorUserId: writable.package.actorUserId,
				requestId: approval.id,
			}
			switch (approval.reason) {
				case 'credential_needs_changed': {
					const result = await approveCredentialNeedsRequest(args)
					return result.ok ? result : { ok: false, error: result.error }
				}
				case 'went_public': {
					const result = await approveWentPublicRequest(args)
					return result.ok ? result : { ok: false, error: result.error }
				}
				default: {
					const exhaustive: never = approval.reason
					throw new Error(`Unknown approval reason: ${String(exhaustive)}`)
				}
			}
		}
		case 'capabilities': {
			const writable = await loadWritableAccountSavedPackage({
				env: viewer.env,
				user: input.user,
				packageId: ref.packageId,
				permission: 'package:publish',
			})
			if (
				!writable.ok ||
				writable.package.ownerUserId !== viewer.request.org.id
			) {
				return notFound
			}
			try {
				await approvePackageCapabilitySet({
					env: viewer.env,
					ownerUserId: writable.package.ownerUserId,
					actorUserId: writable.package.actorUserId,
					savedPackage: writable.package.savedPackage,
					requestUrl: input.request.url,
					expectedFingerprint: input.fingerprint,
					recordPin: true,
					// Approving an item here is never a request to go public.
					enqueueWentPublic: false,
				})
				return { ok: true }
			} catch (error) {
				if (error instanceof CapabilityApprovalError) {
					return { ok: false, error: error.message }
				}
				throw error
			}
		}
		case 'credential-picks': {
			const personId = viewer.request.actor?.userId
			if (!personId) return notFound
			const recorded = await getRecordedCredentialProposal({
				db: viewer.env.APP_DB,
				id: ref.proposalId,
				orgId: viewer.request.org.id,
				personId,
			})
			if (!recorded || recorded.approvedAt) return notFound
			const scope = await loadPackageMappingScopeForRequest({
				env: viewer.env,
				baseUrl: viewer.baseUrl,
				request: viewer.request,
				packageIdOrKodyId: recorded.packageId,
			})
			if (!scope) return notFound
			const outcome = await approveCredentialProposal({
				scope,
				proposal: recorded.proposal,
				fingerprint: input.fingerprint,
				proposalId: recorded.id,
				bundleClaim: input.bundleClaim,
			})
			switch (outcome.status) {
				case 'approved':
					return { ok: true }
				case 'invalid':
					return {
						ok: false,
						error: 'This proposal has errors to fix before it can be approved.',
					}
				case 'stale':
					return {
						ok: false,
						error:
							'Credentials or mappings changed since you reviewed this item. Review the updated changes and approve again.',
					}
				case 'conflict':
					return { ok: false, error: outcome.message }
				default: {
					const exhaustive: never = outcome
					throw new Error(`Unhandled approval outcome: ${String(exhaustive)}`)
				}
			}
		}
		default: {
			const exhaustive: never = ref
			throw new Error(`Unknown approval item: ${JSON.stringify(exhaustive)}`)
		}
	}
}

/**
 * Denying a paused publish drops it, and denying a private app's access
 * records that; other denials leave everything as is.
 */
async function denyItem(input: {
	viewer: ApprovalViewer
	user: AuthenticatedAppUser
	ref: ApprovalItemRef
}): Promise<ApproveOutcome> {
	const { viewer, ref } = input
	const notFound = { ok: false as const, error: 'This item is not available.' }
	switch (ref.type) {
		case 'publish': {
			const approval = await getPackageApprovalRequestForOwner(
				viewer.env.APP_DB,
				{ id: ref.requestId, ownerUserId: viewer.request.org.id },
			)
			if (!approval) return notFound
			const writable = await loadWritableAccountSavedPackage({
				env: viewer.env,
				user: input.user,
				packageId: approval.packageId,
				permission: 'package:publish',
			})
			if (
				!writable.ok ||
				writable.package.ownerUserId !== viewer.request.org.id
			) {
				return notFound
			}
			const superseded = await resolvePackageApprovalRequest(
				viewer.env.APP_DB,
				{
					id: ref.requestId,
					status: 'superseded',
					resolvedByUserId: viewer.request.actor?.userId ?? null,
				},
			)
			return superseded
				? { ok: true }
				: {
						ok: false,
						error:
							'This publish was already approved or replaced, so there is nothing to deny.',
					}
		}
		case 'capabilities': {
			const writable = await loadWritableAccountSavedPackage({
				env: viewer.env,
				user: input.user,
				packageId: ref.packageId,
				permission: 'package:publish',
			})
			if (
				!writable.ok ||
				writable.package.ownerUserId !== viewer.request.org.id
			) {
				return notFound
			}
			// A private app's pending access stays ungranted, and its calls that
			// need it fail with an error saying so (ADR 0104). Other denials
			// leave everything as is.
			const review = await loadPackageAppProfileReview({
				db: viewer.env.APP_DB,
				orgId: writable.package.ownerUserId,
				packageId: ref.packageId,
			})
			if (review?.status !== 'pending') return { ok: true }
			const denied = await denyPackageAppProfileReview({
				db: viewer.env.APP_DB,
				orgId: writable.package.ownerUserId,
				packageId: ref.packageId,
				commit: review.commit,
			})
			return denied
				? { ok: true }
				: {
						ok: false,
						error:
							'This app access was already decided or replaced by a newer publish. Review it again.',
					}
		}
		case 'credential-picks':
			return { ok: true }
		default: {
			const exhaustive: never = ref
			throw new Error(`Unknown approval item: ${JSON.stringify(exhaustive)}`)
		}
	}
}

function auditDetails(
	bundle: ApprovalBundleRecord,
	item: ApprovalItemView,
	extra: Record<string, unknown> = {},
) {
	return {
		bundleId: bundle.id,
		item: item.key,
		type: item.type,
		packageId: item.package?.id ?? null,
		packageKodyId: item.package?.kodyId ?? null,
		fingerprint: item.fingerprint,
		...extra,
	}
}

async function auditFailure(input: {
	viewer: ApprovalViewer
	bundle: ApprovalBundleRecord
	item: ApprovalItemView
	action: 'approve' | 'deny'
	error: string
}) {
	const { viewer } = input
	await logOrgAuditEvent({
		env: viewer.env,
		orgId: viewer.request.org.id,
		action: `approval.bundle.${input.action}`,
		result: 'failure',
		actorUserId: viewer.request.actor?.userId ?? null,
		actorUsername: viewer.request.actor?.username ?? null,
		credentialKind: viewer.request.credential.kind,
		credentialId: viewer.request.credential.id,
		resourceType: 'approval_bundle',
		resourceId: input.bundle.id,
		details: auditDetails(input.bundle, input.item, { error: input.error }),
	}).catch((error: unknown) => {
		console.error('Failed to audit approval bundle failure:', {
			bundleId: input.bundle.id,
			item: input.item.key,
			error: getErrorMessage(error),
		})
	})
}

function isOverload(error: unknown) {
	return classifyRetryableD1Error(error) === 'overloaded'
}

// One retry budget for the request, including the setup reads. A peer
// already in flight shares the same pause instead of starting another timer.
class ApprovalBackoff {
	private attempts = 0
	private pause: Promise<void> | null = null
	exhausted = false
	reduced = false

	async pauseForOverload() {
		this.reduced = true
		if (!this.pause) {
			if (this.attempts >= 4) {
				this.exhausted = true
				return
			}
			const delay = 750 * 2 ** this.attempts
			this.attempts += 1
			this.pause = new Promise<void>((resolve) =>
				setTimeout(resolve, delay),
			).finally(() => {
				this.pause = null
			})
		}
		await this.pause
	}

	async retry<T>(operation: () => Promise<T>): Promise<T> {
		for (;;) {
			if (this.pause) await this.pause
			try {
				return await operation()
			} catch (error) {
				if (!isOverload(error)) throw error
				await this.pauseForOverload()
				if (this.exhausted) throw error
			}
		}
	}
}

type DecisionInput = {
	viewer: ApprovalViewer
	request: Request
	user: AuthenticatedAppUser
	bundleId: string
	decision: ApprovalBundleDecisionRequest
}

async function loadDecisionContext(viewer: ApprovalViewer, bundleId: string) {
	const personId = viewer.request.actor?.userId
	if (!personId) return null
	const db = viewer.env.APP_DB
	const bundle = await getApprovalBundleForPerson(db, {
		id: bundleId,
		orgId: viewer.request.org.id,
		personUserId: personId,
	})
	if (!bundle) return null
	const decisions = await listApprovalBundleDecisions(db, bundle.id)
	return { bundle, decisions }
}

type DecisionContext = {
	bundle: ApprovalBundleRecord
	decisions: Map<string, ApprovalBundleDecisionRecord>
}

export async function decideApprovalBundleItem(
	input: DecisionInput,
): Promise<DecisionResult> {
	const backoff = new ApprovalBackoff()
	const context = await backoff.retry(() =>
		loadDecisionContext(input.viewer, input.bundleId),
	)
	return decideItem(input, context, backoff)
}

async function decideItem(
	input: DecisionInput,
	context: DecisionContext | null,
	backoff: ApprovalBackoff,
): Promise<DecisionResult> {
	const { viewer } = input
	if (!context) return failure(404, 'Approval bundle not found.', null)
	const { bundle } = context
	const expired = () => approvalBundleExpiresAt(bundle).getTime() <= Date.now()
	if (expired()) {
		return failure(
			409,
			'This approval bundle expired. Ask your agent for a new one.',
			null,
		)
	}
	const ref = parseApprovalItemKey(input.decision.item)
	if (
		!ref ||
		!bundle.items.some(
			(entry) => approvalItemKey(entry) === input.decision.item,
		)
	) {
		return failure(404, 'That item is not in this bundle.', null)
	}
	const itemKey = approvalItemKey(ref)
	const personId = bundle.personUserId
	const existing = context.decisions.get(itemKey) ?? null
	const current = await backoff.retry(() =>
		loadApprovalItemView(viewer, ref, existing),
	)
	if (existing) {
		return failure(409, 'This item was already decided.', current)
	}
	const approving = input.decision.action === 'approve'
	if (approving ? !current.canApprove : !current.canDeny) {
		return failure(
			409,
			current.statusMessage ??
				(approving
					? 'This item cannot be approved right now.'
					: 'This item cannot be denied right now.'),
			current,
		)
	}
	if (current.fingerprint !== input.decision.fingerprint) {
		return failure(
			409,
			'This item changed since the page loaded. Review the updated item and decide again.',
			current,
		)
	}
	const decision = approving ? 'approved' : 'denied'
	const claim = {
		bundleId: bundle.id,
		itemKey,
		decision,
		decidedByUserId: personId,
		// The timestamp also identifies this lease. Distinguish two tabs
		// claiming the same item in the same millisecond on a lost response.
		decidedAt: new Date()
			.toISOString()
			.replace('Z', crypto.getRandomValues(new Uint32Array(2)).join('') + 'Z'),
	} as const
	const db = viewer.env.APP_DB
	// Cleanup is conditional on this exact unfinalized lease and gets its
	// own retry budget even if the batch has exhausted its retries.
	const release = () =>
		runD1WithRetry(() => releaseApprovalBundleDecision(db, claim), {
			onRetry: () => {
				backoff.reduced = true
			},
		})
	let claimed = false
	try {
		claimed = await backoff.retry(() =>
			claimApprovalBundleDecision(db, { ...claim, orgId: bundle.orgId }),
		)
	} catch (error) {
		await release()
		throw error
	}
	if (!claimed) {
		const latest = await backoff.retry(() =>
			loadCurrentItemView(viewer, bundle.id, ref),
		)
		return failure(
			409,
			latest.decision
				? 'This item was already decided.'
				: 'This item is being decided in another tab. Reload in a moment to see the result.',
			latest,
		)
	}
	const bundleClaim = {
		decidedAt: claim.decidedAt,
		finish: null as (() => Promise<void>) | null,
	}
	let outcome: ApproveOutcome
	try {
		const act = async (): Promise<ApproveOutcome> => {
			if (expired())
				return {
					ok: false,
					error: 'This approval bundle expired. Ask your agent for a new one.',
				}
			return approving
				? await approveItem({
						bundleClaim,
						viewer,
						request: input.request,
						user: input.user,
						ref,
						fingerprint: input.decision.fingerprint,
					})
				: await denyItem({
						viewer,
						user: input.user,
						ref,
					})
		}
		if (approving && ref.type === 'credential-picks') {
			// The proposal marker and mappings commit atomically. After an
			// ambiguous write read the marker before any new approval attempt.
			let attempted = false
			outcome = await backoff.retry(async () => {
				if (attempted) {
					const recorded = await getRecordedCredentialProposal({
						db,
						id: ref.proposalId,
						orgId: bundle.orgId,
						personId,
					})
					if (recorded?.approvedAt === claim.decidedAt) {
						await bundleClaim.finish?.()
						return { ok: true } as const
					}
					bundleClaim.finish = null
				}
				attempted = true
				return act()
			})
		} else {
			// Publish, capability and denial actions can have external effects.
			// Never replay them on a lost response.
			outcome = await act()
		}
	} catch (error) {
		await release()
		throw error
	}
	if (!outcome.ok) {
		await release()
		await auditFailure({
			viewer,
			bundle,
			item: current,
			action: approving ? 'approve' : 'deny',
			error: outcome.error,
		})
		return failure(
			409,
			outcome.error,
			await backoff.retry(() => loadApprovalItemView(viewer, ref, null)),
		)
	}
	const { decidedAt } = claim
	// The approve or deny already happened, so it is audited even when the
	// claim expired mid-way and another request took it over.
	let finalizing = false
	const { changed: finalized } = await backoff.retry(async () => {
		const retry = finalizing
		finalizing = true
		return runAppDbBatchWithOrgAudit({
			onlyIfChanged: retry,
			appDb: viewer.env.APP_DB,
			audit: orgAuditWriterFromRequest(viewer.env, viewer.request),
			statements: [
				finalizeApprovalBundleDecisionStatement(
					viewer.env.APP_DB,
					claim,
					new Date().toISOString(),
				),
			],
			event: {
				orgId: viewer.request.org.id,
				action: approving ? 'approval.bundle.approve' : 'approval.bundle.deny',
				resourceType: 'approval_bundle',
				resourceId: bundle.id,
				details: auditDetails(bundle, current),
			},
		})
	})
	return {
		ok: true,
		status: 200,
		body: {
			ok: true,
			...(outcome.publishWorkflowId
				? { publishWorkflowId: outcome.publishWorkflowId }
				: {}),
			item:
				finalized && ref.type === 'credential-picks'
					? {
							...current,
							decision: { decision, decidedAt },
							status: decision,
							statusMessage: null,
							canApprove: false,
							canDeny: false,
						}
					: finalized
						? await backoff.retry(() =>
								loadApprovalItemView(viewer, ref, {
									itemKey,
									decision,
									decidedByUserId: personId,
									decidedAt,
								}),
							)
						: await backoff.retry(() =>
								loadCurrentItemView(viewer, bundle.id, ref),
							),
		},
	}
}

async function loadCurrentItemView(
	viewer: ApprovalViewer,
	bundleId: string,
	ref: ApprovalItemRef,
) {
	const decisions = await listApprovalBundleDecisions(
		viewer.env.APP_DB,
		bundleId,
	)
	return loadApprovalItemView(
		viewer,
		ref,
		decisions.get(approvalItemKey(ref)) ?? null,
	)
}

type ApproveAllEntry = { item: string; fingerprint: string }

/**
 * A paused publish moves the published version, which changes what the
 * package's other items pin (its capability set, its credential picks), so
 * those go first and the publish last.
 */
const samePackageOrder: Record<ApprovalItemType, number> = {
	'credential-picks': 0,
	capabilities: 1,
	publish: 2,
}

/**
 * Approves items in bounded groups and reports each item's progress.
 *
 * Each round takes one item per active group and shares a retry budget across
 * the batch. See `approveAllLanes` for package and dependency ordering.
 */
export async function approveApprovalBundleItems(input: {
	viewer: ApprovalViewer
	request: Request
	user: AuthenticatedAppUser
	bundleId: string
	items: ReadonlyArray<ApproveAllEntry>
	concurrency?: number
	onEvent?: (event: ApprovalBundleApproveAllEvent) => void
}): Promise<Array<{ item: string; result: ApprovalBundleDecisionResponse }>> {
	const { viewer } = input
	const backoff = new ApprovalBackoff()
	const results: Array<{
		item: string
		result: ApprovalBundleDecisionResponse
	}> = []
	function finish(item: string, result: ApprovalBundleDecisionResponse) {
		results.push({ item, result })
		input.onEvent?.({ item, phase: 'done', result })
	}
	const overloaded = {
		ok: false,
		error: approvalOverloadedMessage,
		item: null,
	} as const
	const requested = new Map(input.items.map((entry) => [entry.item, entry]))
	let context: DecisionContext | null
	let lanes: Array<Array<ApproveAllEntry>>
	try {
		context = await backoff.retry(() =>
			loadDecisionContext(viewer, input.bundleId),
		)
		const bundle = context?.bundle
		const position = new Map(
			(bundle?.items ?? []).map((ref, index) => [approvalItemKey(ref), index]),
		)
		const unique = [...requested.values()].sort(
			(a, b) =>
				(position.get(a.item) ?? Infinity) - (position.get(b.item) ?? Infinity),
		)
		const ids = bundle
			? await backoff.retry(() => approvalPackageIds(viewer.env.APP_DB, bundle))
			: new Map<string, string>()
		lanes = await backoff.retry(() =>
			approveAllLanes(
				viewer,
				unique.map((entry) => {
					const ref = parseApprovalItemKey(entry.item)
					const id =
						ref?.type === 'capabilities' ? ref.packageId : ids.get(entry.item)
					return { entry, key: id ? 'package:' + id : 'item:' + entry.item }
				}),
			),
		)
	} catch (error) {
		if (!isOverload(error)) throw error
		for (const item of requested.keys()) finish(item, overloaded)
		return results
	}
	const approveOne = async (entry: ApproveAllEntry) => {
		input.onEvent?.({ item: entry.item, phase: 'approving' })
		let result: ApprovalBundleDecisionResponse
		try {
			const decided = await decideItem(
				{
					viewer,
					request: input.request,
					user: input.user,
					bundleId: input.bundleId,
					decision: { ...entry, action: 'approve' },
				},
				context,
				backoff,
			)
			result = decided.body
		} catch (error) {
			if (isOverload(error)) {
				// A non-replayable action can fail before spending any retry budget.
				await backoff.pauseForOverload()
				result = overloaded
			} else {
				console.error('Approve all could not finish an item:', {
					error: getErrorMessage(error),
				})
				result = {
					ok: false,
					error: 'Kody could not finish this approval. Try again.',
					item: null,
				}
			}
		}
		finish(entry.item, result)
	}
	// A round never starts while a peer is backing off. Once overloaded,
	// drain the remaining lanes serially, preserving dependency order.
	const concurrency =
		input.concurrency === 1 ? 1 : approvalBundleApproveConcurrency
	while (lanes.length) {
		if (backoff.exhausted) {
			for (const group of lanes)
				for (const entry of group) finish(entry.item, overloaded)
			break
		}
		const round = lanes.slice(0, backoff.reduced ? 1 : concurrency)
		await Promise.all(round.map((group) => approveOne(group.shift()!)))
		lanes = lanes.filter((group) => group.length > 0)
	}
	return results
}

/**
 * Splits Approve all into lanes that may run at the same time. Each lane holds
 * one package's items (credential picks, capabilities, publish). Packages
 * where one imports the other share a lane, dependency first, so the
 * dependent builds against the newly published dependency.
 */
async function approveAllLanes(
	viewer: ApprovalViewer,
	entries: ReadonlyArray<{ entry: ApproveAllEntry; key: string }>,
): Promise<Array<Array<ApproveAllEntry>>> {
	const rank = (entry: ApproveAllEntry) => {
		const ref = parseApprovalItemKey(entry.item)
		return ref ? samePackageOrder[ref.type] : 0
	}
	const byPackage = new Map<string, Array<ApproveAllEntry>>()
	for (const { entry, key } of entries) {
		byPackage.set(key, [...(byPackage.get(key) ?? []), entry])
	}
	for (const group of byPackage.values())
		group.sort((a, b) => rank(a) - rank(b))
	const packageIds = [...byPackage.keys()]
		.filter((key) => key.startsWith('package:'))
		.map((key) => key.slice('package:'.length))
	const edges = await listPackageDependencyEdges(viewer.env.APP_DB, {
		ownerUserId: viewer.request.org.id,
		packageIds,
	})
	const lane = new Map<string, string>(
		[...byPackage.keys()].map((key) => [key, key]),
	)
	const root = (key: string): string => {
		const parent = lane.get(key)!
		return parent === key ? key : root(parent)
	}
	for (const { dependent, dependency } of edges) {
		lane.set(root(`package:${dependent}`), root(`package:${dependency}`))
	}
	const dependsOn = new Map<string, Set<string>>()
	for (const { dependent, dependency } of edges) {
		const key = `package:${dependent}`
		dependsOn.set(
			key,
			(dependsOn.get(key) ?? new Set()).add(`package:${dependency}`),
		)
	}
	const lanes = new Map<string, Array<string>>()
	for (const key of byPackage.keys()) {
		const id = root(key)
		lanes.set(id, [...(lanes.get(id) ?? []), key])
	}
	return [...lanes.values()].map((keys) => {
		const ordered: Array<string> = []
		const visit = (key: string, path: Set<string>) => {
			if (ordered.includes(key) || path.has(key)) return
			path.add(key)
			for (const dependency of dependsOn.get(key) ?? []) {
				if (keys.includes(dependency)) visit(dependency, path)
			}
			path.delete(key)
			ordered.push(key)
		}
		for (const key of keys) visit(key, new Set())
		return ordered.flatMap((key) => byPackage.get(key)!)
	})
}
