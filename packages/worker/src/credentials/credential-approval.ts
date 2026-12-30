/**
 * The approval page's view and Approve (contract: "Mapping proposals and the
 * approval page"). An agent only proposes mappings and triggers to turn on;
 * they take effect when a signed-in person approves exactly what they
 * reviewed. `credentialTriggerPickSet` writes through here too, and only a
 * trigger pick that agent proposed and the person approved (see
 * agent-credential-proposals.ts). The fingerprint pins that: the changes resolved to credential ids
 * for this viewer, so a rename, a replaced credential, or a mapping edited
 * since review fails Approve.
 */
import { canonicalJsonStringify } from '@kody-internal/shared/canonical-json.ts'
import {
	isInboundEmailApprovalTopic,
	type CredentialApprovalView,
	type ParsedCredentialProposal,
} from '#universal/credential-contracts.ts'
import { computeEffectivePermissions } from '#worker/authorization/authorize.ts'
import { planCredentialProposalApproval } from './agent-credential-proposals.ts'
import {
	MappingChangedSinceResolve,
	MappingWriteRefused,
	resolveMappingChanges,
	resolveTriggerEnables,
	checkWebhookApproval,
	writeMappingChanges,
	type ResolvedMappingChange,
	type ResolvedTriggerEnable,
} from './package-credential-mapping-changes.ts'
import {
	loadPackageMappingScope,
	type PackageMappingScope,
} from './package-credential-mappings.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { toPinnedSourceView } from '#worker/repo/serving-commit.ts'
import { readPublishedCredentialNeedsRevision } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { loadPublishedCredentialNeeds } from './credential-needs-closure.ts'
import { savedCredentialNeeds } from './credential-needs.ts'
import {
	loadLegacyMigrationApprovalKeys,
	prepareApproveLegacyMigrationNeeds,
	prepareAssertLegacyMigrationServingCommit,
} from './legacy-migration-approvals.ts'

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(text),
	)
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

function fingerprintOf(
	scope: PackageMappingScope,
	proposal: ParsedCredentialProposal,
	resolved: ReadonlyArray<ResolvedMappingChange>,
	enable: ReadonlyArray<ResolvedTriggerEnable>,
	webhookMappings: Awaited<
		ReturnType<typeof checkWebhookApproval>
	>['checkedMappings'],
	migration: LegacyMigrationApproval | null,
) {
	return sha256Hex(
		JSON.stringify({
			packageId: scope.savedPackage.id,
			actorId: scope.actorId,
			reason: proposal.reason,
			errors: proposal.errors,
			sender: proposal.sender,
			webhookMappings,
			...(migration ? { migration } : {}),
			// Stored ids (usable or not) catch any edit since review; names
			// and scopes catch a rename of a credential picked by id.
			changes: resolved.map((change) => [
				change.target,
				change.needKey,
				change.need,
				change.beforeCredentialIds,
				change.before?.map((ref) => [ref.id, ref.name, ref.scope]) ?? null,
				change.after.map((ref) => [ref.id, ref.name, ref.scope]),
				change.willEnable,
				change.error?.code ?? null,
			]),
			enable: enable.map((entry) => [
				entry.trigger,
				entry.declared?.instanceId ?? null,
				entry.willEnable,
				entry.error?.code ?? null,
			]),
		}),
	)
}

type LegacyMigrationApproval = {
	commit: string
	needsRevision: string | null
	needKeys: Array<string>
}

async function resolveLegacyMigrationApproval(
	scope: PackageMappingScope,
	resolved: ReadonlyArray<ResolvedMappingChange>,
): Promise<LegacyMigrationApproval | null> {
	if (!scope.canManage) return null
	const proposed = new Map<string, ResolvedMappingChange>()
	for (const change of resolved) {
		if (change.target.type === 'default' && change.target.layer === 'org')
			proposed.set(change.needKey, change)
	}
	if (
		![...proposed.values()].some(
			(change) => !change.error && change.credentialIds?.length,
		)
	)
		return null
	const db = scope.env.APP_DB
	const source = await readEntitySourceById(db, scope.savedPackage.sourceId)
	if (!source?.serving_commit) return null
	const pending = await loadLegacyMigrationApprovalKeys({
		db,
		orgId: scope.savedPackage.userId,
		packageId: scope.savedPackage.id,
		commit: source.serving_commit,
	})
	const needKeys = [...proposed.values()]
		.filter(
			(change) =>
				!change.error &&
				change.credentialIds?.length &&
				pending.has(change.needKey),
		)
		.map((change) => change.needKey)
		.sort()
	if (!needKeys.length) return null
	const access = await computeEffectivePermissions({
		env: scope.env,
		request: scope.request,
	})
	if (!access.isOwner) return null
	const artifact = {
		env: scope.env,
		userId: scope.savedPackage.userId,
		sourceId: source.id,
		publishedCommit: source.serving_commit,
	}
	const revision = await readPublishedCredentialNeedsRevision(artifact)
	const servingNeeds = savedCredentialNeeds(
		await loadPublishedCredentialNeeds({
			...artifact,
			source: toPinnedSourceView(source, source.serving_commit),
			request: scope.request,
			...(revision
				? { readNeeds: async () => JSON.parse(revision.payload_json) }
				: {}),
		}),
	)
	const matchingKeys = needKeys.filter((key) => {
		const serving = servingNeeds.find((need) => need.key === key)
		const reviewed = scope.needs.find((need) => need.key === key)
		return (
			serving != null &&
			reviewed != null &&
			canonicalJsonStringify(serving) === canonicalJsonStringify(reviewed)
		)
	})
	return matchingKeys.length
		? {
				commit: source.serving_commit,
				needsRevision: revision?.revision ?? null,
				needKeys: matchingKeys,
			}
		: null
}

export type ResolvedCredentialApproval = {
	view: CredentialApprovalView
	resolved: Array<ResolvedMappingChange>
	enable: Array<ResolvedTriggerEnable>
	webhookMappings: Awaited<
		ReturnType<typeof checkWebhookApproval>
	>['checkedMappings']
	migration: LegacyMigrationApproval | null
}

/** Resolves a proposal for the scope's viewer. Never writes. */
export async function resolveCredentialApproval(
	scope: PackageMappingScope,
	proposal: ParsedCredentialProposal,
): Promise<ResolvedCredentialApproval> {
	const resolved = await resolveMappingChanges(
		scope,
		proposal.changes,
		proposal.sender,
		true,
	)
	const enable = resolveTriggerEnables(scope, proposal.enable, proposal.sender)
	const webhook = await checkWebhookApproval(scope, resolved, enable)
	const migration = await resolveLegacyMigrationApproval(scope, resolved)
	const errors = [...proposal.errors, ...webhook.errors]
	const emailWithoutSender = emailTopicsTurningOn(resolved, enable)
	if (emailWithoutSender.length > 0 && !proposal.sender) {
		const listed = emailWithoutSender.map((topic) => `"${topic}"`).join(' and ')
		errors.push(
			`Turning on ${listed} needs a sender. Add sender_kind and sender_value (member, address, domain, or any_authenticated).`,
		)
	}
	return {
		resolved,
		enable,
		migration,
		view: {
			ok: true,
			package: {
				id: scope.savedPackage.id,
				kodyId: scope.savedPackage.kodyId,
			},
			reason: proposal.reason,
			canApprove:
				errors.length === 0 &&
				resolved.length + enable.length > 0 &&
				resolved.every((change) => change.error === null) &&
				enable.every((entry) => entry.error === null),
			fingerprint: await fingerprintOf(
				scope,
				proposal,
				resolved,
				enable,
				webhook.checkedMappings,
				migration,
			),
			changes: resolved.map((change) => ({
				target: change.target,
				needKey: change.needKey,
				need: change.need,
				before: change.before,
				beforeUnusableIds: change.beforeUnusableIds,
				after: change.after,
				willEnable: change.willEnable,
				error: change.error,
			})),
			enable: enable.map((entry) => ({
				trigger: entry.trigger,
				willEnable: entry.willEnable,
				error: entry.error,
			})),
			sender: proposal.sender,
			errors,
		},
		webhookMappings: webhook.checkedMappings,
	}
}

function emailTopicsTurningOn(
	resolved: ReadonlyArray<ResolvedMappingChange>,
	enable: ReadonlyArray<ResolvedTriggerEnable>,
) {
	const topics = new Set<string>()
	for (const entry of enable) {
		if (
			entry.willEnable &&
			entry.trigger.kind === 'subscription' &&
			isInboundEmailApprovalTopic(entry.trigger.name)
		) {
			topics.add(entry.trigger.name)
		}
	}
	for (const change of resolved) {
		if (
			change.willEnable &&
			change.trigger?.kind === 'subscription' &&
			isInboundEmailApprovalTopic(change.trigger.name)
		) {
			topics.add(change.trigger.name)
		}
	}
	return [...topics]
}

export type CredentialApprovalOutcome =
	| { status: 'approved'; view: CredentialApprovalView }
	| { status: 'invalid'; view: CredentialApprovalView }
	| { status: 'stale'; view: CredentialApprovalView }
	| { status: 'conflict'; message: string; view: CredentialApprovalView }

async function resolveFresh(
	scope: PackageMappingScope,
	proposal: ParsedCredentialProposal,
) {
	const fresh = await loadPackageMappingScope({
		env: scope.env,
		baseUrl: scope.baseUrl,
		request: scope.request,
		savedPackage: scope.savedPackage,
		canManage: scope.canManage,
	})
	return (await resolveCredentialApproval(fresh, proposal)).view
}

/**
 * Re-resolves the proposal and, when it still matches `fingerprint` and has
 * no errors, writes every change (and any trigger it turns on) in one batch.
 * With `proposalId`, the same batch records the trigger picks an agent's
 * proposal applied, which that agent may set again later. The returned view is
 * resolved again after the write.
 */
export async function approveCredentialProposal(input: {
	scope: PackageMappingScope
	proposal: ParsedCredentialProposal
	fingerprint: string
	proposalId?: string | null
	/** Bundle retries rely on the approval marker committing alongside the mappings. */
	bundleClaim?: { decidedAt: string; finish: (() => Promise<void>) | null }
}): Promise<CredentialApprovalOutcome> {
	const { scope, proposal } = input
	const current = await resolveCredentialApproval(scope, proposal)
	if (!current.view.canApprove) {
		return { status: 'invalid', view: current.view }
	}
	if (current.view.fingerprint !== input.fingerprint) {
		return { status: 'stale', view: current.view }
	}
	const approval = input.proposalId
		? await planCredentialProposalApproval({
				scope,
				proposalId: input.proposalId,
				approvedAt: input.bundleClaim?.decidedAt,
				proposal,
				resolved: current.resolved,
			})
		: null
	if (input.bundleClaim && !approval)
		return { status: 'stale', view: current.view }
	const guards: Array<D1PreparedStatement> = []
	if (input.bundleClaim && input.proposalId) {
		// A late commit from a previous attempt must invalidate this whole batch.
		guards.push(
			scope.env.APP_DB.prepare(`SELECT CASE WHEN EXISTS (
					SELECT 1 FROM credential_mapping_proposals
					WHERE id = ? AND org_id = ? AND package_id = ? AND person_user_id = ? AND approved_at IS NULL
					) THEN 1 ELSE json('proposal already decided') END AS unchanged`).bind(
				input.proposalId,
				scope.request.org.id,
				scope.savedPackage.id,
				scope.actorId,
			),
		)
	}
	if (current.migration)
		guards.push(
			prepareAssertLegacyMigrationServingCommit({
				db: scope.env.APP_DB,
				orgId: scope.savedPackage.userId,
				packageId: scope.savedPackage.id,
				sourceId: scope.savedPackage.sourceId,
				commit: current.migration.commit,
				needsRevision: current.migration.needsRevision,
			}),
		)
	try {
		const claim = input.bundleClaim
		await writeMappingChanges(scope, current.resolved, {
			onPendingCommit: claim
				? (finish) => {
						claim.finish = finish
					}
				: undefined,
			enable: current.enable,
			sender: proposal.sender,
			requireUnchanged: true,
			webhookMappings: current.webhookMappings,
			guards,
			also: [
				...(approval ? [approval] : []),
				...(current.migration
					? [
							prepareApproveLegacyMigrationNeeds({
								db: scope.env.APP_DB,
								orgId: scope.savedPackage.userId,
								packageId: scope.savedPackage.id,
								...current.migration,
							}),
						]
					: []),
			],
		})
	} catch (error) {
		// Something changed between this resolve and the write.
		if (
			error instanceof MappingWriteRefused &&
			(error.code === 'webhook_other_enabler' ||
				error.code === 'email_sender_conflict')
		) {
			return {
				status: 'conflict',
				message: error.message,
				view: await resolveFresh(scope, proposal),
			}
		}
		if (
			error instanceof MappingWriteRefused ||
			error instanceof MappingChangedSinceResolve
		) {
			return { status: 'stale', view: await resolveFresh(scope, proposal) }
		}
		throw error
	}
	return { status: 'approved', view: await resolveFresh(scope, proposal) }
}
