import {
	isAuthorizedOwner,
	isLivePersonRequest,
} from '#worker/authorization/authorize.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	runAppDbBatchWithOrgAudit,
	type OrgAuditWriter,
} from '#worker/orgs/org-audit.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { getSecretAuthorityScope } from '#worker/secrets/secret-authority.ts'
import { buildProvidersEnabled } from './flag.ts'
import { loadBuildProvider, type BuildBinding } from './provider-binding.ts'

export const maxBuildProviderPriority = 7

export type BuildProviderBindingView = Omit<BuildBinding, 'approval_id'>

function duplicateProviderError(priority: number | null) {
	const where = priority === null ? 'another priority' : `priority ${priority}`
	return new McpCallerError(
		`This provider is already in the list at ${where}. Bind it at that priority, or remove it first.`,
	)
}

type OwnerInput = { env: Env; request: RequestContext | null | undefined }

/**
 * Only a signed-in person who owns the org, outside package code, with
 * build-providers on, may manage builders. Shared by the MCP capabilities and
 * the website so both enforce the same rule.
 */
export async function requireBuildProviderOwner({ env, request }: OwnerInput) {
	const actor = request?.actor
	if (
		!request ||
		!actor ||
		getSecretAuthorityScope()?.currentPackageId ||
		request.credential.profileId ||
		request.attribution.kind !== 'user' ||
		!isLivePersonRequest(request) ||
		!(await isAuthorizedOwner({ env, request }, 'org:write'))
	)
		throw new McpCallerError(
			'Only a signed-in org owner can manage build providers.',
		)
	if (!(await buildProvidersEnabled(env.APP_DB, actor.userId, request.org.id)))
		throw new McpCallerError('Build providers are disabled.')
	return { orgId: request.org.id, personId: actor.userId, request }
}

/** Includes approval_id so a removal can name the exact approval it saw. */
export async function listBuildProviderBindings(db: D1Database, orgId: string) {
	const rows = await db
		.prepare(
			'SELECT priority,approval_id,target_package_id,provider_id,provider_package_id,provider_commit,approved_by_user_id,approved_at FROM build_provider_bindings WHERE org_id=? ORDER BY target_package_id,priority',
		)
		.bind(orgId)
		.all<BuildBinding>()
	return rows.results
}

/** The provider id and commit an owner must review before binding. */
export async function reviewBuildProvider(input: {
	env: Env
	baseUrl: string
	orgId: OwnerId
	providerPackageId: string
}) {
	const { provider, commit, version, canProbe } = await loadBuildProvider(
		input.env,
		input.baseUrl,
		input.orgId,
		input.providerPackageId,
	)
	return { providerId: provider, commit, version, canProbe }
}

export async function bindBuildProvider(input: {
	env: Env
	baseUrl: string
	audit: OrgAuditWriter
	orgId: OwnerId
	personId: string
	providerPackageId: string
	providerCommit: string
	targetPackageId: string
	priority: number
	approveExecutableBuilds: true
	/**
	 * The slot the owner saw: an approval id it may replace, or null for an
	 * empty slot. Undefined replaces whatever holds the priority (MCP).
	 */
	expectedApprovalId?: string | null
}): Promise<BuildProviderBindingView> {
	const db = input.env.APP_DB
	const targetId = input.targetPackageId
	if (
		targetId &&
		(targetId === input.providerPackageId ||
			!(await getSavedPackageById(db, {
				userId: input.orgId,
				packageId: targetId,
			})))
	)
		throw new McpCallerError('Choose another app in this org.')
	const { provider, commit } = await loadBuildProvider(
		input.env,
		input.baseUrl,
		input.orgId,
		input.providerPackageId,
	)
	if (commit !== input.providerCommit)
		throw new McpCallerError(
			'Review the currently published provider commit before enabling it.',
		)
	// A provider appears once per list. Re-approving it at its own priority is fine.
	const existing = await db
		.prepare(
			'SELECT priority FROM build_provider_bindings WHERE org_id=? AND target_package_id=? AND provider_package_id=? AND priority<>?',
		)
		.bind(input.orgId, targetId, input.providerPackageId, input.priority)
		.first<{ priority: number }>()
	if (existing) throw duplicateProviderError(existing.priority)
	const row = {
		priority: input.priority,
		target_package_id: targetId,
		provider_id: provider,
		provider_package_id: input.providerPackageId,
		provider_commit: commit,
		approved_by_user_id: input.personId,
		approved_at: new Date().toISOString(),
	}
	const checkSlot = input.expectedApprovalId !== undefined
	let changed: boolean
	try {
		;({ changed } = await runAppDbBatchWithOrgAudit({
			appDb: db,
			audit: input.audit,
			statements: [
				db
					.prepare(
						`INSERT INTO build_provider_bindings (org_id,target_package_id,provider_id,provider_package_id,provider_commit,approved_by_user_id,approved_at,priority)
 SELECT ?1,?2,?3,?4,?5,?6,?7,?8
 WHERE ?9 = 0 OR ?10 IS NULL OR EXISTS (SELECT 1 FROM build_provider_bindings WHERE org_id=?1 AND target_package_id=?2 AND priority=?8 AND approval_id=?10)
 ON CONFLICT(org_id,target_package_id,priority) DO UPDATE SET provider_id=excluded.provider_id,provider_package_id=excluded.provider_package_id,provider_commit=excluded.provider_commit,approved_by_user_id=excluded.approved_by_user_id,approved_at=excluded.approved_at,approval_id=lower(hex(randomblob(16)))
 WHERE ?9 = 0 OR build_provider_bindings.approval_id IS ?10`,
					)
					.bind(
						input.orgId,
						targetId,
						provider,
						input.providerPackageId,
						commit,
						input.personId,
						row.approved_at,
						row.priority,
						checkSlot ? 1 : 0,
						input.expectedApprovalId ?? null,
					),
			],
			event: {
				orgId: input.orgId,
				action: 'build_provider.bind',
				details: {
					...row,
					approve_executable_builds: input.approveExecutableBuilds,
				},
			},
			onlyIfChanged: true,
		}))
	} catch (error) {
		// A concurrent bind can slip past the check above; name it instead of leaking SQL.
		if (
			error instanceof Error &&
			error.message.includes('UNIQUE constraint failed') &&
			error.message.includes('provider_package_id')
		)
			throw duplicateProviderError(null)
		throw error
	}
	// With a slot check, no change means the slot no longer holds what the
	// owner reviewed: another approval, or none when one was expected.
	if (!changed)
		throw new McpCallerError(
			'That priority changed since you reviewed it. Check the list and review again.',
		)
	return row
}

export async function unbindBuildProvider(input: {
	db: D1Database
	audit: OrgAuditWriter
	orgId: string
	targetPackageId: string
	priority: number | null
	/** Remove only while this approval still holds the slot. */
	approvalId?: string | null
}) {
	const { db, orgId, targetPackageId, priority } = input
	const approvalId = input.approvalId ?? null
	const { changed } = await runAppDbBatchWithOrgAudit({
		appDb: db,
		audit: input.audit,
		statements: [
			db
				.prepare(
					'DELETE FROM build_provider_bindings WHERE org_id=? AND target_package_id=? AND (? IS NULL OR priority=?) AND (? IS NULL OR approval_id=?)',
				)
				.bind(
					orgId,
					targetPackageId,
					priority,
					priority,
					approvalId,
					approvalId,
				),
		],
		onlyIfChanged: true,
		event: {
			orgId,
			action: 'build_provider.unbind',
			details: { target_package_id: targetPackageId, priority },
		},
	})
	return { removed: changed }
}
