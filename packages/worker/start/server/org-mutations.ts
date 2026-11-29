// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
	revokeOrganizationMemberInviteSchema,
	setOrganizationMemberRoleSchema,
	removeOrganizationMemberSchema,
	inviteOrganizationMemberSchema,
	createOrganizationInviteLinkSchema,
	revokeOrganizationInviteLinkSchema,
	createOrganizationTeamSchema,
	addOrganizationTeamMemberSchema,
	removeOrganizationTeamMemberSchema,
	revokeOrganizationGrantSchema,
	revokeOrganizationGrantsSchema,
	grantOrganizationReadAccessSchema,
	grantOrganizationCreateAccessSchema,
	grantOrganizationManageAccessSchema,
	grantOrganizationSubjectAccessSchema,
} from '#universal/org-people-mutations.ts'
export const setOrganizationMemberRole = createServerFn({ method: 'POST' })
	.validator(
		setOrganizationMemberRoleSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setOrganizationMemberRole } = yield* loadServerModule(
					'../../src/app/handlers/org-members.ts',
					() => import('../../src/app/handlers/org-members.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setOrganizationMemberRole', () =>
									setOrganizationMemberRole({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const removeOrganizationMember = createServerFn({ method: 'POST' })
	.validator(
		removeOrganizationMemberSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { removeOrganizationMember } = yield* loadServerModule(
					'../../src/app/handlers/org-members.ts',
					() => import('../../src/app/handlers/org-members.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('removeOrganizationMember', () =>
									removeOrganizationMember({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const inviteOrganizationMember = createServerFn({ method: 'POST' })
	.validator(
		inviteOrganizationMemberSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { inviteOrganizationMember } = yield* loadServerModule(
					'../../src/app/handlers/org-members.ts',
					() => import('../../src/app/handlers/org-members.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('inviteOrganizationMember', () =>
									inviteOrganizationMember({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const createOrganizationInviteLink = createServerFn({ method: 'POST' })
	.validator(
		createOrganizationInviteLinkSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { createOrganizationInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/org-members.ts',
					() => import('../../src/app/handlers/org-members.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('createOrganizationInviteLink', () =>
									createOrganizationInviteLink({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const revokeOrganizationInviteLink = createServerFn({ method: 'POST' })
	.validator(
		revokeOrganizationInviteLinkSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { revokeOrganizationInviteLink } = yield* loadServerModule(
					'../../src/app/handlers/org-members.ts',
					() => import('../../src/app/handlers/org-members.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('revokeOrganizationInviteLink', () =>
									revokeOrganizationInviteLink({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const createOrganizationTeam = createServerFn({ method: 'POST' })
	.validator(
		createOrganizationTeamSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { createOrganizationTeam } = yield* loadServerModule(
					'../../src/app/handlers/org-teams.ts',
					() => import('../../src/app/handlers/org-teams.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('createOrganizationTeam', () =>
									createOrganizationTeam({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const addOrganizationTeamMember = createServerFn({ method: 'POST' })
	.validator(
		addOrganizationTeamMemberSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { addOrganizationTeamMember } = yield* loadServerModule(
					'../../src/app/handlers/org-teams.ts',
					() => import('../../src/app/handlers/org-teams.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('addOrganizationTeamMember', () =>
									addOrganizationTeamMember({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const removeOrganizationTeamMember = createServerFn({ method: 'POST' })
	.validator(
		removeOrganizationTeamMemberSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { removeOrganizationTeamMember } = yield* loadServerModule(
					'../../src/app/handlers/org-teams.ts',
					() => import('../../src/app/handlers/org-teams.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('removeOrganizationTeamMember', () =>
									removeOrganizationTeamMember({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
export const revokeOrganizationGrant = createServerFn({ method: 'POST' })
	.validator(
		revokeOrganizationGrantSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { revokeOrganizationGrant } = yield* loadServerModule(
					'../../src/app/handlers/org-grants.ts',
					() => import('../../src/app/handlers/org-grants.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('revokeOrganizationGrant', () =>
									revokeOrganizationGrant({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const revokeOrganizationGrants = createServerFn({ method: 'POST' })
	.validator(
		revokeOrganizationGrantsSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { revokeOrganizationGrants } = yield* loadServerModule(
					'../../src/app/handlers/org-grants.ts',
					() => import('../../src/app/handlers/org-grants.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('revokeOrganizationGrants', () =>
									revokeOrganizationGrants({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const grantOrganizationReadAccess = createServerFn({ method: 'POST' })
	.validator(
		grantOrganizationReadAccessSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { grantOrganizationReadAccess } = yield* loadServerModule(
					'../../src/app/handlers/org-grants.ts',
					() => import('../../src/app/handlers/org-grants.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('grantOrganizationReadAccess', () =>
									grantOrganizationReadAccess({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const grantOrganizationCreateAccess = createServerFn({ method: 'POST' })
	.validator(
		grantOrganizationCreateAccessSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { grantOrganizationCreateAccess } = yield* loadServerModule(
					'../../src/app/handlers/org-grants.ts',
					() => import('../../src/app/handlers/org-grants.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('grantOrganizationCreateAccess', () =>
									grantOrganizationCreateAccess({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const grantOrganizationManageAccess = createServerFn({ method: 'POST' })
	.validator(
		grantOrganizationManageAccessSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { grantOrganizationManageAccess } = yield* loadServerModule(
					'../../src/app/handlers/org-grants.ts',
					() => import('../../src/app/handlers/org-grants.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('grantOrganizationManageAccess', () =>
									grantOrganizationManageAccess({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const revokeOrganizationMemberInvite = createServerFn({ method: 'POST' })
	.validator(
		revokeOrganizationMemberInviteSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { revokeOrganizationMemberInvite } = yield* loadServerModule(
					'../../src/app/handlers/org-members.ts',
					() => import('../../src/app/handlers/org-members.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('revokeOrganizationMemberInvite', () =>
									revokeOrganizationMemberInvite({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const grantOrganizationSubjectAccess = createServerFn({ method: 'POST' })
	.validator(
		grantOrganizationSubjectAccessSchema.extend({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { grantOrganizationSubjectAccess } = yield* loadServerModule(
					'../../src/app/handlers/org-subject-access.ts',
					() => import('../../src/app/handlers/org-subject-access.ts'),
				)
				const { requireOperationResult } = yield* loadServerModule(
					'../../src/app/operation-result.ts',
					() => import('../../src/app/operation-result.ts'),
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug } },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('grantOrganizationSubjectAccess', () =>
									grantOrganizationSubjectAccess({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)
