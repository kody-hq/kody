// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { adminCodemodRunInputSchema } from '#universal/admin-codemod-input.ts'
import {
	providerMarkSaveSchema,
	platformIntegrationSaveSchema,
	adminProviderDeleteSchema,
} from '#universal/admin-provider-mutations.ts'
import {
	setGlobalFeatureFlagSchema,
	setFeatureFlagOverrideSchema,
	clearFeatureFlagOverrideSchema,
	setFeatureFlagOrgOverrideSchema,
	clearFeatureFlagOrgOverrideSchema,
	deleteStaleFlagSchema,
	reservedUsernamesSchema,
	addAppStarterSchema,
	updateAppStarterSchema,
	removeAppStarterSchema,
	reorderAppStartersSchema,
} from '#universal/admin-setting-mutations.ts'
import {
	assignAdminUserRoleSchema,
	removeAdminUserRoleSchema,
	suspendAdminUserSchema,
	unsuspendAdminUserSchema,
	resumeAdminUserEmailSchema,
	verifyAdminUserEmailSchema,
	mintAdminUserVerificationUrlSchema,
	verifyAdminUserEmailDestinationSchema,
	createAdminUserSchema,
} from '#universal/admin-user-mutations.ts'
import { emailClassificationValues } from '#universal/email-message-view.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const setAdminGlobalFeatureFlag = createServerFn({ method: 'POST' })
	.validator(setGlobalFeatureFlagSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setAdminGlobalFeatureFlag } = yield* loadServerModule(
					'../../src/admin/feature-flags-operations.ts',
					() => import('../../src/admin/feature-flags-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('setAdminGlobalFeatureFlag', () =>
							setAdminGlobalFeatureFlag({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const setAdminFeatureFlagOverride = createServerFn({ method: 'POST' })
	.validator(setFeatureFlagOverrideSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setAdminFeatureFlagOverride } = yield* loadServerModule(
					'../../src/admin/feature-flags-operations.ts',
					() => import('../../src/admin/feature-flags-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('setAdminFeatureFlagOverride', () =>
							setAdminFeatureFlagOverride({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const setAdminFeatureFlagOrgOverride = createServerFn({ method: 'POST' })
	.validator(setFeatureFlagOrgOverrideSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setAdminFeatureFlagOrgOverride } = yield* loadServerModule(
					'../../src/admin/feature-flags-operations.ts',
					() => import('../../src/admin/feature-flags-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('setAdminFeatureFlagOrgOverride', () =>
							setAdminFeatureFlagOrgOverride({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const clearAdminFeatureFlagOrgOverride = createServerFn({
	method: 'POST',
})
	.validator(clearFeatureFlagOrgOverrideSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { clearAdminFeatureFlagOrgOverride } = yield* loadServerModule(
					'../../src/admin/feature-flags-operations.ts',
					() => import('../../src/admin/feature-flags-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('clearAdminFeatureFlagOrgOverride', () =>
							clearAdminFeatureFlagOrgOverride({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const clearAdminFeatureFlagOverride = createServerFn({ method: 'POST' })
	.validator(clearFeatureFlagOverrideSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { clearAdminFeatureFlagOverride } = yield* loadServerModule(
					'../../src/admin/feature-flags-operations.ts',
					() => import('../../src/admin/feature-flags-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('clearAdminFeatureFlagOverride', () =>
							clearAdminFeatureFlagOverride({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const deleteAdminStaleFeatureFlag = createServerFn({ method: 'POST' })
	.validator(deleteStaleFlagSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteAdminStaleFeatureFlag } = yield* loadServerModule(
					'../../src/admin/feature-flags-operations.ts',
					() => import('../../src/admin/feature-flags-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('deleteAdminStaleFeatureFlag', () =>
							deleteAdminStaleFeatureFlag({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const addAdminReservedUsernames = createServerFn({ method: 'POST' })
	.validator(reservedUsernamesSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { addAdminReservedUsernames } = yield* loadServerModule(
					'../../src/admin/reserved-usernames-operations.ts',
					() => import('../../src/admin/reserved-usernames-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('addAdminReservedUsernames', () =>
							addAdminReservedUsernames({
								request,
								env,
								usernames: data.usernames,
							}),
						)
					}),
				)
			}),
		),
	)

export const removeAdminReservedUsernames = createServerFn({ method: 'POST' })
	.validator(reservedUsernamesSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { removeAdminReservedUsernames } = yield* loadServerModule(
					'../../src/admin/reserved-usernames-operations.ts',
					() => import('../../src/admin/reserved-usernames-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('removeAdminReservedUsernames', () =>
							removeAdminReservedUsernames({
								request,
								env,
								usernames: data.usernames,
							}),
						)
					}),
				)
			}),
		),
	)

export const saveAdminProviderMark = createServerFn({ method: 'POST' })
	.validator(providerMarkSaveSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { saveAdminProviderMark }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/admin/provider-marks-operations.ts',
								() => import('../../src/admin/provider-marks-operations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('saveAdminProviderMark', () =>
							saveAdminProviderMark({ env, request, data }),
						)
					}),
				)
			}),
		),
	)

export const deleteAdminProviderMark = createServerFn({ method: 'POST' })
	.validator(adminProviderDeleteSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { deleteAdminProviderMark }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/admin/provider-marks-operations.ts',
								() => import('../../src/admin/provider-marks-operations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('deleteAdminProviderMark', () =>
							deleteAdminProviderMark({ env, request, slug: data.slug }),
						)
					}),
				)
			}),
		),
	)

export const saveAdminPlatformIntegration = createServerFn({ method: 'POST' })
	.validator(platformIntegrationSaveSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { saveAdminPlatformIntegration }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/admin/platform-integrations-operations.ts',
								() =>
									import('../../src/admin/platform-integrations-operations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('saveAdminPlatformIntegration', () =>
							saveAdminPlatformIntegration({ env, request, data }),
						)
					}),
				)
			}),
		),
	)

export const deleteAdminPlatformIntegration = createServerFn({ method: 'POST' })
	.validator(adminProviderDeleteSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { deleteAdminPlatformIntegration }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/admin/platform-integrations-operations.ts',
								() =>
									import('../../src/admin/platform-integrations-operations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('deleteAdminPlatformIntegration', () =>
							deleteAdminPlatformIntegration({ env, request, slug: data.slug }),
						)
					}),
				)
			}),
		),
	)

export const dismissAdminCommunityReport = createServerFn({ method: 'POST' })
	.validator(
		z.object({ reportId: z.string().min(1), note: z.string().optional() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { dismissAdminCommunityReport } = yield* loadServerModule(
					'../../src/admin/community-reports-operations.ts',
					() => import('../../src/admin/community-reports-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('dismissAdminCommunityReport', () =>
							dismissAdminCommunityReport({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const delistAdminCommunityReport = createServerFn({ method: 'POST' })
	.validator(
		z.object({ reportId: z.string().min(1), note: z.string().optional() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { delistAdminCommunityReport } = yield* loadServerModule(
					'../../src/admin/community-reports-operations.ts',
					() => import('../../src/admin/community-reports-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('delistAdminCommunityReport', () =>
							delistAdminCommunityReport({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const deleteAdminCommunityReport = createServerFn({ method: 'POST' })
	.validator(
		z.object({ reportId: z.string().min(1), note: z.string().optional() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteAdminCommunityReport } = yield* loadServerModule(
					'../../src/admin/community-reports-operations.ts',
					() => import('../../src/admin/community-reports-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('deleteAdminCommunityReport', () =>
							deleteAdminCommunityReport({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const banAdminReportReporter = createServerFn({ method: 'POST' })
	.validator(
		z.object({ reportId: z.string().min(1), note: z.string().optional() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { banAdminReportReporter } = yield* loadServerModule(
					'../../src/admin/community-reports-operations.ts',
					() => import('../../src/admin/community-reports-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('banAdminReportReporter', () =>
							banAdminReportReporter({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const banAdminReportOwner = createServerFn({ method: 'POST' })
	.validator(
		z.object({ reportId: z.string().min(1), note: z.string().optional() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { banAdminReportOwner } = yield* loadServerModule(
					'../../src/admin/community-reports-operations.ts',
					() => import('../../src/admin/community-reports-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('banAdminReportOwner', () =>
							banAdminReportOwner({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const deleteAdminSystemEmail = createServerFn({ method: 'POST' })
	.validator(z.object({ messageId: z.string() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { deleteAdminSystemEmail } = yield* loadServerModule(
					'../../src/admin/system-email-operations.ts',
					() => import('../../src/admin/system-email-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('deleteAdminSystemEmail', () =>
							deleteAdminSystemEmail({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const classifyAdminSystemEmail = createServerFn({ method: 'POST' })
	.validator(
		z
			.object({
				messageId: z.string(),
				classification: z.enum(emailClassificationValues).optional(),
				archived: z.boolean().optional(),
			})
			.refine(
				(value) =>
					value.classification !== undefined || value.archived !== undefined,
				'Provide classification, archived, or both.',
			),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { classifyAdminSystemEmail } = yield* loadServerModule(
					'../../src/admin/system-email-operations.ts',
					() => import('../../src/admin/system-email-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('classifyAdminSystemEmail', () =>
							classifyAdminSystemEmail({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const blockAdminSystemEmailSender = createServerFn({ method: 'POST' })
	.validator(z.object({ messageId: z.string() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { blockAdminSystemEmailSender } = yield* loadServerModule(
					'../../src/admin/system-email-operations.ts',
					() => import('../../src/admin/system-email-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ env, request }) =>
					Effect.gen(function* () {
						return yield* legacy('blockAdminSystemEmailSender', () =>
							blockAdminSystemEmailSender({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const assignAdminUserRole = createServerFn({ method: 'POST' })
	.validator(assignAdminUserRoleSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { assignAdminUserRole } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('assignAdminUserRole', () =>
							assignAdminUserRole({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const removeAdminUserRole = createServerFn({ method: 'POST' })
	.validator(removeAdminUserRoleSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { removeAdminUserRole } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('removeAdminUserRole', () =>
							removeAdminUserRole({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const suspendAdminUser = createServerFn({ method: 'POST' })
	.validator(suspendAdminUserSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setAdminUserSuspension } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('setAdminUserSuspension', () =>
							setAdminUserSuspension({
								env,
								request,
								...data,
								suspended: true,
							}),
						)
					}),
				)
			}),
		),
	)
export const unsuspendAdminUser = createServerFn({ method: 'POST' })
	.validator(unsuspendAdminUserSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { setAdminUserSuspension } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('setAdminUserSuspension', () =>
							setAdminUserSuspension({
								env,
								request,
								...data,
								suspended: false,
							}),
						)
					}),
				)
			}),
		),
	)
export const resumeAdminUserEmail = createServerFn({ method: 'POST' })
	.validator(resumeAdminUserEmailSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { resumeAdminUserEmail } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('resumeAdminUserEmail', () =>
							resumeAdminUserEmail({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const verifyAdminUserEmail = createServerFn({ method: 'POST' })
	.validator(verifyAdminUserEmailSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { verifyAdminUserEmail } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('verifyAdminUserEmail', () =>
							verifyAdminUserEmail({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const mintAdminUserVerificationUrl = createServerFn({ method: 'POST' })
	.validator(mintAdminUserVerificationUrlSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { mintAdminUserVerificationUrl } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('mintAdminUserVerificationUrl', () =>
							mintAdminUserVerificationUrl({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const verifyAdminUserEmailDestination = createServerFn({
	method: 'POST',
})
	.validator(verifyAdminUserEmailDestinationSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { verifyAdminUserEmailDestination } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('verifyAdminUserEmailDestination', () =>
							verifyAdminUserEmailDestination({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const createAdminUser = createServerFn({ method: 'POST' })
	.validator(createAdminUserSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { createAdminUser } = yield* loadServerModule(
					'../../src/admin/users-operations.ts',
					() => import('../../src/admin/users-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('createAdminUser', () =>
							createAdminUser({ env, request, ...data }),
						)
					}),
				)
			}),
		),
	)
export const adminCodemodRun = createServerFn({ method: 'POST' })
	.validator(adminCodemodRunInputSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { adminCodemodsRun }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/admin/codemods-operations.ts',
								() => import('../../src/admin/codemods-operations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('adminCodemodsRun', () =>
							adminCodemodsRun({
								env,
								request,
								url: new URL('/admin/codemods', request.url),
								body: data,
							}),
						)
					}),
				)
			}),
		),
	)

export const adminCodemodRunStop = createServerFn({ method: 'POST' })
	.validator(z.record(z.string(), z.unknown()))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { adminCodemodsRunStop }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/admin/codemods-operations.ts',
								() => import('../../src/admin/codemods-operations.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('adminCodemodsRunStop', () =>
							adminCodemodsRunStop({
								env,
								request,
								url: new URL('/admin/codemods', request.url),
								body: data,
							}),
						)
					}),
				)
			}),
		),
	)

export const addAdminAppStarter = createServerFn({ method: 'POST' })
	.validator(addAppStarterSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { addAdminAppStarter } = yield* loadServerModule(
					'../../src/admin/app-starters-operations.ts',
					() => import('../../src/admin/app-starters-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('addAdminAppStarter', () =>
							addAdminAppStarter({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const updateAdminAppStarter = createServerFn({ method: 'POST' })
	.validator(updateAppStarterSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { updateAdminAppStarter } = yield* loadServerModule(
					'../../src/admin/app-starters-operations.ts',
					() => import('../../src/admin/app-starters-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('updateAdminAppStarter', () =>
							updateAdminAppStarter({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const removeAdminAppStarter = createServerFn({ method: 'POST' })
	.validator(removeAppStarterSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { removeAdminAppStarter } = yield* loadServerModule(
					'../../src/admin/app-starters-operations.ts',
					() => import('../../src/admin/app-starters-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('removeAdminAppStarter', () =>
							removeAdminAppStarter({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)

export const reorderAdminAppStarters = createServerFn({ method: 'POST' })
	.validator(reorderAppStartersSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { reorderAdminAppStarters } = yield* loadServerModule(
					'../../src/admin/app-starters-operations.ts',
					() => import('../../src/admin/app-starters-operations.ts'),
				)
				return yield* withWebsiteMutation({}, ({ request, env }) =>
					Effect.gen(function* () {
						return yield* legacy('reorderAdminAppStarters', () =>
							reorderAdminAppStarters({ request, env, fields: data }),
						)
					}),
				)
			}),
		),
	)
