// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	adminStableOwnerId,
	auditAdminCapabilityInvocation,
	stableUserIdSchema,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1 } from '@kody-internal/shared/effect/outbound.ts'
/**
 * soft-delete-read-filter: opt-out
 *
 * Admin restore must read tombstoned orgs (and check personal-org ownership
 * across soft-deleted person rows) before calling restoreOrg.
 */
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { FreeOrgLimitError } from '#worker/orgs/billing.ts'
import {
	OrgRestoreNoOwnerError,
	OrgRestoreWindowExpiredError,
	restoreOrg,
} from '#worker/orgs/soft-delete.ts'

const inputSchema = z.object({
	org_id: stableUserIdSchema.describe(
		'Soft-deleted organization id (orgs.id) to restore.',
	),
	reason: z
		.string()
		.min(10)
		.describe(
			'Audit reason for restoring on behalf of former Owners, at least 10 characters.',
		),
})

const outputSchema = z.object({
	orgId: z.string(),
	slug: z.string(),
	restoredAt: z.string(),
})

/**
 * Operator restore when the former Owner cannot use the account UI (support
 * recovery). Does not require the admin to have been an Owner; still refuses
 * after the 30-day window and free-org cap checks inside {@link restoreOrg}.
 */
export const adminOrgRestoreCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminOrgRestore',
		contextRuns: 'deny',
		description:
			'Restore a soft-deleted organization within the 30-day retention window as a site admin. Prefer the owner-facing Organizations restore UI when the former Owner can act. Admin-only and destructive.',
		keywords: [
			'admin',
			'org',
			'restore',
			'undelete',
			'soft delete',
			'recovery',
		],
		destructive: true,
		inputSchema,
		outputSchema,
		handler(args, ctx) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminOrgRestore',
					Effect.gen(function* () {
						const orgId = adminStableOwnerId(args.org_id) as OwnerId
						const org = yield* d1('admin-org-restore.select_orgs', () =>
							ctx.env.APP_DB.prepare(
								`SELECT slug, deleted_at FROM orgs WHERE id = ?`,
							)
								.bind(orgId)
								.first<{ slug: string; deleted_at: string | null }>(),
						)
						if (!org) {
							return yield* Effect.fail(
								new McpCallerError('Organization not found.'),
							)
						}
						if (!org.deleted_at) {
							return yield* Effect.fail(
								new McpCallerError('That organization is not soft-deleted.'),
							)
						}
						// Refuse personal orgs: those restore with the person account.
						const personal = yield* d1('admin-org-restore.select_users', () =>
							ctx.env.APP_DB.prepare(
								`SELECT 1 AS ok FROM users
						 WHERE stable_user_id = ? OR personal_org_id = ?`,
							)
								.bind(orgId, orgId)
								.first<{ ok: number }>(),
						)
						if (personal) {
							return yield* Effect.fail(
								new McpCallerError(
									'Personal organizations restore with the account, not adminOrgRestore.',
								),
							)
						}
						return yield* Effect.gen(function* () {
							const restored = yield* legacy('restoreOrg', () =>
								restoreOrg({
									env: ctx.env,
									orgId,
									actorUserId: ctx.callerContext.user?.userId ?? null,
									actorUsername: ctx.callerContext.user?.username ?? null,
								}),
							)
							return {
								orgId: restored.orgId,
								slug: org.slug,
								restoredAt: restored.restoredAt,
							}
						}).pipe(
							catchThrown((error) =>
								Effect.gen(function* () {
									if (error instanceof OrgRestoreWindowExpiredError) {
										return yield* Effect.fail(
											new McpCallerError(
												'The 30-day restore window for this organization has expired.',
											),
										)
									}
									if (error instanceof OrgRestoreNoOwnerError) {
										return yield* Effect.fail(
											new McpCallerError(
												'No Owner of this organization is left to restore it with, so its members could not manage it. Restore refused.',
											),
										)
									}
									if (error instanceof FreeOrgLimitError) {
										return yield* Effect.fail(new McpCallerError(error.message))
									}
									if (
										error instanceof Error &&
										error.message === 'org_not_deleted'
									) {
										return yield* Effect.fail(
											new McpCallerError(
												'That organization is not soft-deleted.',
											),
										)
									}
									if (
										error instanceof Error &&
										error.message === 'org_restore_race'
									) {
										return yield* Effect.fail(
											new McpCallerError(
												'That organization was already restored. Try again.',
											),
										)
									}
									return yield* Effect.fail(error)
								}),
							),
						)
					}),
					{
						successReason: (result) =>
							`org_id=${result.orgId};slug=${result.slug};reason=${args.reason}`,
					},
				),
			)
		},
	},
)
