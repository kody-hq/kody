import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as DateTime from 'effect/DateTime'
import * as Exit from 'effect/Exit'
/**
 * Applies approval bundle decisions through the per-item approval paths.
 * A denial also supersedes the request when the item is a paused publish.
 * Successful actions enqueue an audit entry and finalize any matching claim.
 */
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
	claimApprovalBundleDecision,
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
import { deriveRequestContext } from '#worker/request-context/request-context.ts'
import {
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
export const loadApprovalViewerForSlug = Effect.fn(
	'approval-bundle-decisions.loadApprovalViewerForSlug',
)(function* (input: {
	env: Env
	request: Request
	user: AuthenticatedAppUser
	orgSlug: string
}): Effect.fn.Return<ApprovalViewer | null, unknown> {
	const binding = yield* legacy(
		'approval-bundle-decisions.loadOrgBindingForSlug',
		() =>
			loadOrgBindingForSlug(
				input.env.APP_DB,
				input.user.mcpUser.userId,
				input.orgSlug,
			),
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
})

type DecisionResult =
	| { ok: true; status: 200; body: ApprovalBundleDecisionResponse }
	| {
			ok: false
			status: 400 | 404 | 409
			body: ApprovalBundleDecisionResponse
	  }

type ApproveOutcome = { ok: true } | { ok: false; error: string }

function failure(
	status: 400 | 404 | 409,
	error: string,
	item: ApprovalItemView | null,
): DecisionResult {
	return { ok: false, status, body: { ok: false, error, item } }
}

const approveItem = Effect.fn('approval-bundle-decisions.approveItem')(
	function* (input: {
		viewer: ApprovalViewer
		request: Request
		user: AuthenticatedAppUser
		ref: ApprovalItemRef
		fingerprint: string
	}): Effect.fn.Return<ApproveOutcome, unknown> {
		const { viewer, ref } = input
		const notFound = {
			ok: false as const,
			error: 'This item is not available.',
		}
		switch (ref.type) {
			case 'publish': {
				const approval = yield* legacy(
					'approval-bundle-decisions.getPackageApprovalRequestForOwner',
					() =>
						getPackageApprovalRequestForOwner(viewer.env.APP_DB, {
							id: ref.requestId,
							ownerUserId: viewer.request.org.id,
						}),
				)
				if (!approval) return notFound
				const writable = yield* loadWritableAccountSavedPackage({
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
						const result = yield* approveCredentialNeedsRequest(args)
						return result.ok ? result : { ok: false, error: result.error }
					}
					case 'went_public': {
						const result = yield* approveWentPublicRequest(args)
						return result.ok ? result : { ok: false, error: result.error }
					}
					default: {
						const exhaustive: never = approval.reason
						return yield* Effect.fail(
							new Error(`Unknown approval reason: ${String(exhaustive)}`),
						)
					}
				}
			}
			case 'capabilities': {
				const writable = yield* loadWritableAccountSavedPackage({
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
				return yield* Effect.gen(function* () {
					yield* legacy(
						'approval-bundle-decisions.approvePackageCapabilitySet',
						() =>
							approvePackageCapabilitySet({
								env: viewer.env,
								ownerUserId: writable.package.ownerUserId,
								actorUserId: writable.package.actorUserId,
								savedPackage: writable.package.savedPackage,
								requestUrl: input.request.url,
								expectedFingerprint: input.fingerprint,
								recordPin: true,
							}),
					)
					return { ok: true as const }
				}).pipe(
					Effect.catchCause((caughtCause) =>
						Effect.gen(function* () {
							const error = Cause.squash(caughtCause)

							if (error instanceof CapabilityApprovalError) {
								return { ok: false as const, error: error.message }
							}
							return yield* Effect.fail(error)
						}),
					),
				)
			}
			case 'credential-picks': {
				const personId = viewer.request.actor?.userId
				if (!personId) return notFound
				const recorded = yield* legacy(
					'approval-bundle-decisions.getRecordedCredentialProposal',
					() =>
						getRecordedCredentialProposal({
							db: viewer.env.APP_DB,
							id: ref.proposalId,
							orgId: viewer.request.org.id,
							personId,
						}),
				)
				if (!recorded) return notFound
				const scope = yield* legacy(
					'approval-bundle-decisions.loadPackageMappingScopeForRequest',
					() =>
						loadPackageMappingScopeForRequest({
							env: viewer.env,
							baseUrl: viewer.baseUrl,
							request: viewer.request,
							packageIdOrKodyId: recorded.packageId,
						}),
				)
				if (!scope) return notFound
				const outcome = yield* legacy(
					'approval-bundle-decisions.approveCredentialProposal',
					() =>
						approveCredentialProposal({
							scope,
							proposal: recorded.proposal,
							fingerprint: input.fingerprint,
							proposalId: recorded.id,
						}),
				)
				switch (outcome.status) {
					case 'approved':
						return { ok: true }
					case 'invalid':
						return {
							ok: false,
							error:
								'This proposal has errors to fix before it can be approved.',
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
						return yield* Effect.fail(
							new Error(`Unhandled approval outcome: ${String(exhaustive)}`),
						)
					}
				}
			}
			default: {
				const exhaustive: never = ref
				return yield* Effect.fail(
					new Error(`Unknown approval item: ${JSON.stringify(exhaustive)}`),
				)
			}
		}
	},
)

/** Denying a paused publish drops it; other denials leave everything as is. */
const denyItem = Effect.fn('approval-bundle-decisions.denyItem')(
	function* (input: {
		viewer: ApprovalViewer
		user: AuthenticatedAppUser
		ref: ApprovalItemRef
	}): Effect.fn.Return<ApproveOutcome, unknown> {
		const { viewer, ref } = input
		const notFound = {
			ok: false as const,
			error: 'This item is not available.',
		}
		switch (ref.type) {
			case 'publish': {
				const approval = yield* legacy(
					'approval-bundle-decisions.getPackageApprovalRequestForOwner',
					() =>
						getPackageApprovalRequestForOwner(viewer.env.APP_DB, {
							id: ref.requestId,
							ownerUserId: viewer.request.org.id,
						}),
				)
				if (!approval) return notFound
				const writable = yield* loadWritableAccountSavedPackage({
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
				const superseded = yield* legacy(
					'approval-bundle-decisions.resolvePackageApprovalRequest',
					() =>
						resolvePackageApprovalRequest(viewer.env.APP_DB, {
							id: ref.requestId,
							status: 'superseded',
							resolvedByUserId: viewer.request.actor?.userId ?? null,
						}),
				)
				return superseded
					? { ok: true }
					: {
							ok: false,
							error:
								'This publish was already approved or replaced, so there is nothing to deny.',
						}
			}
			case 'capabilities':
			case 'credential-picks':
				return { ok: true }
			default: {
				const exhaustive: never = ref
				return yield* Effect.fail(
					new Error(`Unknown approval item: ${JSON.stringify(exhaustive)}`),
				)
			}
		}
	},
)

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

const auditFailure = Effect.fn('approval-bundle-decisions.auditFailure')(
	function* (input: {
		viewer: ApprovalViewer
		bundle: ApprovalBundleRecord
		item: ApprovalItemView
		action: 'approve' | 'deny'
		error: string
	}) {
		const { viewer } = input
		yield* legacy('approval-bundle-decisions.logOrgAuditEvent', () =>
			logOrgAuditEvent({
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
			}),
		).pipe(
			Effect.catch((error: unknown) =>
				Effect.sync(() => {
					console.error('Failed to audit approval bundle failure:', {
						bundleId: input.bundle.id,
						item: input.item.key,
						error: getErrorMessage(error),
					})
				}),
			),
		)
	},
)

/**
 * Approves or denies one item in a bundle. `fingerprint` must match what the
 * person reviewed, so a change after the page loaded asks them to look again.
 */
export const decideApprovalBundleItem = Effect.fn(
	'approval-bundle-decisions.decideApprovalBundleItem',
)(function* (input: {
	viewer: ApprovalViewer
	request: Request
	user: AuthenticatedAppUser
	bundleId: string
	decision: ApprovalBundleDecisionRequest
}): Effect.fn.Return<DecisionResult, unknown> {
	const { viewer } = input
	const personId = viewer.request.actor?.userId
	if (!personId) return failure(404, 'Approval bundle not found.', null)
	const bundle = yield* legacy(
		'approval-bundle-decisions.getApprovalBundleForPerson',
		() =>
			getApprovalBundleForPerson(viewer.env.APP_DB, {
				id: input.bundleId,
				orgId: viewer.request.org.id,
				personUserId: personId,
			}),
	)
	if (!bundle) return failure(404, 'Approval bundle not found.', null)
	if (
		approvalBundleExpiresAt(bundle).getTime() <=
		(yield* Clock.currentTimeMillis)
	) {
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
	const decisions = yield* legacy(
		'approval-bundle-decisions.listApprovalBundleDecisions',
		() => listApprovalBundleDecisions(viewer.env.APP_DB, bundle.id),
	)
	const existing = decisions.get(itemKey) ?? null
	const current = yield* legacy(
		'approval-bundle-decisions.loadApprovalItemView',
		() => loadApprovalItemView(viewer, ref, existing),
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
		decidedAt: (yield* DateTime.nowAsDate).toISOString(),
	} as const
	if (
		!(yield* legacy(
			'approval-bundle-decisions.claimApprovalBundleDecision',
			() =>
				claimApprovalBundleDecision(viewer.env.APP_DB, {
					...claim,
					orgId: bundle.orgId,
				}),
		))
	) {
		const latest = yield* loadCurrentItemView(viewer, bundle.id, ref)
		return failure(
			409,
			latest.decision
				? 'This item was already decided.'
				: 'This item is being decided in another tab. Reload in a moment to see the result.',
			latest,
		)
	}
	let outcome: ApproveOutcome
	{
		const attempt2 = yield* Effect.exit(
			Effect.gen(function* () {
				return approving
					? yield* approveItem({
							viewer,
							request: input.request,
							user: input.user,
							ref,
							fingerprint: input.decision.fingerprint,
						})
					: yield* denyItem({
							viewer,
							user: input.user,
							ref,
						})
			}),
		)
		if (Exit.isFailure(attempt2)) {
			const error = Cause.squash(attempt2.cause)

			yield* legacy(
				'approval-bundle-decisions.releaseApprovalBundleDecision',
				() => releaseApprovalBundleDecision(viewer.env.APP_DB, claim),
			)
			return yield* Effect.fail(error)
		} else {
			outcome = attempt2.value
		}
	}
	if (!outcome.ok) {
		yield* legacy(
			'approval-bundle-decisions.releaseApprovalBundleDecision',
			() => releaseApprovalBundleDecision(viewer.env.APP_DB, claim),
		)
		yield* auditFailure({
			viewer,
			bundle,
			item: current,
			action: approving ? 'approve' : 'deny',
			error: outcome.error,
		})
		return failure(
			409,
			outcome.error,
			yield* legacy('approval-bundle-decisions.loadApprovalItemView', () =>
				loadApprovalItemView(viewer, ref, null),
			),
		)
	}
	const { decidedAt } = claim
	// The approve or deny already happened, so it is audited even when the
	// claim expired mid-way and another request took it over.
	const { changed: finalized } = yield* legacy(
		'approval-bundle-decisions.runAppDbBatchWithOrgAudit',
		() =>
			runAppDbBatchWithOrgAudit({
				appDb: viewer.env.APP_DB,
				audit: orgAuditWriterFromRequest(viewer.env, viewer.request),
				statements: [
					finalizeApprovalBundleDecisionStatement(
						viewer.env.APP_DB,
						claim,
						DateTime.toDate(DateTime.nowUnsafe()).toISOString(),
					),
				],
				event: {
					orgId: viewer.request.org.id,
					action: approving
						? 'approval.bundle.approve'
						: 'approval.bundle.deny',
					resourceType: 'approval_bundle',
					resourceId: bundle.id,
					details: auditDetails(bundle, current),
				},
			}),
	)
	return {
		ok: true,
		status: 200,
		body: {
			ok: true,
			item: finalized
				? yield* legacy('approval-bundle-decisions.loadApprovalItemView', () =>
						loadApprovalItemView(viewer, ref, {
							itemKey,
							decision,
							decidedByUserId: personId,
							decidedAt,
						}),
					)
				: yield* loadCurrentItemView(viewer, bundle.id, ref),
		},
	}
})

const loadCurrentItemView = Effect.fn(
	'approval-bundle-decisions.loadCurrentItemView',
)(function* (viewer: ApprovalViewer, bundleId: string, ref: ApprovalItemRef) {
	const decisions = yield* legacy(
		'approval-bundle-decisions.listApprovalBundleDecisions',
		() => listApprovalBundleDecisions(viewer.env.APP_DB, bundleId),
	)
	return yield* legacy('approval-bundle-decisions.loadApprovalItemView', () =>
		loadApprovalItemView(
			viewer,
			ref,
			decisions.get(approvalItemKey(ref)) ?? null,
		),
	)
})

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
 * Each group runs its items in order through `decideApprovalBundleItem`.
 * See `approveAllLanes` for package and dependency ordering.
 */
export const approveApprovalBundleItems = Effect.fn(
	'approval-bundle-decisions.approveApprovalBundleItems',
)(function* (input: {
	viewer: ApprovalViewer
	request: Request
	user: AuthenticatedAppUser
	bundleId: string
	items: ReadonlyArray<ApproveAllEntry>
	concurrency?: number
	onEvent?: (event: ApprovalBundleApproveAllEvent) => void
}): Effect.fn.Return<
	Array<{ item: string; result: ApprovalBundleDecisionResponse }>,
	unknown
> {
	const { viewer } = input
	const personId = viewer.request.actor?.userId
	const bundle = personId
		? yield* legacy(
				'approval-bundle-decisions.getApprovalBundleForPerson',
				() =>
					getApprovalBundleForPerson(viewer.env.APP_DB, {
						id: input.bundleId,
						orgId: viewer.request.org.id,
						personUserId: personId,
					}),
			)
		: null
	const position = new Map(
		(bundle?.items ?? []).map((ref, index) => [approvalItemKey(ref), index]),
	)
	const unique = [
		...new Map(input.items.map((entry) => [entry.item, entry])).values(),
	].sort(
		(a, b) =>
			(position.get(a.item) ?? Number.MAX_SAFE_INTEGER) -
			(position.get(b.item) ?? Number.MAX_SAFE_INTEGER),
	)
	const packageKeys = yield* Effect.forEach(
		unique,
		(entry) => approvalItemPackageKey(viewer, entry.item),
		{ concurrency: 'unbounded' },
	)
	const lanes = yield* approveAllLanes(
		viewer,
		unique.map((entry, index) => ({ entry, key: packageKeys[index]! })),
	)
	const results: Array<{
		item: string
		result: ApprovalBundleDecisionResponse
	}> = []
	const approveOne = Effect.fn('approval-bundle-decisions.approveOne')(
		function* (entry: ApproveAllEntry) {
			input.onEvent?.({ item: entry.item, phase: 'approving' })
			const result = yield* Effect.gen(function* (): Effect.gen.Return<
				ApprovalBundleDecisionResponse,
				unknown
			> {
				const decided = yield* decideApprovalBundleItem({
					viewer,
					request: input.request,
					user: input.user,
					bundleId: input.bundleId,
					decision: { action: 'approve', ...entry },
				})
				return decided.body
			}).pipe(
				Effect.catchCause((caughtCause) =>
					Effect.sync(() => {
						const error = Cause.squash(caughtCause)

						console.error('Approve all could not finish an item:', {
							bundleId: input.bundleId,
							item: entry.item,
							error: getErrorMessage(error),
						})
						return {
							ok: false as const,
							error: 'Kody could not finish this approval. Try again.',
							item: null,
						}
					}),
				),
			)
			results.push({ item: entry.item, result })
			input.onEvent?.({ item: entry.item, phase: 'done', result })
		},
	)
	const queue = [...lanes]
	const lane = Effect.fn('approval-bundle-decisions.lane')(function* () {
		for (let group = queue.shift(); group; group = queue.shift()) {
			for (const entry of group) yield* approveOne(entry)
		}
	})
	const laneCount = Math.min(
		Math.max(1, input.concurrency ?? approvalBundleApproveConcurrency),
		queue.length,
	)
	yield* Effect.all(Array.from({ length: laneCount }, lane), {
		concurrency: 'unbounded',
	})
	return results
})

/**
 * Splits Approve all into lanes that may run at the same time. Each lane holds
 * one package's items (credential picks, capabilities, publish). Packages
 * where one imports the other share a lane, dependency first, so the
 * dependent builds against the newly published dependency. When an item's
 * package cannot be read, everything runs in one lane, publishes last.
 */
const approveAllLanes = Effect.fn('approval-bundle-decisions.approveAllLanes')(
	function* (
		viewer: ApprovalViewer,
		entries: ReadonlyArray<{ entry: ApproveAllEntry; key: string | null }>,
	): Effect.fn.Return<Array<Array<ApproveAllEntry>>, unknown> {
		const rank = (entry: ApproveAllEntry) => {
			const ref = parseApprovalItemKey(entry.item)
			return ref ? samePackageOrder[ref.type] : 0
		}
		if (entries.some(({ key }) => key === null)) {
			return [
				entries.map(({ entry }) => entry).sort((a, b) => rank(a) - rank(b)),
			]
		}
		const byPackage = new Map<string, Array<ApproveAllEntry>>()
		for (const { entry, key } of entries) {
			byPackage.set(key!, [...(byPackage.get(key!) ?? []), entry])
		}
		for (const group of byPackage.values())
			group.sort((a, b) => rank(a) - rank(b))
		const packageIds = [...byPackage.keys()]
			.filter((key) => key.startsWith('package:'))
			.map((key) => key.slice('package:'.length))
		const edges = yield* legacy(
			'approval-bundle-decisions.listPackageDependencyEdges',
			() =>
				listPackageDependencyEdges(viewer.env.APP_DB, {
					ownerUserId: viewer.request.org.id,
					packageIds,
				}),
		)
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
	},
)

/** The package an item acts on; null when it could not be read. */
const approvalItemPackageKey = Effect.fn(
	'approval-bundle-decisions.approvalItemPackageKey',
)(function* (
	viewer: ApprovalViewer,
	key: string,
): Effect.fn.Return<string | null, unknown> {
	const ref = parseApprovalItemKey(key)
	if (!ref) return `item:${key}`
	if (ref.type === 'capabilities') return `package:${ref.packageId}`
	return yield* Effect.gen(function* () {
		const view = yield* legacy(
			'approval-bundle-decisions.loadApprovalItemView',
			() => loadApprovalItemView(viewer, ref, null),
		)
		return view.package ? `package:${view.package.id}` : `item:${key}`
	}).pipe(
		Effect.catchCause((caughtCause) =>
			Effect.sync(() => {
				const error = Cause.squash(caughtCause)

				console.error('Approve all could not read an item package:', {
					item: key,
					error: getErrorMessage(error),
				})
				return null
			}),
		),
	)
})
