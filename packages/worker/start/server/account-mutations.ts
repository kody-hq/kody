// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	saveSecretSchema,
	deleteSecretSchema,
	disconnectSecretSchema,
	saveOAuthAppSchema,
	connectOAuthSchema,
	exchangeOAuthTokenSchema,
} from '#universal/secret-mutations.ts'
import {
	rotateOauthAppCredentialsSchema,
	disconnectConnectionSchema,
	deleteOauthAppSchema,
	setUsageSchema,
	approvePackageSchema,
} from '#universal/integration-mutations.ts'
import { connectSecretsSchema } from '../connect-input.ts'
import { emailClassificationValues } from '#universal/email-message-view.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'

export const saveProfile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			displayName: z.string(),
			bio: z.string(),
			profileVisibility: z.enum(['public', 'private']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const { saveAccountProfile } = yield* loadServerModule(
							'../../src/app/handlers/account-profile.ts',
							() => import('../../src/app/handlers/account-profile.ts'),
						)
						return yield* legacy('saveAccountProfile', () =>
							saveAccountProfile({ ...context, body: data }),
						)
					}),
				)
			}),
		),
	)

const resourceInput = z.object({
	orgSlug: z
		.string()
		.regex(/^[a-zA-Z0-9_-]+$/)
		.optional(),
	search: z.string().default(''),
})
const secretRefreshSchema = connectSecretsSchema
	.pick({
		selectedSecretId: true,
		approval: true,
		placementCredentialId: true,
	})
	.default({
		selectedSecretId: null,
		approval: { hosts: [], names: [], scope: 'user' },
	})
const secretMutationScope = resourceInput
	.omit({ search: true })
	.extend({ refresh: secretRefreshSchema })
export const saveSecret = createServerFn({ method: 'POST' })
	.validator(
		resourceInput.omit({ search: true }).extend({ fields: saveSecretSchema }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ saveAccountSecret },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							const result = yield* legacy('saveAccountSecret', () =>
								saveAccountSecret({ ...context, ...data }),
							)
							if (
								result.status === 400 &&
								!result.data.ok &&
								'selectedSecret' in result.data
							) {
								const recovery = z
									.strictObject({
										ok: z.literal(false),
										error: z.string(),
										selectedSecret: z.strictObject({
											id: z.string(),
											name: z.string(),
										}),
									})
									.parse(result.data)
								return recovery
							}
							return requireOperationResult(result)
						}),
				)
			}),
		),
	)

export const deleteSecret = createServerFn({ method: 'POST' })
	.validator(
		resourceInput.omit({ search: true }).extend({ fields: deleteSecretSchema }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ deleteAccountSecret },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('deleteAccountSecret', () =>
									deleteAccountSecret({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const disconnectSecret = createServerFn({ method: 'POST' })
	.validator(
		resourceInput
			.omit({ search: true })
			.extend({ fields: disconnectSecretSchema }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ disconnectAccountSecret },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('disconnectAccountSecret', () =>
									disconnectAccountSecret({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const approveSecretAccess = createServerFn({ method: 'POST' })
	.validator(secretMutationScope)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ approveAccountSecretAccess },
					{ requireOperationResult, operationResult },
					{ pinnedCredentialMismatchFor },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
						loadServerModule(
							'../../src/app/credential-placement-approval.ts',
							() => import('../../src/app/credential-placement-approval.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							const mismatch = yield* legacy(
								'pinnedCredentialMismatchFor',
								() =>
									pinnedCredentialMismatchFor({
										env: context.env,
										user: context.user,
										names: data.refresh.approval.names,
										credentialId: data.refresh.placementCredentialId,
										target: data.refresh.approval,
									}),
							)
							if (mismatch) {
								return requireOperationResult(
									operationResult({ ok: false, error: mismatch }, 409),
								)
							}
							return requireOperationResult(
								yield* legacy('approveAccountSecretAccess', () =>
									approveAccountSecretAccess({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const rejectSecretAccess = createServerFn({ method: 'POST' })
	.validator(secretMutationScope)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ rejectAccountSecretAccess },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('rejectAccountSecretAccess', () =>
									rejectAccountSecretAccess({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const saveOAuthApp = createServerFn({ method: 'POST' })
	.validator(secretMutationScope.extend({ fields: saveOAuthAppSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ saveAccountOAuthApp },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('saveAccountOAuthApp', () =>
									saveAccountOAuthApp({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const connectOAuth = createServerFn({ method: 'POST' })
	.validator(secretMutationScope.extend({ fields: connectOAuthSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ connectAccountOAuth },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('connectAccountOAuth', () =>
									connectAccountOAuth({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const exchangeOAuthToken = createServerFn({ method: 'POST' })
	.validator(secretMutationScope.extend({ fields: exchangeOAuthTokenSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ exchangeAccountOAuthToken },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secrets.ts',
							() => import('../../src/app/handlers/account-secrets.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('exchangeAccountOAuthToken', () =>
									exchangeAccountOAuthToken({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

const deviceConnectStartSchema = z.object({
	provider: z.string(),
	replaceLiveConnection: z.boolean().optional(),
	platformAppSlug: z.string().nullish(),
	tokenUrl: z.string().nullish(),
	apiBaseUrl: z.string().nullish(),
	authorizeUrl: z.string().nullish(),
	deviceAuthorizationUrl: z.string().nullish(),
	clientId: z.string().nullish(),
	clientSecret: z.string().nullish(),
	usePkce: z.boolean().nullish(),
	scopes: z.array(z.string()).optional(),
	scopeSeparator: z.string().nullish(),
	extraAuthorizeParams: z.record(z.string(), z.string()).optional(),
	allowedHosts: z.array(z.string()).optional(),
	tokenExchangeStyle: z.string().nullish(),
})

const deviceConnectPollSchema = z.object({
	sessionId: z.string().min(1),
})

export const startDeviceConnect = createServerFn({ method: 'POST' })
	.validator(secretMutationScope.extend({ fields: deviceConnectStartSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { startAccountDeviceConnect }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/account-secrets.ts',
								() => import('../../src/app/handlers/account-secrets.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							const result = yield* legacy('startAccountDeviceConnect', () =>
								startAccountDeviceConnect({ ...context, ...data }),
							)
							return result.data
						}),
				)
			}),
		),
	)

export const pollDeviceConnect = createServerFn({ method: 'POST' })
	.validator(secretMutationScope.extend({ fields: deviceConnectPollSchema }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { pollAccountDeviceConnect }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/account-secrets.ts',
								() => import('../../src/app/handlers/account-secrets.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							const result = yield* legacy('pollAccountDeviceConnect', () =>
								pollAccountDeviceConnect({ ...context, ...data }),
							)
							return result.data
						}),
				)
			}),
		),
	)

export const deleteAccountMemory = createServerFn({ method: 'POST' })
	.validator(
		resourceInput.omit({ search: true }).extend({
			memoryId: z.string().trim().min(1),
			force: z.boolean(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ deleteAccountMemoryRecord },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-memories.ts',
							() => import('../../src/app/handlers/account-memories.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{
						scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined,
					},
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('deleteAccountMemoryRecord', () =>
									deleteAccountMemoryRecord({
										...context,
										memoryId: data.memoryId,
										force: data.force,
									}),
								),
							)
						}),
				)
			}),
		),
	)

export const setJobKillSwitch = createServerFn({ method: 'POST' })
	.validator(
		resourceInput
			.omit({ search: true })
			.extend({ id: z.string().trim().min(1), killSwitchEnabled: z.boolean() }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setAccountJobKillSwitch },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-jobs.ts',
							() => import('../../src/app/handlers/account-jobs.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							const result = requireOperationResult(
								yield* legacy('setAccountJobKillSwitch', () =>
									setAccountJobKillSwitch({
										...context,
										id: data.id,
										killSwitchEnabled: data.killSwitchEnabled,
									}),
								),
							)
							return result
						}),
				)
			}),
		),
	)

export const runJobNow = createServerFn({ method: 'POST' })
	.validator(
		resourceInput
			.omit({ search: true })
			.extend({ id: z.string().trim().min(1) }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ runAccountJobNow },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-jobs.ts',
							() => import('../../src/app/handlers/account-jobs.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							const result = requireOperationResult(
								yield* legacy('runAccountJobNow', () =>
									runAccountJobNow({ ...context, id: data.id }),
								),
							)
							return result
						}),
				)
			}),
		),
	)

export const cancelWorkflowRun = createServerFn({ method: 'POST' })
	.validator(
		resourceInput
			.omit({ search: true })
			.extend({ id: z.string().trim().min(1) }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ cancelAccountWorkflowRun },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-workflows.ts',
							() => import('../../src/app/handlers/account-workflows.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							const result = requireOperationResult(
								yield* legacy('cancelAccountWorkflowRun', () =>
									cancelAccountWorkflowRun({ ...context, id: data.id }),
								),
							)
							return result
						}),
				)
			}),
		),
	)
export const bindSecretProvider = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			provider: z.string(),
			packageId: z.string(),
			doorCredentialId: z.string().min(1),
			config: z.record(z.string(), z.string()).default({}),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ bindAccountSecretProvider },
					{ requireOperationResult, operationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secret-providers.ts',
							() =>
								import('../../src/app/handlers/account-secret-providers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									return requireOperationResult(
										yield* legacy('bindAccountSecretProvider', () =>
											bindAccountSecretProvider({
												...context,
												...data,
												requestUrl: context.request.url,
											}),
										),
									)
								}),
								(cause1) => {
									const error = Cause.squash(cause1)
									return Effect.sync(() => {
										return requireOperationResult(
											operationResult(
												{
													ok: false,
													error:
														error instanceof Error
															? error.message
															: 'Unable to update secret providers.',
												},
												400,
											),
										)
									})
								},
							)
						}),
				)
			}),
		),
	)

export const unbindSecretProvider = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			provider: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ unbindAccountSecretProvider },
					{ requireOperationResult, operationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secret-providers.ts',
							() =>
								import('../../src/app/handlers/account-secret-providers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									return requireOperationResult(
										yield* legacy('unbindAccountSecretProvider', () =>
											unbindAccountSecretProvider({
												...context,
												...data,
											}),
										),
									)
								}),
								(cause2) => {
									const error = Cause.squash(cause2)
									return Effect.sync(() => {
										return requireOperationResult(
											operationResult(
												{
													ok: false,
													error:
														error instanceof Error
															? error.message
															: 'Unable to update secret providers.',
												},
												400,
											),
										)
									})
								},
							)
						}),
				)
			}),
		),
	)

export const saveVaultItemCredential = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			bindingId: z.string().min(1).max(100),
			itemId: z.string().min(1).max(100),
			field: z.string().min(1).max(400),
			name: z.string().min(1).max(100),
			hosts: z.array(z.string()).min(1).max(30),
			provider: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ createAccountVaultItemCredential },
					{ requireOperationResult, operationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secret-providers.ts',
							() =>
								import('../../src/app/handlers/account-secret-providers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									return requireOperationResult(
										yield* legacy('createAccountVaultItemCredential', () =>
											createAccountVaultItemCredential({ ...context, ...data }),
										),
									)
								}),
								(cause3) => {
									const error = Cause.squash(cause3)
									return Effect.sync(() => {
										return requireOperationResult(
											operationResult(
												{
													ok: false,
													error:
														error instanceof Error
															? error.message
															: 'Unable to create the vault Key.',
												},
												400,
											),
										)
									})
								},
							)
						}),
				)
			}),
		),
	)

export const grantSecretProvider = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			provider: z.string(),
			packageId: z.string(),
			ref: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ grantAccountSecretProvider },
					{ requireOperationResult, operationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secret-providers.ts',
							() =>
								import('../../src/app/handlers/account-secret-providers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									return requireOperationResult(
										yield* legacy('grantAccountSecretProvider', () =>
											grantAccountSecretProvider({
												...context,
												...data,
											}),
										),
									)
								}),
								(cause4) => {
									const error = Cause.squash(cause4)
									return Effect.sync(() => {
										return requireOperationResult(
											operationResult(
												{
													ok: false,
													error:
														error instanceof Error
															? error.message
															: 'Unable to update secret providers.',
												},
												400,
											),
										)
									})
								},
							)
						}),
				)
			}),
		),
	)

export const revokeSecretProvider = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			provider: z.string(),
			packageId: z.string(),
			ref: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokeAccountSecretProvider },
					{ requireOperationResult, operationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-secret-providers.ts',
							() =>
								import('../../src/app/handlers/account-secret-providers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return yield* Effect.catchCause(
								Effect.gen(function* () {
									return requireOperationResult(
										yield* legacy('revokeAccountSecretProvider', () =>
											revokeAccountSecretProvider({
												...context,
												...data,
											}),
										),
									)
								}),
								(cause5) => {
									const error = Cause.squash(cause5)
									return Effect.sync(() => {
										return requireOperationResult(
											operationResult(
												{
													ok: false,
													error:
														error instanceof Error
															? error.message
															: 'Unable to update secret providers.',
												},
												400,
											),
										)
									})
								},
							)
						}),
				)
			}),
		),
	)

export const rotateOauthAppCredentials = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			input: rotateOauthAppCredentialsSchema,
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ rotateAccountOauthAppCredentials },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-integrations.ts',
							() => import('../../src/app/handlers/account-integrations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const input = data.input
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('rotateAccountOauthAppCredentials', () =>
									rotateAccountOauthAppCredentials({ ...context, ...input }),
								),
							)
						}),
				)
			}),
		),
	)

export const disconnectIntegration = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			input: disconnectConnectionSchema,
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ disconnectAccountIntegration },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-integrations.ts',
							() => import('../../src/app/handlers/account-integrations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const input = data.input
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('disconnectAccountIntegration', () =>
									disconnectAccountIntegration({
										...context,
										name: input.name,
									}),
								),
							)
						}),
				)
			}),
		),
	)

export const deleteOauthApp = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			input: deleteOauthAppSchema,
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ deleteAccountOauthApp },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-integrations.ts',
							() => import('../../src/app/handlers/account-integrations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const input = data.input
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('deleteAccountOauthApp', () =>
									deleteAccountOauthApp({ ...context, appSlug: input.appSlug }),
								),
							)
						}),
				)
			}),
		),
	)

export const setIntegrationUsage = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			input: setUsageSchema,
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setAccountIntegrationUsage },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-integrations.ts',
							() => import('../../src/app/handlers/account-integrations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const input = data.input
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setAccountIntegrationUsage', () =>
									setAccountIntegrationUsage({ ...context, ...input }),
								),
							)
						}),
				)
			}),
		),
	)

export const approveIntegrationPackage = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			input: approvePackageSchema,
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ approveAccountIntegrationPackage },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-integrations.ts',
							() => import('../../src/app/handlers/account-integrations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const input = data.input
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('approveAccountIntegrationPackage', () =>
									approveAccountIntegrationPackage({ ...context, ...input }),
								),
							)
						}),
				)
			}),
		),
	)
export const disconnectAccountProvider = createServerFn({ method: 'POST' })
	.validator(
		z.object({ provider: z.enum(['github', 'google', 'x', 'discord']) }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ disconnectAccountProvider: operation },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-connections.ts',
							() => import('../../src/app/handlers/account-connections.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('operation', () =>
								operation({ ...context, provider: data.provider }),
							),
						)
					}),
				)
			}),
		),
	)

export const syncDiscordMemberRole = createServerFn({ method: 'POST' })
	.validator(z.object({}))
	.handler(() =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ syncAccountDiscordRole: operation },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-connections.ts',
							() => import('../../src/app/handlers/account-connections.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('operation', () => operation({ ...context })),
						)
					}),
				)
			}),
		),
	)
export const addMcpServer = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			name: z.string(),
			url: z.string(),
			bearerToken: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ addAccountMcpServer },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('addAccountMcpServer', () =>
									addAccountMcpServer({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const reconnectMcpServer = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			id: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ reconnectAccountMcpServer },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('reconnectAccountMcpServer', () =>
									reconnectAccountMcpServer({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const refreshMcpServer = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			id: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ refreshAccountMcpServer },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('refreshAccountMcpServer', () =>
									refreshAccountMcpServer({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const setMcpServerEnabled = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			id: z.string(),
			enabled: z.boolean(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setAccountMcpServerEnabled },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setAccountMcpServerEnabled', () =>
									setAccountMcpServerEnabled({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const setMcpServerUsage = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			id: z.string(),
			usageMode: z.enum(['any', 'packages']),
			allowedPackageIds: z.array(z.string()),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setAccountMcpServerUsage },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setAccountMcpServerUsage', () =>
									setAccountMcpServerUsage({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const deleteMcpServer = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			id: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ deleteAccountMcpServer },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('deleteAccountMcpServer', () =>
									deleteAccountMcpServer({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const setMcpServerOAuthClient = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			id: z.string(),
			clientId: z.string(),
			clientSecret: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setAccountMcpServerOAuthClient },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('setAccountMcpServerOAuthClient', () =>
									setAccountMcpServerOAuthClient({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const removeMcpServerOAuthClient = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			id: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ removeAccountMcpServerOAuthClient },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-servers.ts',
							() => import('../../src/app/handlers/account-mcp-servers.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('removeAccountMcpServerOAuthClient', () =>
									removeAccountMcpServerOAuthClient({ ...context, ...data }),
								),
							)
						}),
				)
			}),
		),
	)

export const deleteEmailMessage = createServerFn({ method: 'POST' })
	.validator(
		resourceInput.omit({ search: true }).extend({
			messageId: z.string().trim().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ deleteAccountEmailMessage },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email.ts',
							() => import('../../src/app/handlers/account-email.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{
						scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined,
					},
					(context) =>
						Effect.gen(function* () {
							const result = requireOperationResult(
								yield* legacy('deleteAccountEmailMessage', () =>
									deleteAccountEmailMessage({
										...context,
										messageId: data.messageId,
									}),
								),
							)
							return result
						}),
				)
			}),
		),
	)

export const classifyEmailMessage = createServerFn({ method: 'POST' })
	.validator(
		resourceInput
			.omit({ search: true })
			.extend({
				messageId: z.string().trim().min(1),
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
				const [
					{ withWebsiteMutation },
					{ classifyAccountEmailMessage },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email.ts',
							() => import('../../src/app/handlers/account-email.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{
						scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined,
					},
					(context) =>
						Effect.gen(function* () {
							const result = requireOperationResult(
								yield* legacy('classifyAccountEmailMessage', () =>
									classifyAccountEmailMessage({
										...context,
										messageId: data.messageId,
										classification: data.classification,
										archived: data.archived,
									}),
								),
							)
							return result
						}),
				)
			}),
		),
	)

export const blockEmailMessageSender = createServerFn({ method: 'POST' })
	.validator(
		resourceInput.omit({ search: true }).extend({
			messageId: z.string().trim().min(1),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ blockAccountEmailSender },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email.ts',
							() => import('../../src/app/handlers/account-email.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{
						scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined,
					},
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('blockAccountEmailSender', () =>
									blockAccountEmailSender({
										...context,
										messageId: data.messageId,
									}),
								),
							)
						}),
				)
			}),
		),
	)

export const addEmailDestination = createServerFn({ method: 'POST' })
	.validator(z.object({ email: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ addAccountEmailDestination },
					{ requireOperationResult },
					{ setResponseHeader },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email-destinations.ts',
							() =>
								import('../../src/app/handlers/account-email-destinations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('addAccountEmailDestination', () =>
							addAccountEmailDestination({
								...context,
								email: data.email,
							}),
						)
						new Headers(result.headers).forEach((value, key) =>
							setResponseHeader(key, value),
						)
						return requireOperationResult(result)
					}),
				)
			}),
		),
	)

export const resendEmailDestination = createServerFn({ method: 'POST' })
	.validator(z.object({ destinationId: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ resendAccountEmailDestination },
					{ requireOperationResult },
					{ setResponseHeader },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email-destinations.ts',
							() =>
								import('../../src/app/handlers/account-email-destinations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('resendAccountEmailDestination', () =>
							resendAccountEmailDestination({
								...context,
								destinationId: data.destinationId,
							}),
						)
						new Headers(result.headers).forEach((value, key) =>
							setResponseHeader(key, value),
						)
						return requireOperationResult(result)
					}),
				)
			}),
		),
	)

export const setDefaultEmailDestination = createServerFn({ method: 'POST' })
	.validator(z.object({ destinationId: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ setDefaultAccountEmailDestination },
					{ requireOperationResult },
					{ setResponseHeader },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email-destinations.ts',
							() =>
								import('../../src/app/handlers/account-email-destinations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy(
							'setDefaultAccountEmailDestination',
							() =>
								setDefaultAccountEmailDestination({
									...context,
									destinationId: data.destinationId,
								}),
						)
						new Headers(result.headers).forEach((value, key) =>
							setResponseHeader(key, value),
						)
						return requireOperationResult(result)
					}),
				)
			}),
		),
	)

export const removeEmailDestination = createServerFn({ method: 'POST' })
	.validator(z.object({ destinationId: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ removeAccountEmailDestination },
					{ requireOperationResult },
					{ setResponseHeader },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email-destinations.ts',
							() =>
								import('../../src/app/handlers/account-email-destinations.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						const result = yield* legacy('removeAccountEmailDestination', () =>
							removeAccountEmailDestination({
								...context,
								destinationId: data.destinationId,
							}),
						)
						new Headers(result.headers).forEach((value, key) =>
							setResponseHeader(key, value),
						)
						return requireOperationResult(result)
					}),
				)
			}),
		),
	)

export const updateAvatar = createServerFn({ method: 'POST' })
	.validator((data: FormData) => {
		if (!(data instanceof FormData))
			throw new Error('Expected avatar form data.')
		const avatar = data.get('avatar')
		if (data.get('remove') !== 'true' && !(avatar instanceof File))
			throw new Error('Avatar file is required.')
		return data
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { updateAccountAvatar }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/account-avatar.ts',
								() => import('../../src/app/handlers/account-avatar.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return yield* legacy('updateAccountAvatar', () =>
							updateAccountAvatar({
								...context,
								avatar:
									data.get('remove') === 'true'
										? null
										: (data.get('avatar') as File),
							}),
						)
					}),
				)
			}),
		),
	)

export const revokeConnectedAgent = createServerFn({ method: 'POST' })
	.validator(
		resourceInput
			.omit({ search: true })
			.extend({ clientId: z.string().trim().min(1) }),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokeAccountConnectedAgent },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-connected-agents.ts',
							() =>
								import('../../src/app/handlers/account-connected-agents.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('revokeAccountConnectedAgent', () =>
									revokeAccountConnectedAgent({
										...context,
										clientId: data.clientId,
									}),
								),
							)
						}),
				)
			}),
		),
	)

export const continueMcpAuthorization = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			serverId: z.string().min(1),
			token: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{
						loadConsentContext,
						isConsentRefusal,
						continueMcpServerAuthorization,
					},
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/org-mcp-server-authorize.ts',
							() =>
								import('../../src/app/handlers/org-mcp-server-authorize.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					(context) =>
						Effect.gen(function* () {
							const consent = yield* legacy('loadConsentContext', () =>
								loadConsentContext({
									...context,
									params: { orgSlug: data.orgSlug, serverId: data.serverId },
								}),
							)
							if (isConsentRefusal(consent))
								return yield* Effect.fail(
									new Error(
										consent.kind === 'signed-out'
											? 'Please sign in again.'
											: consent.title,
									),
								)
							return (yield* legacy('continueMcpServerAuthorization', () =>
								continueMcpServerAuthorization({
									env: context.env,
									context: consent,
									token: data.token,
								}),
							)).data
						}),
				)
			}),
		),
	)
export const recordWaitingClick = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
			cardId: z.string(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ sanitizeWaitingCardId },
					{ recordOnboardingFunnelEvent },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'#universal/onboarding-funnel.ts',
							() => import('#universal/onboarding-funnel.ts'),
						),
						loadServerModule(
							'#worker/identity/onboarding-funnel.ts',
							() => import('#worker/identity/onboarding-funnel.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const cardId = sanitizeWaitingCardId(data.cardId)
				if (!cardId) return yield* Effect.fail(new Error('Unknown card.'))
				return yield* withWebsiteMutation(
					{
						scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined,
					},
					({ env, user }) =>
						Effect.sync(() => {
							recordOnboardingFunnelEvent(env, {
								stage: 'waiting_card_clicked',
								userId: user.mcpUser.userId,
								dimension: cardId,
							})
							return { ok: true }
						}),
				)
			}),
		),
	)
export const updateExperiments = createServerFn({ method: 'POST' })
	.validator(z.object({ experimentsOptIn: z.boolean() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ saveExperimentsPreference },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-experiments.ts',
							() => import('../../src/app/handlers/account-experiments.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('saveExperimentsPreference', () =>
								saveExperimentsPreference({
									...context,
									experimentsOptIn: data.experimentsOptIn,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const revokeConnectedApp = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			appKey: z.string().trim().min(1).max(300),
			disconnectCredentialIds: z
				.array(z.string().trim().min(1).max(300))
				.max(20)
				.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokeAccountConnectedApp },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-connected-apps.ts',
							() => import('../../src/app/handlers/account-connected-apps.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('revokeAccountConnectedApp', () =>
								revokeAccountConnectedApp({ ...context, ...data }),
							),
						)
					}),
				)
			}),
		),
	)

export const removeConnectedAppRunApproval = createServerFn({ method: 'POST' })
	.validator(z.object({ packageId: z.string().trim().min(1).max(300) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteMutation }, { removePackageAppRunApproval }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/package-app-run-consent.ts',
								() => import('../../src/app/package-app-run-consent.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteMutation({}, ({ env, user }) =>
					Effect.gen(function* () {
						yield* legacy('removePackageAppRunApproval', () =>
							removePackageAppRunApproval(
								env.APP_DB,
								user.mcpUser.userId,
								data.packageId,
							),
						)
						return { ok: true as const }
					}),
				)
			}),
		),
	)

export const revokeConnectedAppScope = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			appKey: z.string().trim().min(1).max(300),
			scope: z.string().trim().min(1).max(260),
			disconnectCredentialIds: z
				.array(z.string().trim().min(1).max(300))
				.max(20)
				.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokeAccountConnectedAppScope },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-connected-apps.ts',
							() => import('../../src/app/handlers/account-connected-apps.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('revokeAccountConnectedAppScope', () =>
								revokeAccountConnectedAppScope({ ...context, ...data }),
							),
						)
					}),
				)
			}),
		),
	)

export const revokeConnectedAppAgent = createServerFn({ method: 'POST' })
	.validator(z.object({ clientId: z.string().trim().min(1).max(300) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokeAccountConnectedAppAgent },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-connected-apps.ts',
							() => import('../../src/app/handlers/account-connected-apps.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('revokeAccountConnectedAppAgent', () =>
								revokeAccountConnectedAppAgent({
									...context,
									clientId: data.clientId,
								}),
							),
						)
					}),
				)
			}),
		),
	)

export const createMcpOauthClient = createServerFn({ method: 'POST' })
	.validator(z.object({ label: z.string(), redirectUris: z.string() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ createAccountMcpOauthClient },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-oauth-clients.ts',
							() =>
								import('../../src/app/handlers/account-mcp-oauth-clients.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('createAccountMcpOauthClient', () =>
								createAccountMcpOauthClient({ ...context, ...data }),
							),
						)
					}),
				)
			}),
		),
	)

export const revokeMcpOauthClient = createServerFn({ method: 'POST' })
	.validator(z.object({ id: z.string().trim().min(1) }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ revokeAccountMcpOauthClient },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-mcp-oauth-clients.ts',
							() =>
								import('../../src/app/handlers/account-mcp-oauth-clients.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation({}, (context) =>
					Effect.gen(function* () {
						return requireOperationResult(
							yield* legacy('revokeAccountMcpOauthClient', () =>
								revokeAccountMcpOauthClient({ ...context, ...data }),
							),
						)
					}),
				)
			}),
		),
	)

export const resumeOutboundEmailDelivery = createServerFn({ method: 'POST' })
	.validator(
		z.strictObject({
			orgSlug: z
				.string()
				.regex(/^[a-zA-Z0-9_-]+$/)
				.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ withWebsiteMutation },
					{ resumeAccountOutboundDelivery },
					{ requireOperationResult },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./mutation-context.ts',
							() => import('./mutation-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/account-email.ts',
							() => import('../../src/app/handlers/account-email.ts'),
						),
						loadServerModule(
							'../../src/app/operation-result.ts',
							() => import('../../src/app/operation-result.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* withWebsiteMutation(
					{ scope: data.orgSlug ? { orgSlug: data.orgSlug } : undefined },
					(context) =>
						Effect.gen(function* () {
							return requireOperationResult(
								yield* legacy('resumeAccountOutboundDelivery', () =>
									resumeAccountOutboundDelivery(context),
								),
							)
						}),
				)
			}),
		),
	)
