import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
/**
 * soft-delete-read-filter: opt-out
 *
 * Offboarding soft-deletes memberships/grants and reads soft-deleted rows while
 * applying job dispositions. Live listing paths stay filtered elsewhere.
 */

import {
	automationToggleActor,
	recordToggleAudit,
} from '#worker/jobs/toggle-audit.ts'
import { offboardingDisabledReason } from '@kody-internal/shared/jobs/disabled-reason.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { deleteApprovalBundlesForMember } from '#worker/approval-bundles/repo.ts'
import { deleteCredentialProposalsForMember } from '#worker/credentials/agent-credential-proposals.ts'
import { deleteCredentialMappingsForMember } from '#worker/credentials/credential-mappings.ts'
import { deletePersonalCredentialOrgGrantsForMember } from '#worker/credentials/personal-credentials.ts'
import { readOrgIdFromGrantMetadata } from '#worker/orgs/oauth-grant.ts'
import {
	listUserOAuthGrants,
	revokeOAuthGrant,
	type OAuthGrantHelpers,
} from '#worker/oauth-grants.ts'
import { jobAuditActions, recordJobAudit } from '#worker/jobs/job-audit.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { optionalOrgAuditWriter } from '#worker/orgs/org-audit.ts'
import { wipePinnedConnectionsForMember } from '#worker/integrations/pinned-connections.ts'
import { syncJobManagerAlarm } from '#worker/jobs/manager-client.ts'

export type OffboardingJobDisposition = 'cancel' | 'delete' | 'keep_running'

export type OffboardingJobChoice = {
	jobId: string
	disposition: OffboardingJobDisposition
}

export type OffboardingResult = {
	membershipSoftDeleted: boolean
	teamMembershipsSoftDeleted: number
	grantsSoftDeleted: number
	budgetsSoftDeleted: number
	accessEpochBumped: boolean
	revokedOAuthGrants: number
	revokedApiTokens: number
	revokedCliBootstrapCodes: number
	disconnectedIntegrations: Array<string>
	disconnectedMcpServers: Array<string>
	jobDispositions: Array<OffboardingJobChoice>
}

export type OffboardingPreview = {
	jobs: Array<{ id: string; name: string }>
	ownLoginIntegrations: Array<string>
	ownLoginMcpServers: Array<string>
}

function jobCreatedByUserId(row: {
	user_id: string
	created_by_user_id?: string | null
}): string {
	const createdBy = row.created_by_user_id
	if (typeof createdBy === 'string' && createdBy.trim().length > 0) {
		return createdBy
	}
	return row.user_id
}

const listMemberCreatedJobs = Effect.fn(
	'orgs/offboarding.listMemberCreatedJobs',
)(function* (input: {
	env: Env
	orgId: OwnerId
	memberUserId: string
}): Effect.fn.Return<Array<{ id: string; name: string }>, unknown> {
	const jobsStore = jobsData(input.env)
	const allJobs = yield* legacy(
		'orgs/offboarding.listMemberCreatedJobs.listJobsForUser',
		() => jobsStore.listJobsForUser({ userId: input.orgId }),
	)
	return allJobs
		.filter(
			(row) =>
				jobCreatedByUserId({
					user_id: row.user_id,
					created_by_user_id: row.created_by_user_id,
				}) === input.memberUserId,
		)
		.map((row) => ({ id: row.id, name: row.name }))
})

/**
 * Revoke MCP OAuth grants for `memberUserId` that are bound to `orgId`.
 * Fail-closed: throws if listing or any revoke fails. Grants without
 * metadata.orgId are skipped (runtime already fails closed without a stamp).
 */
export const revokeOAuthGrantsForOrg = Effect.fn(
	'orgs/offboarding.revokeOAuthGrantsForOrg',
)(function* (input: {
	helpers: OAuthGrantHelpers
	memberUserId: string
	orgId: OwnerId
}): Effect.fn.Return<number, unknown> {
	const grants = yield* legacy(
		'orgs/offboarding.revokeOAuthGrantsForOrg.listUserOAuthGrants',
		() => listUserOAuthGrants(input.helpers, input.memberUserId),
	)
	const matches = grants.filter(
		(grant) => readOrgIdFromGrantMetadata(grant.metadata) === input.orgId,
	)
	let revoked = 0
	for (const grant of matches) {
		yield* legacy(
			'orgs/offboarding.revokeOAuthGrantsForOrg.revokeOAuthGrant',
			() => revokeOAuthGrant(input.helpers, grant.id, input.memberUserId),
		)
		revoked += 1
	}
	return revoked
})

export const previewMemberOffboarding = Effect.fn(
	'orgs/offboarding.previewMemberOffboarding',
)(function* (input: {
	appDb: D1Database
	env: Env
	orgId: OwnerId
	memberUserId: string
}): Effect.fn.Return<OffboardingPreview, unknown> {
	const jobs = yield* listMemberCreatedJobs({
		env: input.env,
		orgId: input.orgId,
		memberUserId: input.memberUserId,
	})

	const integrations = yield* d1(
		'orgs/offboarding.previewMemberOffboarding.all',
		() =>
			input.appDb
				.prepare(
					`SELECT name FROM user_integrations
			 WHERE user_id = ? AND connected_by_user_id = ?${andLiveDeletedAtSql()}
			 ORDER BY name ASC`,
				)
				.bind(input.orgId, input.memberUserId)
				.all<{ name: string }>(),
	).pipe(Effect.mapError(outboundCause))

	const mcpServers = yield* d1(
		'orgs/offboarding.previewMemberOffboarding.all',
		() =>
			input.appDb
				.prepare(
					`SELECT name FROM mcp_server_settings
			 WHERE user_id = ? AND connected_by_user_id = ?${andLiveDeletedAtSql()}
			 ORDER BY name ASC`,
				)
				.bind(input.orgId, input.memberUserId)
				.all<{ name: string }>(),
	).pipe(Effect.mapError(outboundCause))

	return {
		jobs,
		ownLoginIntegrations: (integrations.results ?? []).map((row) => row.name),
		ownLoginMcpServers: (mcpServers.results ?? []).map((row) => row.name),
	}
})

const softDeleteMembershipGraph = Effect.fn(
	'orgs/offboarding.softDeleteMembershipGraph',
)(function* (input: {
	appDb: D1Database
	orgId: OwnerId
	memberUserId: string
	nowIso: string
	/**
	 * When set, a membership already tombstoned at this timestamp continues
	 * credential and integration cleanup instead of failing. A live last Owner
	 * still fails.
	 */
	resumeDeletedAt?: string
}): Effect.fn.Return<
	{
		membershipSoftDeleted: boolean
		teamMembershipsSoftDeleted: number
		grantsSoftDeleted: number
		budgetsSoftDeleted: number
		accessEpochBumped: boolean
	},
	unknown
> {
	// One D1 batch (one transaction): the tombstone, the dependent cleanups
	// and the access_epoch bump commit together, so no reader can observe the
	// removed membership behind an epoch that still validates its cached role.
	// Cleanups and the bump only apply when the membership is tombstoned at
	// `nowIso` by this call or at `resumeDeletedAt` by an earlier one.
	const tombstonedAt = [input.nowIso, input.resumeDeletedAt ?? input.nowIso]
	const tombstonedMembershipSql = `EXISTS (
		     SELECT 1 FROM org_memberships
		     WHERE org_id = ? AND user_id = ? AND deleted_at IN (?, ?)
		   )`
	const tombstonedMembershipBindings = [
		input.orgId,
		input.memberUserId,
		...tombstonedAt,
	]
	const [membership, teamMembers, grants, budgets, epoch] = yield* d1(
		'orgs/offboarding.softDeleteMembershipGraph.batch',
		() =>
			input.appDb.batch([
				input.appDb
					.prepare(
						`UPDATE org_memberships
			 SET deleted_at = ?
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL
			   AND (
			     role != 'owner'
			     OR (
			       SELECT COUNT(*) FROM org_memberships
			       WHERE org_id = ? AND role = 'owner' AND deleted_at IS NULL
			     ) > 1
			   )`,
					)
					.bind(input.nowIso, input.orgId, input.memberUserId, input.orgId),
				input.appDb
					.prepare(
						`UPDATE team_members
			 SET deleted_at = ?
			 WHERE user_id = ?
			   AND deleted_at IS NULL
			   AND team_id IN (
			     SELECT id FROM teams WHERE org_id = ?${andLiveDeletedAtSql()}
			   )
			   AND ${tombstonedMembershipSql}`,
					)
					.bind(
						input.nowIso,
						input.memberUserId,
						input.orgId,
						...tombstonedMembershipBindings,
					),
				input.appDb
					.prepare(
						`UPDATE grants
			 SET deleted_at = ?, updated_at = ?
			 WHERE org_id = ?
			   AND subject_type = 'user'
			   AND subject_id = ?
			   AND deleted_at IS NULL
			   AND ${tombstonedMembershipSql}`,
					)
					.bind(
						input.nowIso,
						input.nowIso,
						input.orgId,
						input.memberUserId,
						...tombstonedMembershipBindings,
					),
				input.appDb
					.prepare(
						`UPDATE org_user_budgets
			 SET deleted_at = ?
			 WHERE org_id = ? AND user_id = ? AND deleted_at IS NULL
			   AND ${tombstonedMembershipSql}`,
					)
					.bind(
						input.nowIso,
						input.orgId,
						input.memberUserId,
						...tombstonedMembershipBindings,
					),
				input.appDb
					.prepare(
						`UPDATE orgs
			 SET access_epoch = access_epoch + 1, updated_at = ?
			 WHERE id = ?${andLiveDeletedAtSql()}
			   AND ${tombstonedMembershipSql}`,
					)
					.bind(input.nowIso, input.orgId, ...tombstonedMembershipBindings),
			]),
	).pipe(Effect.mapError(outboundCause))
	const membershipSoftDeleted = (membership?.meta.changes ?? 0) > 0
	if (!membershipSoftDeleted) {
		const row = yield* d1(
			'orgs/offboarding.softDeleteMembershipGraph.first',
			() =>
				input.appDb
					.prepare(
						`SELECT role, deleted_at FROM org_memberships
				 WHERE org_id = ? AND user_id = ?`,
					)
					.bind(input.orgId, input.memberUserId)
					.first<{ role: string; deleted_at: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		if (!row || row.deleted_at == null) {
			if (row?.role === 'owner')
				return yield* Effect.fail(new Error('cannot_remove_last_owner'))
			return yield* Effect.fail(new Error('member_not_found'))
		}
		if (row.deleted_at !== input.resumeDeletedAt) {
			return yield* Effect.fail(new Error('member_not_found'))
		}
	}

	return {
		membershipSoftDeleted,
		teamMembershipsSoftDeleted: teamMembers?.meta.changes ?? 0,
		grantsSoftDeleted: grants?.meta.changes ?? 0,
		budgetsSoftDeleted: budgets?.meta.changes ?? 0,
		accessEpochBumped: (epoch?.meta.changes ?? 0) > 0,
	}
})

const disconnectOwnLoginIntegrations = Effect.fn(
	'orgs/offboarding.disconnectOwnLoginIntegrations',
)(function* (input: {
	appDb: D1Database
	orgId: OwnerId
	memberUserId: string
	nowIso: string
}): Effect.fn.Return<
	{
		disconnectedIntegrations: Array<string>
		disconnectedMcpServers: Array<string>
	},
	unknown
> {
	const integrationRows = yield* d1(
		'orgs/offboarding.disconnectOwnLoginIntegrations.all',
		() =>
			input.appDb
				.prepare(
					`SELECT name FROM user_integrations
			 WHERE user_id = ? AND connected_by_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.orgId, input.memberUserId)
				.all<{ name: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const disconnectedIntegrations = (integrationRows.results ?? []).map(
		(row) => row.name,
	)
	if (disconnectedIntegrations.length > 0) {
		yield* d1('orgs/offboarding.disconnectOwnLoginIntegrations.run', () =>
			input.appDb
				.prepare(
					`UPDATE user_integrations
				 SET access_token_encrypted = NULL,
				     refresh_token_encrypted = NULL,
				     connected_at = NULL,
				     token_refreshed_at = NULL,
				     updated_at = ?
				 WHERE user_id = ?
				   AND connected_by_user_id = ?
				   AND deleted_at IS NULL`,
				)
				.bind(input.nowIso, input.orgId, input.memberUserId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}

	const mcpRows = yield* d1(
		'orgs/offboarding.disconnectOwnLoginIntegrations.all',
		() =>
			input.appDb
				.prepare(
					`SELECT id, name FROM mcp_server_settings
			 WHERE user_id = ? AND connected_by_user_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(input.orgId, input.memberUserId)
				.all<{ id: string; name: string }>(),
	).pipe(Effect.mapError(outboundCause))
	const disconnectedMcpServers = (mcpRows.results ?? []).map((row) => row.name)
	if (disconnectedMcpServers.length > 0) {
		yield* d1('orgs/offboarding.disconnectOwnLoginIntegrations.run', () =>
			input.appDb
				.prepare(
					`UPDATE mcp_server_settings
				 SET enabled = 0, updated_at = ?
				 WHERE user_id = ?
				   AND connected_by_user_id = ?
				   AND deleted_at IS NULL`,
				)
				.bind(input.nowIso, input.orgId, input.memberUserId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
	}

	return { disconnectedIntegrations, disconnectedMcpServers }
})

const revokeOrgBoundCredentials = Effect.fn(
	'orgs/offboarding.revokeOrgBoundCredentials',
)(function* (input: {
	appDb: D1Database
	orgId: OwnerId
	memberUserId: string
	nowIso: string
	oauthHelpers: OAuthGrantHelpers | null
}): Effect.fn.Return<
	{
		revokedOAuthGrants: number
		revokedApiTokens: number
		revokedCliBootstrapCodes: number
	},
	unknown
> {
	let revokedOAuthGrants = 0
	if (input.oauthHelpers) {
		revokedOAuthGrants = yield* revokeOAuthGrantsForOrg({
			helpers: input.oauthHelpers,
			memberUserId: input.memberUserId,
			orgId: input.orgId,
		})
	}

	// P4 stamps org_id on api_tokens and bootstrap codes. Revoke credentials
	// bound to this org for the removed member (personal org id == user id
	// still matches via org_id = memberUserId).
	let revokedApiTokens = 0
	let revokedCliBootstrapCodes = 0
	// Only org-bound tokens are revoked on leave. User-owned tokens
	// (`org_binding = 'user'`) stay; membership/grant checks deny the left org
	// on the next request.
	const tokenResult = yield* d1(
		'orgs/offboarding.revokeOrgBoundCredentials.run',
		() =>
			input.appDb
				.prepare(
					`UPDATE api_tokens
			 SET revoked_at = ?, updated_at = ?
			 WHERE user_id = ?
			   AND org_binding = 'org'
			   AND COALESCE(org_id, user_id) = ?
			   AND revoked_at IS NULL
			   AND deleted_at IS NULL`,
				)
				.bind(input.nowIso, input.nowIso, input.memberUserId, input.orgId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	revokedApiTokens = tokenResult.meta.changes ?? 0

	const bootstrap = yield* d1(
		'orgs/offboarding.revokeOrgBoundCredentials.run',
		() =>
			input.appDb
				.prepare(
					`DELETE FROM cli_credential_bootstrap_codes
			 WHERE user_id = ?
			   AND org_binding = 'org'
			   AND COALESCE(org_id, user_id) = ?`,
				)
				.bind(input.memberUserId, input.orgId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
	revokedCliBootstrapCodes = bootstrap.meta.changes ?? 0

	return {
		revokedOAuthGrants,
		revokedApiTokens,
		revokedCliBootstrapCodes,
	}
})

const applyJobDispositions = Effect.fn('orgs/offboarding.applyJobDispositions')(
	function* (input: {
		env: Env
		orgId: OwnerId
		memberUserId: string
		choices: Array<OffboardingJobChoice>
		nowIso: string
		memberLeftVoluntarily: boolean
	}): Effect.fn.Return<Array<OffboardingJobChoice>, unknown> {
		if (input.memberLeftVoluntarily) {
			// Spec §9 step 4: when a member leaves on their own, jobs keep running.
			return []
		}
		const jobsStore = jobsData(input.env)
		const applied: Array<OffboardingJobChoice> = []
		for (const choice of input.choices) {
			const job = yield* legacy(
				'orgs/offboarding.applyJobDispositions.getJobById',
				() =>
					jobsStore.getJobById({
						userId: input.orgId,
						jobId: choice.jobId,
					}),
			)
			if (!job) continue
			const createdBy = jobCreatedByUserId({
				user_id: job.user_id,
				created_by_user_id: job.created_by_user_id,
			})
			if (createdBy !== input.memberUserId) continue
			switch (choice.disposition) {
				case 'keep_running':
					applied.push(choice)
					break
				case 'cancel': {
					const updated = {
						...job.record,
						enabled: false,
						disabledReason: job.record.enabled
							? offboardingDisabledReason
							: job.record.disabledReason,
						updatedAt: input.nowIso,
					}
					yield* legacy('orgs/offboarding.applyJobDispositions.updateJob', () =>
						jobsStore.updateJob({
							userId: input.orgId,
							job: updated,
							callerContextJson: job.callerContextJson,
						}),
					)
					if (job.record.enabled) {
						yield* legacy(
							'orgs/offboarding.applyJobDispositions.recordToggleAudit',
							() =>
								recordToggleAudit({
									env: input.env,
									orgId: input.orgId,
									resource: 'job',
									resourceId: job.record.id,
									name: job.record.name,
									from: 'on',
									to: 'off',
									source: 'offboarding',
									actor: automationToggleActor(),
									reason: offboardingDisabledReason,
								}),
						)
					}
					applied.push(choice)
					break
				}
				case 'delete': {
					yield* legacy('orgs/offboarding.applyJobDispositions.deleteJob', () =>
						jobsStore.deleteJob({
							userId: input.orgId,
							jobId: choice.jobId,
						}),
					)
					yield* legacy(
						'orgs/offboarding.applyJobDispositions.recordJobAudit',
						() =>
							recordJobAudit(optionalOrgAuditWriter(input.env, null), {
								orgId: input.orgId,
								jobId: job.record.id,
								name: job.record.name,
								action: jobAuditActions.deleted,
							}),
					)
					applied.push(choice)
					break
				}
				default: {
					const exhaustive: never = choice.disposition
					return yield* Effect.fail(
						new Error(`Unhandled job disposition: ${String(exhaustive)}`),
					)
				}
			}
		}
		yield* legacy(
			'orgs/offboarding.applyJobDispositions.syncJobManagerAlarm',
			() => syncJobManagerAlarm({ env: input.env, userId: input.orgId }),
		)
		return applied
	},
)

/**
 * Remove a member from an org (or complete leave): soft-delete access rows,
 * revoke org-bound credentials, disconnect own-login integrations, and apply
 * job dispositions when an Owner removes them.
 */
export const offboardOrgMember = Effect.fn(
	'orgs/offboarding.offboardOrgMember',
)(function* (input: {
	appDb: D1Database
	env: Env
	orgId: OwnerId
	memberUserId: string
	/** When true, jobs keep running and Owners are expected to decide later. */
	memberLeftVoluntarily: boolean
	jobChoices?: Array<OffboardingJobChoice>
	oauthHelpers?: OAuthGrantHelpers | null
	now?: Date
	/**
	 * Continue when this membership was already tombstoned at `now` (a retry
	 * of the same removal). Omit it to fail if the member is already gone.
	 */
	resumeDeletedAt?: string
}): Effect.fn.Return<OffboardingResult, unknown> {
	const nowIso = (
		input.now ?? new Date(yield* Clock.currentTimeMillis)
	).toISOString()

	const graph = yield* softDeleteMembershipGraph({
		appDb: input.appDb,
		orgId: input.orgId,
		memberUserId: input.memberUserId,
		nowIso,
		resumeDeletedAt: input.resumeDeletedAt,
	})

	// Connections pinned to this org's OAuth apps end with the binding. A
	// failure here must not skip the token revocations below; it is rethrown
	// once they ran so the removal can be retried.
	let pinnedWipeError: unknown = null
	yield* Effect.gen(function* () {
		yield* legacy(
			'orgs/offboarding.offboardOrgMember.wipePinnedConnectionsForMember',
			() =>
				wipePinnedConnectionsForMember({
					env: input.env,
					orgId: input.orgId,
					personId: input.memberUserId,
					audit: optionalOrgAuditWriter(input.env, null),
				}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				const error = Cause.squash(cause)

				pinnedWipeError = error
			}),
		),
	)
	yield* legacy(
		'orgs/offboarding.offboardOrgMember.deletePersonalCredentialOrgGrantsForMember',
		() =>
			deletePersonalCredentialOrgGrantsForMember({
				db: input.appDb,
				orgId: input.orgId,
				personId: input.memberUserId,
			}),
	)
	yield* legacy(
		'orgs/offboarding.offboardOrgMember.deleteCredentialMappingsForMember',
		() =>
			deleteCredentialMappingsForMember({
				db: input.appDb,
				orgId: input.orgId,
				personId: input.memberUserId,
			}),
	)
	yield* legacy(
		'orgs/offboarding.offboardOrgMember.deleteCredentialProposalsForMember',
		() =>
			deleteCredentialProposalsForMember({
				db: input.appDb,
				orgId: input.orgId,
				personId: input.memberUserId,
			}),
	)
	yield* deleteApprovalBundlesForMember({
		db: input.appDb,
		orgId: input.orgId,
		personId: input.memberUserId,
	})

	const credentials = yield* revokeOrgBoundCredentials({
		appDb: input.appDb,
		orgId: input.orgId,
		memberUserId: input.memberUserId,
		nowIso,
		oauthHelpers: input.oauthHelpers ?? null,
	})

	const disconnected = yield* disconnectOwnLoginIntegrations({
		appDb: input.appDb,
		orgId: input.orgId,
		memberUserId: input.memberUserId,
		nowIso,
	})

	const jobDispositions = yield* applyJobDispositions({
		env: input.env,
		orgId: input.orgId,
		memberUserId: input.memberUserId,
		choices: input.jobChoices ?? [],
		nowIso,
		memberLeftVoluntarily: input.memberLeftVoluntarily,
	})
	if (pinnedWipeError) return yield* Effect.fail(pinnedWipeError)

	return {
		...graph,
		...credentials,
		...disconnected,
		jobDispositions,
	}
})
