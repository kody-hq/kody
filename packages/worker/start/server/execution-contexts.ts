// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { maxChainContexts } from '#universal/execution-contexts.ts'
import { routes } from '#universal/routes.ts'
import type { loadExecutionContextsScope } from '#app/handlers/execution-contexts.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const segment = z
	.string()
	.min(1)
	.max(200)
	.refine((value) => !/[\\/]/.test(value) && value !== '.' && value !== '..')
const searchEntries = z.array(z.tuple([z.string(), z.string()])).default([])
const chainEntry = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('context'), id: segment }),
	z.object({ kind: z.literal('cloud') }),
])

export const loadExecutionContextsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			contextId: segment.optional(),
			cursor: z.string().min(1).max(1024).optional(),
			search: searchEntries,
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadExecutionContextsPageData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/execution-contexts.ts',
							() => import('../../src/app/handlers/execution-contexts.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = routes.orgExecutionContexts.href({
					orgSlug: data.orgSlug,
					rest: data.contextId ?? null,
				})
				const params = new URLSearchParams(data.search)
				if (data.cursor) params.set('cursor', data.cursor)
				const search = params.size ? `?${params}` : ''
				const { bindings, request, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'execution-contexts',
					returnTo: pathname + search,
				})
				const payload = yield* legacy('loadExecutionContextsPageData', () =>
					loadExecutionContextsPageData({
						env: bindings,
						request,
						user,
						orgSlug: data.orgSlug,
						contextId: data.contextId ?? null,
						cursor: data.cursor ?? null,
					}),
				)
				if ('notFound' in payload) return yield* Effect.fail(notFound())
				return {
					payload,
					head: loadDocumentHead(
						'orgExecutionContexts',
						pathname,
						undefined,
						search,
					),
				}
			}),
		),
	)

const mutate = Effect.fn('execution-contexts.mutate')(function* <T>(
	orgSlugValue: string,
	write: (input: {
		env: Env
		request: Request
		user: Parameters<typeof loadExecutionContextsScope>[0]['user']
		orgSlug: string
	}) => Effect.Effect<T, unknown>,
) {
	const { withWebsiteMutation } = yield* loadServerModule(
		'./mutation-context.ts',
		() => import('./mutation-context.ts'),
	)
	return yield* withWebsiteMutation(
		{ scope: { orgSlug: orgSlugValue, requireMembership: false } },
		({ env, request, user }) =>
			Effect.gen(function* () {
				return yield* write({ env, request, user, orgSlug: orgSlugValue })
			}),
	)
})

export const optIntoExecutionContext = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, contextId: segment }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { optIntoExecutionContextForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('optIntoExecutionContextForUser', () =>
							optIntoExecutionContextForUser({
								...input,
								contextId: data.contextId,
							}),
						)
					}),
				)
			}),
		),
	)

export const deleteExecutionContext = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, contextId: segment }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { deleteExecutionContextForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('deleteExecutionContextForUser', () =>
							deleteExecutionContextForUser({
								...input,
								contextId: data.contextId,
							}),
						)
					}),
				)
			}),
		),
	)

export const optOutOfExecutionContext = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, contextId: segment }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { optOutOfExecutionContextForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('optOutOfExecutionContextForUser', () =>
							optOutOfExecutionContextForUser({
								...input,
								contextId: data.contextId,
							}),
						)
					}),
				)
			}),
		),
	)

export const turnOffExecutionContextCommands = createServerFn({
	method: 'POST',
})
	.validator(z.object({ orgSlug, contextId: segment }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { turnOffExecutionContextCommandsForUser } =
					yield* loadServerModule(
						'../../src/app/handlers/execution-contexts.ts',
						() => import('../../src/app/handlers/execution-contexts.ts'),
					)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('turnOffExecutionContextCommandsForUser', () =>
							turnOffExecutionContextCommandsForUser({
								...input,
								contextId: data.contextId,
							}),
						)
					}),
				)
			}),
		),
	)

/** Daemon card and desktop This machine: pause, resume, restart, update, logs. */
export const runExecutionContextDaemonAction = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug,
			contextId: segment,
			action: z.enum(['pause', 'resume', 'restart', 'update', 'logs']),
			reason: z.string().max(200).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { runExecutionContextDaemonActionForUser } =
					yield* loadServerModule(
						'../../src/app/handlers/execution-contexts.ts',
						() => import('../../src/app/handlers/execution-contexts.ts'),
					)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('runExecutionContextDaemonActionForUser', () =>
							runExecutionContextDaemonActionForUser({
								...input,
								contextId: data.contextId,
								action: data.action,
								...(data.reason ? { reason: data.reason } : {}),
							}),
						)
					}),
				)
			}),
		),
	)

export const dismissExecutionContextNotice = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug,
			contextId: segment,
			fingerprint: z.string().min(1).max(64),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { dismissExecutionContextNoticeForUser } =
					yield* loadServerModule(
						'../../src/app/handlers/execution-contexts.ts',
						() => import('../../src/app/handlers/execution-contexts.ts'),
					)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('dismissExecutionContextNoticeForUser', () =>
							dismissExecutionContextNoticeForUser({
								...input,
								contextId: data.contextId,
								fingerprint: data.fingerprint,
							}),
						)
					}),
				)
			}),
		),
	)

export const previewExecutionContextShare = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			contextId: segment,
			subject: z.discriminatedUnion('kind', [
				z.object({
					kind: z.literal('user'),
					username: z.string().trim().min(1).max(64),
				}),
				z.object({ kind: z.literal('team'), slug: segment }),
				z.object({ kind: z.literal('org') }),
			]),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { previewExecutionContextShareForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('previewExecutionContextShareForUser', () =>
							previewExecutionContextShareForUser({
								...input,
								contextId: data.contextId,
								subject: data.subject,
							}),
						)
					}),
				)
			}),
		),
	)

export const setExecutionChain = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			entries: z.array(chainEntry).max(maxChainContexts + 1),
			strict: z.boolean(),
			ifMatch: z.string().max(200).nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { setExecutionChainForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('setExecutionChainForUser', () =>
							setExecutionChainForUser({
								...input,
								entries: data.entries,
								strict: data.strict,
								ifMatch: data.ifMatch,
							}),
						)
					}),
				)
			}),
		),
	)

export const loadExecutionContextRuns = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			contextId: segment,
			cursor: z.string().max(500).optional(),
			requester: z.string().max(200).optional(),
			outcome: z.string().max(40).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteRead }, { listExecutionContextRunsForUser }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/execution-contexts.ts',
								() => import('../../src/app/handlers/execution-contexts.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					({ env, request, user }) =>
						Effect.gen(function* () {
							return yield* legacy('listExecutionContextRunsForUser', () =>
								listExecutionContextRunsForUser({
									env,
									request,
									user,
									...data,
								}),
							)
						}),
				)
			}),
		),
	)

export const cancelExecutionContextRun = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, contextId: segment, runId: segment }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { cancelExecutionContextRunForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('cancelExecutionContextRunForUser', () =>
							cancelExecutionContextRunForUser({
								...input,
								contextId: data.contextId,
								runId: data.runId,
							}),
						)
					}),
				)
			}),
		),
	)

export const loadExecutionContextAudit = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug,
			contextId: segment,
			cursor: z.string().max(500).optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [{ withWebsiteRead }, { listExecutionContextAuditForUser }] =
					yield* Effect.all(
						[
							loadServerModule(
								'./mutation-context.ts',
								() => import('./mutation-context.ts'),
							),
							loadServerModule(
								'../../src/app/handlers/execution-contexts.ts',
								() => import('../../src/app/handlers/execution-contexts.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
				return yield* withWebsiteRead(
					{ scope: { orgSlug: data.orgSlug, requireMembership: false } },
					({ env, request, user }) =>
						Effect.gen(function* () {
							return yield* legacy('listExecutionContextAuditForUser', () =>
								listExecutionContextAuditForUser({
									env,
									request,
									user,
									...data,
								}),
							)
						}),
				)
			}),
		),
	)

export const shareExecutionContext = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			contextId: segment,
			subject: z.discriminatedUnion('kind', [
				z.object({
					kind: z.literal('user'),
					username: z.string().trim().min(1).max(64),
				}),
				z.object({ kind: z.literal('team'), slug: segment }),
				z.object({
					kind: z.literal('org'),
					enabled: z.boolean().optional(),
				}),
			]),
			preset: z.enum(['use', 'contribute', 'manage']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { setExecutionContextShareForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('setExecutionContextShareForUser', () =>
							setExecutionContextShareForUser({
								...input,
								contextId: data.contextId,
								subject: data.subject,
								preset: data.preset,
							}),
						)
					}),
				)
			}),
		),
	)

export const removeExecutionContextShare = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, contextId: segment, grantId: segment }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { removeExecutionContextShareForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('removeExecutionContextShareForUser', () =>
							removeExecutionContextShareForUser({
								...input,
								contextId: data.contextId,
								grantId: data.grantId,
							}),
						)
					}),
				)
			}),
		),
	)

export const grantExecutionContextMachineAccess = createServerFn({
	method: 'POST',
})
	.validator(
		z.object({
			orgSlug,
			contextId: segment,
			capability: z.object({
				kind: z.enum(['command', 'lan']),
				name: z.string().min(1).max(200),
			}),
			subject: z.discriminatedUnion('kind', [
				z.object({
					kind: z.literal('user'),
					username: z.string().trim().min(1).max(64),
				}),
				z.object({ kind: z.literal('team'), slug: segment }),
				z.object({ kind: z.literal('org') }),
				z.object({ kind: z.literal('profile'), profileId: segment }),
			]),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { grantExecutionContextMachineAccessForUser } =
					yield* loadServerModule(
						'../../src/app/handlers/execution-contexts.ts',
						() => import('../../src/app/handlers/execution-contexts.ts'),
					)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy(
							'grantExecutionContextMachineAccessForUser',
							() =>
								grantExecutionContextMachineAccessForUser({
									...input,
									contextId: data.contextId,
									capability: data.capability,
									subject: data.subject,
								}),
						)
					}),
				)
			}),
		),
	)

export const revokeExecutionContextMachineAccess = createServerFn({
	method: 'POST',
})
	.validator(z.object({ orgSlug, contextId: segment, grantId: segment }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { revokeExecutionContextMachineAccessForUser } =
					yield* loadServerModule(
						'../../src/app/handlers/execution-contexts.ts',
						() => import('../../src/app/handlers/execution-contexts.ts'),
					)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy(
							'revokeExecutionContextMachineAccessForUser',
							() =>
								revokeExecutionContextMachineAccessForUser({
									...input,
									contextId: data.contextId,
									grantId: data.grantId,
								}),
						)
					}),
				)
			}),
		),
	)

export const redirectExecutionContextsEntry = createServerFn({ method: 'GET' })
	.validator((href: string) => {
		if (
			typeof href !== 'string' ||
			!/^\/account\/execution-contexts(?:\?[^#]*)?$/.test(href)
		)
			throw new Error('Invalid execution contexts entry URL.')
		return href
	})
	.handler(({ data: href }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteRead, WebsiteAuthenticationError } =
					yield* loadServerModule(
						'./mutation-context.ts',
						() => import('./mutation-context.ts'),
					)
				const { orgResourcePath } = yield* loadServerModule(
					'#universal/org-pages.ts',
					() => import('#universal/org-pages.ts'),
				)
				const url = new URL(href, 'https://kody.local')
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						return yield* withWebsiteRead({}, ({ user }) =>
							Effect.gen(function* () {
								return yield* Effect.fail(
									redirect({
										href:
											orgResourcePath(user.username, 'execution-contexts') +
											url.search,
										statusCode: 302,
										headers: { 'Cache-Control': 'private, no-store' },
									}),
								)
							}),
						)
					}),
					(cause1) => {
						const error = Cause.squash(cause1)
						return Effect.gen(function* () {
							if (error instanceof WebsiteAuthenticationError)
								return yield* Effect.fail(
									redirect({
										href: `/login?redirectTo=${encodeURIComponent(href)}`,
										statusCode: 302,
										headers: { 'Cache-Control': 'private, no-store' },
									}),
								)
							return yield* Effect.fail(error)
						})
					},
				)
			}),
		),
	)

const automationTarget = z.object({
	kind: z.enum(['job', 'webhook', 'subscription']),
	jobId: segment.optional(),
	packageId: segment.optional(),
	name: z.string().min(1).max(200).optional(),
})

export const loadAutomationExecution = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug, target: automationTarget }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { getAutomationExecutionForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('getAutomationExecutionForUser', () =>
							getAutomationExecutionForUser({ ...input, target: data.target }),
						)
					}),
				)
			}),
		),
	)

export const setAutomationExecution = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			target: automationTarget,
			execution: z.record(z.string(), z.unknown()).nullable(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { setAutomationExecutionForUser } = yield* loadServerModule(
					'../../src/app/handlers/execution-contexts.ts',
					() => import('../../src/app/handlers/execution-contexts.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('setAutomationExecutionForUser', () =>
							setAutomationExecutionForUser({
								...input,
								target: data.target,
								execution: data.execution,
							}),
						)
					}),
				)
			}),
		),
	)

/**
 * Desktop setup puts this machine first in the caller's personal chain unless
 * `targetOrgSlug` names another org. In that case, it attaches the personal
 * registration to that org (does not re-register) and updates only that org's
 * chain.
 */
export const putDesktopExecutionFirst = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			username: z.string().min(1),
			contextId: segment,
			replaceContextId: segment.optional(),
			// Another org to attach the personal registration to and put first in.
			targetOrgSlug: orgSlug.optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{
						attachExecutionContextForUser,
						loadExecutionContextsPageData,
						setExecutionChainForUser,
					},
					{ desktopExecutionChain },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/app/handlers/execution-contexts.ts',
							() => import('../../src/app/handlers/execution-contexts.ts'),
						),
						loadServerModule(
							'#universal/desktop-execution.ts',
							() => import('#universal/desktop-execution.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						if (input.user.username !== data.username)
							return yield* Effect.fail(
								new Error('Your account changed. Start machine setup again.'),
							)
						const page = yield* legacy('loadExecutionContextsPageData', () =>
							loadExecutionContextsPageData({
								...input,
								contextId: data.contextId,
								cursor: null,
							}),
						)
						if ('notFound' in page || !page.enabled || !page.personalOrg)
							return yield* Effect.fail(
								new Error('Set up this machine in your personal workspace.'),
							)
						const context = page.selected
						if (
							!context ||
							context.operator.handle !== data.username ||
							context.ownerOrg.slug !== data.orgSlug ||
							context.status === 'revoked'
						)
							return yield* Effect.fail(
								new Error('This machine is not registered to your account.'),
							)
						let chainOrg = input
						let chain = page.chain
						const { targetOrgSlug } = data
						if (targetOrgSlug && targetOrgSlug !== data.orgSlug) {
							chainOrg = { ...input, orgSlug: targetOrgSlug }
							const target = yield* legacy(
								'loadExecutionContextsPageData',
								() =>
									loadExecutionContextsPageData({
										...chainOrg,
										contextId: null,
										cursor: null,
									}),
							)
							if ('notFound' in target || !target.enabled || target.personalOrg)
								return yield* Effect.fail(
									new Error(
										`Execution contexts are not available in @${data.targetOrgSlug}.`,
									),
								)
							const attached = yield* legacy(
								'attachExecutionContextForUser',
								() =>
									attachExecutionContextForUser({
										...input,
										contextId: data.contextId,
										targetOrgSlug,
									}),
							)
							if (!attached.ok)
								return yield* Effect.fail(new Error(attached.message))
							chain = target.chain
						}
						const result = yield* legacy('setExecutionChainForUser', () =>
							setExecutionChainForUser({
								...chainOrg,
								...desktopExecutionChain(
									chain,
									data.contextId,
									data.replaceContextId,
								),
								ifMatch: chain.updatedAt,
							}),
						)
						if (!result.ok) return yield* Effect.fail(new Error(result.message))
						return result
					}),
				)
			}),
		),
	)
