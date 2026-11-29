// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { z } from 'zod'
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { redirect, notFound } from '@tanstack/react-router'
import {
	connectSecretsSchema,
	connectOauthSchema,
	connectWebhookSchema,
	connectWebhookDecisionSchema,
} from '../connect-input.ts'
const context = Effect.fn('connect.context')(function* (
	path:
		| '/connect/secrets'
		| '/connect/oauth'
		| '/connect/webhook-apply'
		| '/connect/secret-set',
	input: { orgSlug?: string; search: [string, string][] },
) {
	const { withWebsiteRead, WebsiteAuthenticationError } =
		yield* loadServerModule(
			'./mutation-context.ts',
			() => import('./mutation-context.ts'),
		)
	const { loadDocumentHead } = yield* loadServerModule(
		'./document-head.ts',
		() => import('./document-head.ts'),
	)
	const search = new URLSearchParams(input.search).toString()
	const href = path + (search ? `?${search}` : '')
	return yield* Effect.catchCause(
		Effect.gen(function* () {
			return yield* withWebsiteRead(
				{ scope: input.orgSlug ? { orgSlug: input.orgSlug } : undefined },
				({ env: bindings, request, user }) =>
					Effect.sync(() => {
						return {
							bindings,
							request,
							user,
							loadDocumentHead,
							search: search ? `?${search}` : '',
						}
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
						}),
					)
				if (
					error instanceof Error &&
					error.message === 'Organization not found.'
				)
					return yield* Effect.fail(notFound())
				return yield* Effect.fail(error)
			})
		},
	)
})
export const readConnectSecrets = createServerOnlyFn(
	Effect.fn('connect.readConnectSecrets.createServerOnlyFn')(function* (
		path: '/connect/secrets' | '/connect/secret-set',
		data: z.infer<typeof connectSecretsSchema>,
	) {
		const { bindings, user, loadDocumentHead, search } = yield* context(
			path,
			data,
		)
		const [{ loadAccountSecretsSelection }, { loadPlacementApproval }] =
			yield* Effect.all(
				[
					loadServerModule(
						'../../src/app/account-secrets-data.ts',
						() => import('../../src/app/account-secrets-data.ts'),
					),
					loadServerModule(
						'../../src/app/credential-placement-approval.ts',
						() => import('../../src/app/credential-placement-approval.ts'),
					),
				],
				{ concurrency: 'unbounded' },
			)
		const [selection, placement] = yield* Effect.all(
			[
				legacy('loadAccountSecretsSelection', () =>
					loadAccountSecretsSelection({
						env: bindings,
						user,
						selectedSecretId: data.selectedSecretId,
						approval: data.approval,
					}),
				),
				path !== '/connect/secrets'
					? Effect.sync(() => null)
					: data.approval.scope !== 'user' && data.placement.length > 0
						? Effect.sync(() => ({
								placementApproval: null,
								placementApprovalError:
									'Fill placement can only be requested for your own credentials. Ask for a new link without a package or session scope.',
							}))
						: legacy('loadPlacementApproval', () =>
								loadPlacementApproval({
									env: bindings,
									user,
									names: data.approval.names,
									parts: data.placement,
									credentialId: data.placementCredentialId ?? null,
								}),
							),
			],
			{ concurrency: 'unbounded' },
		)
		const payload = placement ? { ...selection, ...placement } : selection
		return {
			payload,
			head: loadDocumentHead(
				path === '/connect/secrets' ? 'connectSecrets' : 'connectSecretSet',
				path,
				{ accountSecrets: payload },
				search,
			),
		}
	}),
)
export const loadConnectSecrets = createServerFn({ method: 'GET' })
	.validator(connectSecretsSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				return yield* readConnectSecrets('/connect/secrets', data)
			}),
		),
	)
export const loadConnectWebhookApply = createServerFn({ method: 'GET' })
	.validator(connectWebhookSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { bindings, user, loadDocumentHead, search } = yield* context(
					'/connect/webhook-apply',
					data,
				)
				const { loadConnectWebhookApplyData } = yield* loadServerModule(
					'../../src/app/connect-webhook-apply-data.ts',
					() => import('../../src/app/connect-webhook-apply-data.ts'),
				)
				const payload = yield* legacy('loadConnectWebhookApplyData', () =>
					loadConnectWebhookApplyData({
						env: bindings,
						user,
						handle: data.handle,
						fingerprint: data.fingerprint,
					}),
				)
				return {
					payload,
					head: loadDocumentHead(
						'connectWebhookApply',
						'/connect/webhook-apply',
						{ connectWebhookApply: payload },
						search,
					),
				}
			}),
		),
	)
export const loadConnectOauth = createServerFn({ method: 'GET' })
	.validator((input: z.input<typeof connectOauthSchema>) => {
		const result = connectOauthSchema.safeParse(input)
		if (!result.success) {
			if (result.error.issues.some((issue) => issue.path[0] === 'orgSlug'))
				throw notFound()
			throw result.error
		}
		return result.data
	})
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { loadConnectOauthLoaderData } = yield* loadServerModule(
					'../../src/app/handlers/connect-oauth.ts',
					() => import('../../src/app/handlers/connect-oauth.ts'),
				)
				if (!data.provider?.trim() && (data.code || data.error)) {
					const { orgSlug } = data
					if (orgSlug) {
						const { verifySession } = yield* loadServerModule(
							'./shell.ts',
							() => import('./shell.ts'),
						)
						yield* legacy('verifySession', () =>
							verifySession({ data: { orgSlug } }),
						)
					}

					const [
						{ getRequest, setResponseHeader },
						{ env },
						{ getEnv },
						{ loadDocumentHead },
					] = yield* Effect.all(
						[
							loadServerModule(
								'@tanstack/react-start/server',
								() => import('@tanstack/react-start/server'),
							),
							loadServerModule(
								'cloudflare:workers',
								() => import('cloudflare:workers'),
							),
							loadServerModule('#app/env.ts', () => import('#app/env.ts')),
							loadServerModule(
								'./document-head.ts',
								() => import('./document-head.ts'),
							),
						],
						{ concurrency: 'unbounded' },
					)
					setResponseHeader('Cache-Control', 'private, no-store')
					const payload = yield* legacy('loadConnectOauthLoaderData', () =>
						loadConnectOauthLoaderData(getEnv(env), getRequest(), data),
					)
					const search = new URLSearchParams(data.search).toString()
					return {
						payload,
						head: loadDocumentHead(
							'connectOauth',
							'/connect/oauth',
							{ connectOauth: payload },
							search ? `?${search}` : '',
						),
					}
				}
				const { bindings, request, user, loadDocumentHead, search } =
					yield* context('/connect/oauth', data)
				const payload = yield* legacy('loadConnectOauthLoaderData', () =>
					loadConnectOauthLoaderData(bindings, request, data, user),
				)
				if ('pinnedReconnectHref' in payload && payload.pinnedReconnectHref) {
					return yield* Effect.fail(
						redirect({ href: payload.pinnedReconnectHref, statusCode: 302 }),
					)
				}
				return {
					payload,
					head: loadDocumentHead(
						'connectOauth',
						'/connect/oauth',
						{ connectOauth: payload },
						search,
					),
				}
			}),
		),
	)

export const approveWebhookApply = createServerFn({ method: 'POST' })
	.validator(connectWebhookDecisionSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { approveConnectWebhookApply } = yield* loadServerModule(
					'../../src/app/connect-webhook-apply-data.ts',
					() => import('../../src/app/connect-webhook-apply-data.ts'),
				)
				const { orgSlug, handle, fingerprint } = data
				return yield* withWebsiteMutation(
					{ scope: orgSlug ? { orgSlug } : undefined },
					({ env, user }) =>
						Effect.gen(function* () {
							return yield* legacy('approveConnectWebhookApply', () =>
								approveConnectWebhookApply({ env, user, handle, fingerprint }),
							)
						}),
				)
			}),
		),
	)
export const rejectWebhookApply = createServerFn({ method: 'POST' })
	.validator(connectWebhookDecisionSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { withWebsiteMutation } = yield* loadServerModule(
					'./mutation-context.ts',
					() => import('./mutation-context.ts'),
				)
				const { rejectConnectWebhookApply } = yield* loadServerModule(
					'../../src/app/connect-webhook-apply-data.ts',
					() => import('../../src/app/connect-webhook-apply-data.ts'),
				)
				const { orgSlug, handle, fingerprint } = data
				return yield* withWebsiteMutation(
					{ scope: orgSlug ? { orgSlug } : undefined },
					({ env, user }) =>
						Effect.gen(function* () {
							return yield* legacy('rejectConnectWebhookApply', () =>
								rejectConnectWebhookApply({ env, user, handle, fingerprint }),
							)
						}),
				)
			}),
		),
	)
