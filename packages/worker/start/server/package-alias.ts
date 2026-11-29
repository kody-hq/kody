// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
export const loadAccountPackageAlias = createServerFn({ method: 'GET' })
	.validator(
		(data: {
			packageId: string
			approval?: 'publish' | 'capabilities'
			search: string
		}) => {
			if (
				!data ||
				typeof data.packageId !== 'string' ||
				!data.packageId ||
				typeof data.search !== 'string' ||
				(data.search !== '' && !data.search.startsWith('?')) ||
				(data.approval !== undefined &&
					data.approval !== 'publish' &&
					data.approval !== 'capabilities')
			)
				throw notFound()
			return data
		},
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ requireAuthenticatedPageUser },
					{ getSavedPackageByIdInAnyOrg },
					{ viewerCanReadSavedPackage, viewerCanManageSavedPackage },
					{ loadOrgBindingForOrg },
					{ routes },
				] = yield* Effect.all(
					[
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
						loadServerModule(
							'@tanstack/react-start/server',
							() => import('@tanstack/react-start/server'),
						),
						loadServerModule(
							'../../src/app/auth-session.ts',
							() => import('../../src/app/auth-session.ts'),
						),
						loadServerModule(
							'../../src/app/page-auth.ts',
							() => import('../../src/app/page-auth.ts'),
						),
						loadServerModule(
							'../../src/package-registry/repo.ts',
							() => import('../../src/package-registry/repo.ts'),
						),
						loadServerModule(
							'../../src/app/package-viewer-access.ts',
							() => import('../../src/app/package-viewer-access.ts'),
						),
						loadServerModule(
							'../../src/orgs/repo.ts',
							() => import('../../src/orgs/repo.ts'),
						),
						loadServerModule(
							'../../universal/routes.ts',
							() => import('../../universal/routes.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const path =
					routes.accountPackageDetail.href({ packageId: data.packageId }) +
					(data.approval ? `/approve-${data.approval}` : '')
				const user = yield* legacy('requireAuthenticatedPageUser', () =>
					requireAuthenticatedPageUser(getRequest(), bindings, {
						redirectTo: path + data.search,
					}),
				)
				if (user instanceof Response) {
					const cookie = user.headers.get('Set-Cookie')
					if (cookie) setResponseHeader('Set-Cookie', cookie)
					const location = user.headers.get('Location')
					if (location)
						return yield* Effect.fail(
							redirect({ href: location, statusCode: user.status }),
						)
					return yield* Effect.fail(notFound())
				}
				const saved = yield* legacy('getSavedPackageByIdInAnyOrg', () =>
					getSavedPackageByIdInAnyOrg(bindings.APP_DB, data.packageId),
				)
				if (!saved) return yield* Effect.fail(notFound())
				const canAccess = data.approval
					? viewerCanManageSavedPackage
					: viewerCanReadSavedPackage
				if (
					!(yield* legacy('canAccess', () =>
						canAccess({
							env: bindings,
							viewer: user.mcpUser,
							ownerId: saved.userId,
							packageId: saved.id,
						}),
					))
				)
					return yield* Effect.fail(notFound())
				const binding = yield* legacy('loadOrgBindingForOrg', () =>
					loadOrgBindingForOrg(
						bindings.APP_DB,
						user.mcpUser.userId,
						saved.userId,
					),
				)

				setResponseHeader('Cache-Control', 'private, no-store')
				return yield* Effect.fail(
					redirect({
						href:
							routes.communityPackage.href({
								username: binding?.org.slug ?? user.username,
								kodyId: saved.kodyId,
							}) +
							(data.approval ? `/approve-${data.approval}` : '') +
							data.search,
						statusCode: 302,
					}),
				)
			}),
		),
	)
