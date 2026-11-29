// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { routes } from '#universal/routes.ts'
import type { loadProfilesPageData } from '#app/handlers/profiles.ts'

const orgSlug = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const id = z.string().min(1).max(200)
const isoTime = z.string().datetime({ offset: true })
const grant = z.object({
	resourceType: z.string().min(1).max(64),
	resourceId: id,
	permissions: z.array(z.string().min(1).max(64)).min(1).max(64),
})

export const loadProfilesPage = createServerFn({ method: 'GET' })
	.validator(z.object({ orgSlug, members: z.enum(['all']).optional() }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ loadProfilesPageData },
					{ loadDocumentHead },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'../../src/app/handlers/profiles.ts',
							() => import('../../src/app/handlers/profiles.ts'),
						),
						loadServerModule(
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const pathname = routes.orgProfiles.href({ orgSlug: data.orgSlug })
				const search = data.members ? `?members=${data.members}` : ''
				const { bindings, request, user } = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'profiles',
					returnTo: pathname + search,
				})
				const payload = yield* legacy('loadProfilesPageData', () =>
					loadProfilesPageData({
						env: bindings,
						request,
						user,
						orgSlug: data.orgSlug,
						allMembers: data.members === 'all',
					}),
				)
				if ('notFound' in payload) return yield* Effect.fail(notFound())
				return {
					payload,
					head: loadDocumentHead('orgProfiles', pathname, undefined, search),
				}
			}),
		),
	)

const mutate = Effect.fn('profiles.mutate')(function* <T>(
	orgSlugValue: string,
	write: (input: {
		env: Env
		request: Request
		user: Parameters<typeof loadProfilesPageData>[0]['user']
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

export const createProfile = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			name: z.string().min(1).max(63),
			parentProfileId: id.nullable(),
			expiresAt: isoTime.nullable(),
			grants: z.array(grant).max(50),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { createProfileForUser } = yield* loadServerModule(
					'../../src/app/handlers/profiles.ts',
					() => import('../../src/app/handlers/profiles.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('createProfileForUser', () =>
							createProfileForUser({
								...input,
								name: data.name,
								parentProfileId: data.parentProfileId,
								expiresAt: data.expiresAt,
								grants: data.grants,
							}),
						)
					}),
				)
			}),
		),
	)

export const shortenProfileExpiry = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, profileId: id, expiresAt: isoTime }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { shortenProfileExpiryForUser } = yield* loadServerModule(
					'../../src/app/handlers/profiles.ts',
					() => import('../../src/app/handlers/profiles.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('shortenProfileExpiryForUser', () =>
							shortenProfileExpiryForUser({
								...input,
								profileId: data.profileId,
								expiresAt: data.expiresAt,
							}),
						)
					}),
				)
			}),
		),
	)

export const revokeProfile = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, profileId: id }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { revokeProfileForUser } = yield* loadServerModule(
					'../../src/app/handlers/profiles.ts',
					() => import('../../src/app/handlers/profiles.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('revokeProfileForUser', () =>
							revokeProfileForUser({ ...input, profileId: data.profileId }),
						)
					}),
				)
			}),
		),
	)

export const grantProfileAccess = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, profileId: id, grant }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { grantProfileAccessForUser } = yield* loadServerModule(
					'../../src/app/handlers/profiles.ts',
					() => import('../../src/app/handlers/profiles.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('grantProfileAccessForUser', () =>
							grantProfileAccessForUser({
								...input,
								profileId: data.profileId,
								grant: data.grant,
							}),
						)
					}),
				)
			}),
		),
	)

export const revokeProfileGrant = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, grantId: id }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { revokeProfileGrantForUser } = yield* loadServerModule(
					'../../src/app/handlers/profiles.ts',
					() => import('../../src/app/handlers/profiles.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('revokeProfileGrantForUser', () =>
							revokeProfileGrantForUser({ ...input, grantId: data.grantId }),
						)
					}),
				)
			}),
		),
	)

export const createProfileToken = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug,
			profileId: id,
			name: z.string().min(1).max(100),
			scopes: z.array(z.string().min(1).max(64)).min(1).max(64),
			lifetime: z.enum(['short', 'long']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { createProfileTokenForUser } = yield* loadServerModule(
					'../../src/app/handlers/profiles.ts',
					() => import('../../src/app/handlers/profiles.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('createProfileTokenForUser', () =>
							createProfileTokenForUser({
								...input,
								profileId: data.profileId,
								name: data.name,
								scopes: data.scopes,
								lifetime: data.lifetime,
							}),
						)
					}),
				)
			}),
		),
	)

export const revokeProfileToken = createServerFn({ method: 'POST' })
	.validator(z.object({ orgSlug, tokenId: id }))
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { revokeProfileTokenForUser } = yield* loadServerModule(
					'../../src/app/handlers/profiles.ts',
					() => import('../../src/app/handlers/profiles.ts'),
				)
				return yield* mutate(data.orgSlug, (input) =>
					Effect.gen(function* () {
						return yield* legacy('revokeProfileTokenForUser', () =>
							revokeProfileTokenForUser({ ...input, tokenId: data.tokenId }),
						)
					}),
				)
			}),
		),
	)

export const redirectProfilesEntry = createServerFn({ method: 'GET' })
	.validator((href: string) => {
		if (
			typeof href !== 'string' ||
			!/^\/account\/profiles(?:\?[^#]*)?$/.test(href)
		)
			throw new Error('Invalid profiles entry URL.')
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
				const { personalUsageSlug } = yield* loadServerModule(
					'#app/handlers/account-usage.ts',
					() => import('#app/handlers/account-usage.ts'),
				)
				const url = new URL(href, 'https://kody.local')
				return yield* Effect.catchCause(
					Effect.gen(function* () {
						return yield* withWebsiteRead({}, ({ user, env }) =>
							Effect.gen(function* () {
								const slug = yield* legacy('personalUsageSlug', () =>
									personalUsageSlug(env, user),
								)
								return yield* Effect.fail(
									redirect({
										href: orgResourcePath(slug, 'profiles') + url.search,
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
