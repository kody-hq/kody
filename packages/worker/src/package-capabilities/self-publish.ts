/**
 * Self-publish (issue #3822): an agent's request to make a package
 * internet-visible is approved without the owner's click when the resolved
 * capability set is empty (nothing for the owner to approve), nothing in the
 * package's resolved dependency tree declares a credential or any other
 * capability, and a security audit with verdict `pass` is recorded for the
 * package's current published commit and capability fingerprint. It is tried
 * when `packageUpdate` or the settings toggle turns internet-visible on, and
 * again when `packageSecurityAuditRecord` records a pass while a `went_public`
 * request is pending. The credential door refuses every credential to a
 * self-published package (`assertSelfPublishedPackageResolvesNothing`), which
 * covers the by-name helpers credential-need enforcement does not reach — so
 * self-publish does not wait on that flag.
 */
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import * as Effect from 'effect/Effect'
import {
	AuthorizationError,
	authorizePackageWrite,
} from '#worker/authorization/authorize.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { approveWentPublicRequest } from '#app/account-package-approval-requests.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { isPackageCredentialSuppliersEnabled } from '#worker/credentials/credential-suppliers-flag.ts'
import { logOrgAuditEvent } from '#worker/orgs/org-audit.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import { loadPublishedEntityManifest } from '#worker/repo/published-source.ts'
import {
	approvePackageCapabilitySet,
	type CapabilityApprovalSummary,
} from './capability-approval-service.ts'
import {
	enqueueWentPublicApproval,
	getPendingWentPublicApproval,
	isSelfPublishRequest,
	setSelfPublishMark,
} from './went-public-approval.ts'
import { loadCurrentPackageSecurityAudit } from './security-audit-state.ts'
import {
	findPublishedPackageStorageMatches,
	type PackageStorageMatch,
} from './package-storage-use.ts'
import {
	buildSelfPublishBlockerDetail,
	credentialAndStorageReasonsFromEntries,
	declaresAny,
	selfPublishCapabilityManifestFields,
	type SelfPublishBlocker,
	type SelfPublishBlockerDetail,
	type SelfPublishBlockerReason,
	type SelfPublishCapabilityManifestField,
} from './self-publish-blocker-detail.ts'

export const selfPublishAuditAction = 'package.went_public.self_publish'

export type {
	SelfPublishBlocker,
	SelfPublishBlockerDetail,
	SelfPublishBlockerReason,
} from './self-publish-blocker-detail.ts'

export type SelfPublishEligibility =
	| { eligible: true }
	| {
			eligible: false
			blocker: SelfPublishBlocker
			reasons: Array<SelfPublishBlockerReason>
	  }

function slotDescription(slot: unknown) {
	if (typeof slot !== 'object' || slot === null) return ''
	const description = (slot as { description?: unknown }).description
	return typeof description === 'string' ? description : ''
}

type TreePackageResult =
	| { blocker: null }
	| {
			blocker: SelfPublishBlocker
			reasons: Array<SelfPublishBlockerReason>
	  }

const evaluateTreePackage = Effect.fn(
	'package-capabilities.self-publish.evaluateTreePackage',
)(function* (
	env: Env,
	sourceId: string,
	pinnedCommit: string,
	/**
	 * Shared memo key for the package-credential-suppliers flag across the
	 * dependency tree (KODY-BT). The flag is per org; without this each
	 * package re-runs owner lookup + feature-flag reads.
	 */
	flagMemo: object,
) {
	const source = yield* legacy('entity-sources.getEntitySourceById', () =>
		getEntitySourceById(env.APP_DB, sourceId),
	)
	if (!source?.published_commit) {
		return {
			blocker: 'unpublished',
			reasons: [{ kind: 'unpublished', sourceId }],
		} as TreePackageResult
	}
	// Only the published version is read, so it has to be the one serving pins.
	if (source.published_commit !== pinnedCommit) {
		return {
			blocker: 'stale_dependencies',
			reasons: [
				{
					kind: 'stale_dependencies',
					sourceId,
					pinnedCommit,
					livePublishedCommit: source.published_commit,
				},
			],
		} as TreePackageResult
	}
	const { manifest } = yield* legacy(
		'published-source.loadPublishedEntityManifest',
		() =>
			loadPublishedEntityManifest({
				env,
				userId: source.user_id,
				sourceId,
				source,
			}),
	)
	const kody = manifest.kody
	if (
		declaresAny(kody.credentials) ||
		declaresAny(kody.invalidCredentialSlots)
	) {
		const declared = Object.entries(
			(kody.credentials ?? {}) as Record<string, unknown>,
		)
		const slots = declared.map(([, slot]) => slot)
		const needs = [
			...declared.map(([key, slot]) => ({
				key,
				description: slotDescription(slot),
			})),
			...Object.keys(kody.invalidCredentialSlots ?? {}).map((key) => ({
				key,
				description: '',
			})),
		]
		// With the flag off, `supplier` is ignored and nothing is visitor-supplied.
		const suppliersEnabled = yield* legacy(
			'credentials.isPackageCredentialSuppliersEnabled',
			() =>
				isPackageCredentialSuppliersEnabled({
					db: env.APP_DB,
					orgId: source.user_id,
					request: flagMemo,
				}),
		)
		const executorNeedCount = suppliersEnabled
			? slots.filter(
					(slot) =>
						typeof slot === 'object' &&
						slot !== null &&
						(slot as { supplier?: unknown }).supplier === 'executor',
				).length
			: 0
		return {
			blocker: 'declares_credentials',
			reasons: [
				{
					kind: 'credential_needs',
					sourceId,
					needCount: Math.max(1, slots.length),
					...(executorNeedCount > 0 ? { executorNeedCount } : {}),
					needs,
				},
			],
		} as TreePackageResult
	}
	const declaredFields = selfPublishCapabilityManifestFields.filter((field) =>
		declaresAny(kody[field]),
	)
	if (declaredFields.length > 0) {
		return {
			blocker: 'declares_capabilities',
			reasons: declaredFields.map((field) => ({
				kind: 'manifest_field' as const,
				field: field as SelfPublishCapabilityManifestField,
				sourceId,
			})),
		} as TreePackageResult
	}
	const needs = yield* legacy('credentials.loadPublishedCredentialNeeds', () =>
		loadPublishedCredentialNeeds({
			env,
			userId: source.user_id,
			sourceId,
			fresh: true,
			request: flagMemo,
		}),
	)
	if (needs.length > 0) {
		const executorNeedCount = needs.filter(
			(need) => need.supplier === 'executor',
		).length
		return {
			blocker: 'declares_credentials',
			reasons: [
				{
					kind: 'credential_needs',
					sourceId,
					needCount: needs.length,
					...(executorNeedCount > 0 ? { executorNeedCount } : {}),
					needs: needs.map((need) => ({
						key: need.key,
						description: need.description ?? '',
					})),
				},
			],
		} as TreePackageResult
	}
	return { blocker: null } as TreePackageResult
})

const storageMatchesForEntries = Effect.fn(
	'package-capabilities.self-publish.storageMatchesForEntries',
)(function* (input: {
	env: Env
	savedPackage: SavedPackageRecord
	summary: CapabilityApprovalSummary
}) {
	const byPackageId = new Map<string, Array<PackageStorageMatch> | 'assumed'>()
	const storageEntries = input.summary.capabilitySet.entries.filter(
		(entry) => entry.kind === 'storage' && entry.storageId,
	)
	if (storageEntries.length === 0) return byPackageId

	const rootSourceId = input.savedPackage.sourceId
	const publishedCommit = input.summary.publishedCommit
	if (!publishedCommit) return byPackageId

	// Root package storage is the common case (slide decks, static apps).
	const rootMatches = yield* findPublishedPackageStorageMatches({
		env: input.env,
		sourceId: rootSourceId,
		publishedCommit,
	})
	byPackageId.set(input.savedPackage.id, rootMatches)

	for (const dependency of input.summary.dependencySnapshot?.dependencies ??
		[]) {
		if (!dependency.packageId || !dependency.sourceId) continue
		if (byPackageId.has(dependency.packageId)) continue
		if (
			!storageEntries.some((entry) => entry.storageId === dependency.packageId)
		) {
			continue
		}
		byPackageId.set(
			dependency.packageId,
			yield* findPublishedPackageStorageMatches({
				env: input.env,
				sourceId: dependency.sourceId,
				publishedCommit: dependency.publishedCommit,
			}),
		)
	}
	return byPackageId
})

/**
 * Whether going internet-visible may skip the owner's Approve: the capability
 * set the owner would see is empty, the package and every package in its
 * resolved dependency tree are published and declare no credential and no
 * capability, and the current published commit + fingerprint has a passing
 * security audit.
 */
export const evaluateSelfPublish = Effect.fn(
	'package-capabilities.self-publish.evaluateSelfPublish',
)(function* (input: {
	env: Env
	savedPackage: SavedPackageRecord
	summary: CapabilityApprovalSummary
}) {
	if (!input.summary.publishedCommit) {
		return {
			eligible: false,
			blocker: 'unpublished',
			reasons: [{ kind: 'unpublished', sourceId: input.savedPackage.sourceId }],
		} as SelfPublishEligibility
	}
	// The approval page lists these entries. Anything here is something for
	// the owner to approve (credentials, hosts, or storage); agents must not.
	const entries = input.summary.capabilitySet.entries
	if (entries.length > 0) {
		const storageMatches = yield* storageMatchesForEntries(input)
		const fromEntries = credentialAndStorageReasonsFromEntries(
			entries,
			storageMatches,
		)
		return {
			eligible: false,
			blocker: fromEntries?.blocker ?? 'declares_capabilities',
			reasons: fromEntries?.reasons ?? [],
		} as SelfPublishEligibility
	}
	const pinned = new Map([
		[input.savedPackage.sourceId, input.summary.publishedCommit],
		...(input.summary.dependencySnapshot?.dependencies ?? []).map(
			(dependency) =>
				[dependency.sourceId, dependency.publishedCommit] as const,
		),
	])
	// One memo object for the whole tree so same-org packages share one
	// package-credential-suppliers evaluation (KODY-BT).
	const flagMemo = {}
	for (const [sourceId, commit] of pinned) {
		const result = yield* evaluateTreePackage(
			input.env,
			sourceId,
			commit,
			flagMemo,
		)
		if (result.blocker) {
			return {
				eligible: false,
				blocker: result.blocker,
				reasons: result.reasons,
			} as SelfPublishEligibility
		}
	}
	const audit = yield* loadCurrentPackageSecurityAudit(input.env.APP_DB, {
		ownerUserId: input.savedPackage.userId,
		packageId: input.savedPackage.id,
		publishedCommit: input.summary.publishedCommit,
		fingerprint: input.summary.capabilitySet.fingerprint,
	})
	if (!audit) {
		return {
			eligible: false,
			blocker: 'not_audited',
			reasons: [{ kind: 'not_audited' }],
		} as SelfPublishEligibility
	}
	if (audit.verdict !== 'pass') {
		return {
			eligible: false,
			blocker: 'audit_concerns',
			reasons: [{ kind: 'audit_concerns' }],
		} as SelfPublishEligibility
	}
	return { eligible: true } as SelfPublishEligibility
})

/**
 * Explain why self-publish does not apply for this summary, without attempting
 * to publish. Used by the approval page and agent responses.
 */
export const explainSelfPublishBlocker = Effect.fn(
	'package-capabilities.self-publish.explainSelfPublishBlocker',
)(function* (input: {
	env: Env
	savedPackage: SavedPackageRecord
	summary: CapabilityApprovalSummary
	approvalUrl?: string
}) {
	const eligibility = yield* evaluateSelfPublish(input)
	if (eligibility.eligible) return null
	return buildSelfPublishBlockerDetail({
		blocker: eligibility.blocker,
		reasons: eligibility.reasons,
		approvalUrl: input.approvalUrl,
	})
})

export type SelfPublishResult = { ok: true } | { ok: false; error: string }

/**
 * Makes an eligible package internet-visible: records the capability pin and
 * a `went_public` request marked self-publish, approves that request through
 * the owner's own approval code, and audits the decision once. Call only
 * after {@link evaluateSelfPublish} returned eligible for this summary.
 */
export const selfPublishPackage = Effect.fn(
	'package-capabilities.self-publish.selfPublishPackage',
)(function* (input: {
	env: Env
	request: RequestContext
	requestUrl: string
	ownerUserId: OwnerId
	actorUserId: string
	savedPackage: SavedPackageRecord
	summary: CapabilityApprovalSummary
	/**
	 * The pending `went_public` request the caller saw. Only that request is
	 * marked and approved; none is enqueued, so a request the owner withdrew
	 * meanwhile is never replaced.
	 */
	pendingRequestId?: string
}) {
	const { env, savedPackage } = input
	const fingerprint = input.summary.capabilitySet.fingerprint
	const audit = (
		result: 'success' | 'failure',
		details: Record<string, unknown>,
	) =>
		legacy('org-audit.logOrgAuditEvent', () =>
			logOrgAuditEvent({
				env,
				orgId: input.ownerUserId,
				action: selfPublishAuditAction,
				result,
				actorUserId: input.request.actor?.userId ?? input.actorUserId,
				actorUsername: input.request.actor?.username ?? null,
				credentialKind: input.request.credential.kind,
				credentialId: input.request.credential.id,
				resourceType: 'package',
				resourceId: savedPackage.id,
				details: {
					packageId: savedPackage.id,
					kodyId: savedPackage.kodyId,
					fingerprint,
					publishedCommit: input.summary.publishedCommit,
					...details,
				},
			}),
		).pipe(
			Effect.catch((error: unknown) =>
				Effect.sync(() => {
					console.error('Failed to audit self-publish:', {
						packageId: savedPackage.id,
						error: getErrorMessage(error),
					})
				}),
			),
		)
	const approved = yield* approvePackageCapabilitySet({
		env,
		ownerUserId: input.ownerUserId,
		actorUserId: input.actorUserId,
		savedPackage,
		requestUrl: input.requestUrl,
		expectedFingerprint: fingerprint,
		enqueueWentPublic: false,
	})
	// The audit vouches for one commit. A publish since evaluation keeps the
	// fingerprint but not the audit; binding the request's base commit to the
	// audited one makes the approval refuse once the live commit moves.
	if (approved.approval.publishedCommit !== input.summary.publishedCommit) {
		const error =
			'The package was published again since its security audit, so it was left for the owner. Audit the new version, then try again.'
		yield* audit('failure', {
			approvalId: approved.approval.id,
			pinnedCommit: approved.approval.publishedCommit,
			error,
		})
		return { ok: false, error } as SelfPublishResult
	}
	// Enqueue reuses a pending owner-path request for the same commit, so the
	// one pending request (or the caller's) is marked in place, and unmarked
	// again on any failure: it stays pending for the owner either way, and an
	// owner Approve never reads as self-publish.
	let requestId = input.pendingRequestId
	let marked = false
	if (!requestId) {
		const enqueued = yield* enqueueWentPublicApproval({
			env,
			ownerUserId: input.ownerUserId,
			savedPackage,
			publishedCommit: approved.approval.publishedCommit,
			fingerprint,
			requestedByUserId: input.actorUserId,
			selfPublish: true,
		})
		requestId = enqueued.id
		marked = isSelfPublishRequest(enqueued)
	}
	if (!marked && !(yield* setSelfPublishMark(env, requestId, true))) {
		const error =
			'The request to make this package internet-visible was resolved meanwhile, so nothing was approved.'
		yield* audit('failure', { requestId, error })
		return { ok: false, error } as SelfPublishResult
	}
	const resolvedRequestId = requestId
	const result = yield* legacy(
		'account-package-approval-requests.approveWentPublicRequest',
		() =>
			approveWentPublicRequest({
				env,
				request: new Request(input.requestUrl),
				savedPackage,
				ownerUserId: input.ownerUserId,
				actorUserId: input.actorUserId,
				requestId: resolvedRequestId,
			}),
	).pipe(
		Effect.tapError(() => setSelfPublishMark(env, resolvedRequestId, false)),
	)
	if (!result.ok) yield* setSelfPublishMark(env, resolvedRequestId, false)
	yield* audit(
		result.ok ? 'success' : 'failure',
		result.ok
			? { requestId: resolvedRequestId, approvalId: approved.approval.id }
			: { requestId: resolvedRequestId, error: result.error },
	)
	return (
		result.ok ? { ok: true } : { ok: false, error: result.error }
	) as SelfPublishResult
})

/** Self-publish approves for the owner, so it takes publish permission. */
const mayPublishPackage = Effect.fn(
	'package-capabilities.self-publish.mayPublishPackage',
)(function* (
	ctx: { env: Env; request: RequestContext | null },
	pkg: SavedPackageRecord,
) {
	return yield* legacy('authorization.authorizePackageWrite', () =>
		authorizePackageWrite(
			ctx,
			{ id: pkg.id, userId: pkg.userId, label: pkg.name },
			'package:publish',
		),
	).pipe(
		Effect.as(true),
		Effect.catch((error) =>
			error instanceof AuthorizationError
				? Effect.succeed(false)
				: Effect.fail(error),
		),
	)
})

/**
 * When the owner already approved the current capability set, refresh the pin
 * and approve went_public so internet-visible turns on without another Approve
 * click. Used by packageUpdate and the settings toggle.
 */
export const applyMatchingPinInternetVisible = Effect.fn(
	'package-capabilities.self-publish.applyMatchingPinInternetVisible',
)(function* (input: {
	env: Env
	requestUrl: string
	ownerUserId: OwnerId
	actorUserId: string
	savedPackage: SavedPackageRecord
	fingerprint: string
}) {
	const pinned = yield* approvePackageCapabilitySet({
		env: input.env,
		ownerUserId: input.ownerUserId,
		actorUserId: input.actorUserId,
		savedPackage: input.savedPackage,
		requestUrl: input.requestUrl,
		expectedFingerprint: input.fingerprint,
	})
	const requestId =
		pinned.wentPublicRequest?.id ??
		(yield* getPendingWentPublicApproval({
			env: input.env,
			ownerUserId: input.ownerUserId,
			packageId: input.savedPackage.id,
		}))?.id
	if (!requestId) {
		return {
			ok: false,
			error:
				'Could not record the request to make this package internet-visible.',
		} as SelfPublishResult
	}
	const applied = yield* legacy(
		'account-package-approval-requests.approveWentPublicRequest',
		() =>
			approveWentPublicRequest({
				env: input.env,
				request: new Request(input.requestUrl),
				savedPackage: input.savedPackage,
				ownerUserId: input.ownerUserId,
				actorUserId: input.actorUserId,
				requestId,
			}),
	)
	return (
		applied.ok ? { ok: true } : { ok: false, error: applied.error }
	) as SelfPublishResult
})

export type SelfPublishAttempt =
	| { status: 'self_published' }
	| {
			status: 'blocked'
			blocker: SelfPublishBlocker
			reasons: Array<SelfPublishBlockerReason>
			detail: SelfPublishBlockerDetail
	  }
	| { status: 'failed'; error: string }

/**
 * Evaluates and, when eligible and the caller may publish the package,
 * self-publishes it. Nothing is written when it is blocked.
 */
export const attemptSelfPublish = Effect.fn(
	'package-capabilities.self-publish.attemptSelfPublish',
)(function* (input: {
	env: Env
	request: RequestContext
	requestUrl: string
	ownerUserId: OwnerId
	actorUserId: string
	savedPackage: SavedPackageRecord
	summary: CapabilityApprovalSummary
	pendingRequestId?: string
	approvalUrl?: string
}) {
	const eligibility = yield* evaluateSelfPublish(input)
	if (!eligibility.eligible) {
		const detail = buildSelfPublishBlockerDetail({
			blocker: eligibility.blocker,
			reasons: eligibility.reasons,
			approvalUrl: input.approvalUrl,
		})
		return {
			status: 'blocked',
			blocker: eligibility.blocker,
			reasons: eligibility.reasons,
			detail,
		} as SelfPublishAttempt
	}
	if (
		!(yield* mayPublishPackage(
			{ env: input.env, request: input.request },
			input.savedPackage,
		))
	) {
		const detail = buildSelfPublishBlockerDetail({
			blocker: 'not_permitted',
			reasons: [{ kind: 'not_permitted' }],
			approvalUrl: input.approvalUrl,
		})
		return {
			status: 'blocked',
			blocker: 'not_permitted',
			reasons: [{ kind: 'not_permitted' }],
			detail,
		} as SelfPublishAttempt
	}
	const result = yield* selfPublishPackage(input)
	return (
		result.ok
			? { status: 'self_published' }
			: { status: 'failed', error: result.error }
	) as SelfPublishAttempt
})
