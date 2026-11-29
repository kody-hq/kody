import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { endMemberExecutionContextLeases } from '#worker/execution-contexts/service.ts'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	getUsernameFormatValidationError,
	normalizeUsername,
} from '#worker/identity/username.ts'
import {
	addTeamMember,
	createTeam,
	deleteTeam,
	removeTeamMember,
} from '#worker/orgs/access-writes.ts'
import { isPersonalOrg } from '#worker/orgs/is-personal-org.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import { listTeams } from '#worker/orgs/org-teams-list.ts'
import {
	requireOrgPermission,
	resolvePersonId,
	resolveTeamId,
	rethrowAccessError,
} from './shared.ts'

const personalOrgTeamWriteMessage =
	'Teams belong to team organizations. Create a team organization to group people.'

const assertTeamOrg = Effect.fn('access.teams.assertTeamOrg')(function* (
	db: D1Database,
	orgId: string,
) {
	if (yield* legacy('isPersonalOrg', () => isPersonalOrg(db, orgId))) {
		return yield* Effect.fail(new McpCallerError(personalOrgTeamWriteMessage))
	}
})

const teamSummarySchema = z.object({
	id: z.string(),
	slug: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	member_count: z.number().int().nonnegative(),
})

export const teamListCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'teamList',
		contextRuns: 'allow',
		orgPermission: 'team:read',
		description:
			'List live teams in the organization this request is bound to, with live member counts.',
		keywords: ['team', 'list', 'group'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({}),
		outputSchema: z.object({
			teams: z.array(teamSummarySchema),
		}),
		handler(_args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { request, db } = yield* requireOrgPermission(
								ctx,
								'team:read',
							)
							const teams = yield* legacy('listTeams', () =>
								listTeams(db, request.org.id),
							)
							return {
								teams: teams.map((team) => ({
									id: team.id,
									slug: team.slug,
									name: team.name,
									description: team.description,
									member_count: team.memberCount,
								})),
							}
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)

export const teamCreateCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'teamCreate',
		contextRuns: 'deny',
		orgPermission: 'team:write',
		description:
			"Create a team in the organization this request is bound to. The slug is a handle unique among live teams in the organization; a deleted team's slug can be reused, and the new team starts with no grants.",
		keywords: ['team', 'create', 'group'],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			slug: z.string().min(1),
			name: z.string().min(1),
			description: z.string().optional(),
		}),
		outputSchema: z.object({
			team: z.object({
				id: z.string(),
				slug: z.string(),
				name: z.string(),
			}),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { user, request, db } = yield* requireOrgPermission(
								ctx,
								'team:write',
							)
							yield* assertTeamOrg(db, request.org.id)
							const slug = normalizeUsername(args.slug)
							const formatError = getUsernameFormatValidationError(slug)
							if (formatError)
								return yield* Effect.fail(new McpCallerError(formatError))
							const name = args.name.trim()
							if (!name)
								return yield* Effect.fail(
									new McpCallerError('Team name is required.'),
								)
							const created = yield* legacy('createTeam', () =>
								createTeam({
									db,
									orgId: request.org.id,
									slug,
									name,
									description: args.description,
									createdByUserId: user.userId,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							return {
								team: {
									id: created.id,
									slug: created.slug,
									name,
								},
							}
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)

export const teamMemberAddCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'teamMemberAdd',
		contextRuns: 'deny',
		orgPermission: 'team:write',
		requiresLivePerson: true,
		description:
			'Add an organization member to a team in the organization this request is bound to. The person must already be a live member.',
		keywords: ['team', 'member', 'add'],
		readOnly: false,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({
			team_id: z.string().min(1).optional(),
			team_slug: z.string().min(1).optional(),
			user_id: z.string().min(1).optional(),
			username: z.string().min(1).optional(),
		}),
		outputSchema: z.object({
			team_id: z.string(),
			user_id: z.string(),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { user, request, db } = yield* requireOrgPermission(
								ctx,
								'team:write',
							)
							yield* assertTeamOrg(db, request.org.id)
							const teamId = yield* resolveTeamId(db, request.org.id, {
								teamId: args.team_id,
								teamSlug: args.team_slug,
							})
							const userId = yield* resolvePersonId(db, {
								userId: args.user_id,
								username: args.username,
							})
							yield* legacy('addTeamMember', () =>
								addTeamMember({
									db,
									orgId: request.org.id,
									teamId,
									userId,
									addedByUserId: user.userId,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							return { team_id: teamId, user_id: userId }
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)

export const teamMemberRemoveCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'teamMemberRemove',
		contextRuns: 'deny',
		orgPermission: 'team:write',
		requiresLivePerson: true,
		description:
			'Remove a person from a team in the organization this request is bound to. They stay an organization member.',
		keywords: ['team', 'member', 'remove'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: z.object({
			team_id: z.string().min(1).optional(),
			team_slug: z.string().min(1).optional(),
			user_id: z.string().min(1).optional(),
			username: z.string().min(1).optional(),
		}),
		outputSchema: z.object({
			team_id: z.string(),
			user_id: z.string(),
			removed: z.literal(true),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { request, db } = yield* requireOrgPermission(
								ctx,
								'team:write',
							)
							yield* assertTeamOrg(db, request.org.id)
							const teamId = yield* resolveTeamId(db, request.org.id, {
								teamId: args.team_id,
								teamSlug: args.team_slug,
							})
							const userId = yield* resolvePersonId(db, {
								userId: args.user_id,
								username: args.username,
							})
							yield* legacy('removeTeamMember', () =>
								removeTeamMember({
									db,
									orgId: request.org.id,
									teamId,
									userId,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							yield* legacy('endMemberExecutionContextLeases', () =>
								endMemberExecutionContextLeases(ctx.env, {
									orgId: request.org.id,
									userId,
								}),
							)
							return {
								team_id: teamId,
								user_id: userId,
								removed: true as const,
							}
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)

export const teamDeleteCapability = defineDomainCapability(
	capabilityDomainNames.access,
	{
		name: 'teamDelete',
		contextRuns: 'deny',
		orgPermission: 'team:write',
		requiresLivePerson: true,
		description:
			'Delete a team in the organization this request is bound to (soft delete, audited). Pass team_id or team_slug. Its members stay organization members but lose every grant held through the team at once; the grant rows stay for history and never apply to a new team. The slug can then be reused by teamCreate.',
		keywords: ['team', 'delete', 'remove', 'group'],
		readOnly: false,
		idempotent: false,
		destructive: true,
		inputSchema: z.object({
			team_id: z.string().min(1).optional(),
			team_slug: z.string().min(1).optional(),
		}),
		outputSchema: z.object({
			team_id: z.string(),
			slug: z.string(),
			deleted: z.literal(true),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							const { request, db } = yield* requireOrgPermission(
								ctx,
								'team:write',
							)
							yield* assertTeamOrg(db, request.org.id)
							const teamId = yield* resolveTeamId(db, request.org.id, {
								teamId: args.team_id,
								teamSlug: args.team_slug,
							})
							const deleted = yield* legacy('deleteTeam', () =>
								deleteTeam({
									db,
									orgId: request.org.id,
									teamId,
									audit: orgAuditWriterFromRequest(ctx.env, request),
								}),
							)
							for (const userId of deleted.memberUserIds) {
								yield* legacy('endMemberExecutionContextLeases', () =>
									endMemberExecutionContextLeases(ctx.env, {
										orgId: request.org.id,
										userId,
									}),
								)
							}
							return {
								team_id: deleted.id,
								slug: deleted.slug,
								deleted: true as const,
							}
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						rethrowAccessError(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)
