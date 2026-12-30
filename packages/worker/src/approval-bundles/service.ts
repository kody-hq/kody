/**
 * Approval bundles: an agent gathers pending approvals it can see into one
 * page for the person it acts for. Creating a bundle grants nothing; every
 * decision is the signed-in person's, made in the browser through each
 * item's own approval code (`#app/approval-bundle-decisions.ts`).
 */
import { routes } from '#universal/routes.ts'
import { classifyRetryableD1Error } from '@kody-internal/shared/d1-retry.ts'
import { rethrowD1ReplicaRetry } from '#worker/d1-replica-reads.ts'
import {
	listPendingCredentialProposals,
	listRecordedCredentialProposals,
	type RecordedCredentialProposal,
} from '#worker/credentials/agent-credential-proposals.ts'
import {
	orgAuditWriterFromRequest,
	runAppDbBatchWithOrgAudit,
} from '#worker/orgs/org-audit.ts'
import { listPendingPackageApprovalRequestsForOwner } from '#worker/package-capabilities/approval-requests-repo.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { listPackageAppProfileReviews } from '#worker/package-runtime/package-app-profile.ts'
import {
	approvalBundleCreatedVia,
	approvalBundleMaxItems,
	approvalBundlePath,
	approvalBundleTtlMs,
	approvalItemKey,
	groupApprovalItems,
	parseApprovalItemKey,
	type ApprovalLinkView,
	type ApprovalItemRef,
	type ApprovalItemType,
	type ApprovalItemView,
} from '#universal/approval-bundles.ts'
import {
	approvalPreviews,
	unavailable,
	loadApprovalItemView,
	type ApprovalViewer,
} from './item-views.ts'
import {
	getApprovalBundleForPerson,
	listApprovalBundleDecisions,
	planApprovalBundleInsert,
	type ApprovalBundleDecisionRecord,
	type ApprovalBundleRecord,
} from './repo.ts'

export class ApprovalBundleError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'ApprovalBundleError'
	}
}

export type PendingApprovalFilter = {
	types?: ReadonlyArray<ApprovalItemType>
	/** Package ids or kody ids; empty or omitted means every package. */
	packages?: ReadonlyArray<string>
}

const itemViewConcurrency = 2

async function loadItemViews(
	viewer: ApprovalViewer,
	refs: ReadonlyArray<ApprovalItemRef>,
	decisions?: ReadonlyMap<string, ApprovalBundleDecisionRecord>,
	pending?: Array<RecordedCredentialProposal>,
): Promise<Array<ApprovalItemView>> {
	const ids = refs.flatMap((ref) =>
		ref.type === 'credential-picks' ? [ref.proposalId] : [],
	)
	const personId = viewer.request.actor?.userId
	let overloaded = false
	let failures = 0
	// Only degrade displayed bundles. A partial pending list or create result
	// would silently drop approvals from the agent's request.
	function handleFailure(error: unknown) {
		rethrowD1ReplicaRetry(error)
		if (!decisions) throw error
		overloaded ||= classifyRetryableD1Error(error) === 'overloaded'
	}
	let proposals = pending ?? []
	if (!pending && ids.length && personId) {
		try {
			proposals = await listRecordedCredentialProposals({
				db: viewer.env.APP_DB,
				orgId: viewer.request.org.id,
				personId,
				ids,
			})
		} catch (error) {
			handleFailure(error)
		}
	}
	const previews = approvalPreviews(viewer, proposals)
	async function load(ref: ApprovalItemRef) {
		const decision = decisions?.get(approvalItemKey(ref)) ?? null
		const record =
			ref.type === 'credential-picks'
				? previews.records.get(ref.proposalId)
				: null
		if (!overloaded && (ref.type !== 'credential-picks' || record)) {
			try {
				return await loadApprovalItemView(viewer, ref, decision, previews)
			} catch (error) {
				handleFailure(error)
			}
		}
		failures++
		const pkg = previews.authorized.get(approvalItemKey(ref))
		const route =
			ref.type === 'credential-picks'
				? routes.communityPackageCredentials
				: routes.communityPackageApproveCapabilities
		return {
			...unavailable(ref, decision),
			title: 'Approval unavailable',
			summary:
				'We could not load the details for this approval. Try again in a moment.',
			retryable: true,
			package: pkg ?? null,
			reviewHref: pkg
				? route.href({
						username: viewer.request.org.slug ?? '',
						kodyId: pkg.kodyId,
					})
				: null,
		}
	}
	const views: Array<ApprovalItemView> = []
	for (let start = 0; start < refs.length; start += itemViewConcurrency) {
		views.push(
			...(await Promise.all(
				refs.slice(start, start + itemViewConcurrency).map(load),
			)),
		)
	}
	if (failures)
		console.warn('approval-bundle-items-unavailable', {
			failures,
			total: refs.length,
			overloaded,
		})
	return views
}

function wants(filter: PendingApprovalFilter, type: ApprovalItemType) {
	return !filter.types || filter.types.length === 0
		? true
		: filter.types.includes(type)
}

async function candidateRefs(
	viewer: ApprovalViewer,
	filter: PendingApprovalFilter,
) {
	let proposals: Array<RecordedCredentialProposal> = []
	const { env, request } = viewer
	const refs: Array<ApprovalItemRef> = []
	const packages =
		filter.packages?.length || wants(filter, 'capabilities')
			? await listSavedPackagesByUserId(env.APP_DB, {
					userId: request.org.id,
					idsOrKodyIds: filter.packages,
				})
			: []
	const selected = filter.packages?.length
		? new Set(packages.map((pkg) => pkg.id))
		: null
	if (selected?.size === 0) return { refs, proposals }
	if (wants(filter, 'publish')) {
		const requests = await listPendingPackageApprovalRequestsForOwner(
			env.APP_DB,
			{ ownerUserId: request.org.id },
		)
		refs.push(
			...requests
				.filter((entry) => !selected || selected.has(entry.packageId))
				.map((entry) => ({
					type: 'publish' as const,
					requestId: entry.id,
				})),
		)
	}
	if (wants(filter, 'capabilities')) {
		// A private app joins when its access waits for an owner (ADR 0104).
		const reviews = await listPackageAppProfileReviews({
			db: env.APP_DB,
			orgId: request.org.id,
			packageIds: packages
				.filter((savedPackage) => savedPackage.hasApp)
				.map((savedPackage) => savedPackage.id),
		})
		refs.push(
			...packages
				.filter(
					(savedPackage) =>
						(savedPackage.isInternetVisible ||
							reviews.get(savedPackage.id)?.status === 'pending') &&
						namesPackage(filter.packages, savedPackage),
				)
				.map((savedPackage) => ({
					type: 'capabilities' as const,
					packageId: savedPackage.id,
				})),
		)
	}
	const personId = request.actor?.userId
	if (wants(filter, 'credential-picks') && personId) {
		proposals = await listPendingCredentialProposals({
			db: env.APP_DB,
			orgId: request.org.id,
			personId,
		})
		if (selected)
			proposals = proposals.filter((record) => selected.has(record.packageId))
		refs.push(
			...proposals.map((proposal) => ({
				type: 'credential-picks' as const,
				proposalId: proposal.id,
			})),
		)
	}
	return { refs, proposals }
}

function namesPackage(
	packages: ReadonlyArray<string> | undefined,
	savedPackage: { id: string; kodyId: string } | null,
) {
	if (!packages || packages.length === 0) return true
	if (!savedPackage) return false
	return (
		packages.includes(savedPackage.id) || packages.includes(savedPackage.kodyId)
	)
}

/** Every approval waiting on the viewer that they can decide, grouped in order. */
export async function listPendingApprovalItems(
	viewer: ApprovalViewer,
	filter: PendingApprovalFilter = {},
): Promise<Array<ApprovalItemView>> {
	const { refs, proposals } = await candidateRefs(viewer, filter)
	const views = await loadItemViews(viewer, refs, undefined, proposals)
	return views.filter(
		(item) =>
			item.status === 'pending' && namesPackage(filter.packages, item.package),
	)
}

export type CreatedApprovalBundle = {
	bundle: ApprovalBundleRecord
	url: string
	items: Array<ApprovalItemView>
	/** Requested items left out because nothing waits on the viewer there. */
	skipped: Array<string>
}

function uniqueRefs(refs: ReadonlyArray<ApprovalItemRef>) {
	const seen = new Set<string>()
	return refs.filter((ref) => {
		const key = approvalItemKey(ref)
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

/**
 * Records a bundle for the viewer from `items`, or from everything pending
 * that matches `filter` when `items` is omitted. Items that are not pending
 * for the viewer are skipped (and reported) rather than stored.
 */
export async function createApprovalBundle(input: {
	viewer: ApprovalViewer
	items?: ReadonlyArray<ApprovalItemRef>
	filter?: PendingApprovalFilter
	note?: string | null
}): Promise<CreatedApprovalBundle> {
	const { viewer } = input
	const personId = viewer.request.actor?.userId
	const orgSlug = viewer.request.org.slug
	if (!personId || !orgSlug) {
		throw new ApprovalBundleError(
			'Approval bundles need a signed-in person in an org with a handle.',
		)
	}
	let items: Array<ApprovalItemView>
	let skipped: Array<string> = []
	if (input.items) {
		const refs = uniqueRefs(input.items)
		if (refs.length > approvalBundleMaxItems) {
			throw new ApprovalBundleError(
				`A bundle holds at most ${approvalBundleMaxItems} items; got ${refs.length}.`,
			)
		}
		const views = await loadItemViews(viewer, refs)
		items = views.filter((item) => item.status === 'pending')
		skipped = views
			.filter((item) => item.status !== 'pending')
			.map((item) => item.key)
	} else {
		items = await listPendingApprovalItems(viewer, input.filter)
		if (items.length > approvalBundleMaxItems) {
			throw new ApprovalBundleError(
				`${items.length} approvals are pending, more than the ${approvalBundleMaxItems} a bundle holds. Narrow by package or type.`,
			)
		}
	}
	if (items.length === 0) {
		throw new ApprovalBundleError(
			skipped.length > 0
				? `None of the requested items is waiting on you: ${skipped.join(', ')}.`
				: 'Nothing is waiting on you to approve.',
		)
	}
	const note = input.note?.trim() ? input.note.trim().slice(0, 2000) : null
	const { record, statement } = planApprovalBundleInsert(viewer.env.APP_DB, {
		orgId: viewer.request.org.id,
		personUserId: personId,
		agentCredentialKind: viewer.request.credential.kind,
		agentCredentialId: viewer.request.credential.id,
		note,
		items: items.flatMap((item) => {
			const ref = parseApprovalItemKey(item.key)
			return ref ? [ref] : []
		}),
	})
	await runAppDbBatchWithOrgAudit({
		appDb: viewer.env.APP_DB,
		audit: orgAuditWriterFromRequest(viewer.env, viewer.request),
		statements: [statement],
		event: {
			orgId: viewer.request.org.id,
			action: 'approval.bundle.create',
			resourceType: 'approval_bundle',
			resourceId: record.id,
			targetUserId: personId,
			details: {
				items: items.map((item) => item.key),
				skipped,
			},
		},
	})
	return {
		bundle: record,
		url: new URL(
			approvalBundlePath({ orgSlug, bundleId: record.id }),
			viewer.baseUrl,
		).toString(),
		items,
		skipped,
	}
}

export function approvalBundleExpiresAt(bundle: ApprovalBundleRecord) {
	return new Date(Date.parse(bundle.createdAt) + approvalBundleTtlMs)
}

/**
 * Open an approval link id for the viewer; only the person it was made for can
 * open it. Agents share both bundle ids and credential proposal ids under
 * `/-/approvals/`, so an id that is no bundle may still be a live proposal the
 * viewer can decide.
 */
export async function loadApprovalBundleView(input: {
	viewer: ApprovalViewer
	bundleId: string
	now?: Date
}): Promise<ApprovalLinkView> {
	const { viewer } = input
	const personId = viewer.request.actor?.userId
	if (!personId) return { ok: false, reason: 'unavailable' }
	const bundle = await getApprovalBundleForPerson(viewer.env.APP_DB, {
		id: input.bundleId,
		orgId: viewer.request.org.id,
		personUserId: personId,
	})
	if (!bundle) return await loadProposalLink(viewer, input.bundleId)
	const expiresAt = approvalBundleExpiresAt(bundle)
	if (expiresAt.getTime() <= (input.now ?? new Date()).getTime()) {
		return { ok: false, reason: 'expired' }
	}
	const decisions = await listApprovalBundleDecisions(
		viewer.env.APP_DB,
		bundle.id,
	)
	const items = await loadItemViews(viewer, bundle.items, decisions)
	return {
		ok: true,
		view: {
			ok: true,
			bundle: {
				id: bundle.id,
				orgSlug: viewer.request.org.slug ?? '',
				createdAt: bundle.createdAt,
				expiresAt: expiresAt.toISOString(),
				note: bundle.note,
				createdVia: approvalBundleCreatedVia(bundle.agentCredentialKind),
			},
			groups: groupApprovalItems(items),
		},
	}
}

async function loadProposalLink(
	viewer: ApprovalViewer,
	proposalId: string,
): Promise<ApprovalLinkView> {
	const item = await loadApprovalItemView(viewer, {
		type: 'credential-picks',
		proposalId,
	})
	return item.status === 'pending' && item.reviewHref
		? { ok: false, reason: 'proposal', href: item.reviewHref }
		: { ok: false, reason: 'unavailable' }
}
