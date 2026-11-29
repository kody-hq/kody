// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { z } from 'zod'
import { normalizeRedirectTo } from '#universal/safe-redirect.ts'
import {
	normalizePackageFilesPath,
	getPackageTreeHref,
} from '#universal/package-files.ts'
import { parseRouteInput } from './route-input.ts'

const packageFilesInput = z.object({
	resource: z.discriminatedUnion('kind', [
		z.object({
			kind: z.literal('account-files'),
			packageId: z.string().min(1),
			relativePath: z.string(),
		}),
		z.object({
			kind: z.literal('listing-files'),
			listingId: z.string().min(1),
			relativePath: z.string(),
		}),
		z.object({
			kind: z.literal('package-files'),
			username: z.string().min(1),
			kodyId: z.string().min(1),
			relativePath: z.string(),
		}),
		z.object({
			kind: z.literal('package-tree'),
			username: z.string().min(1),
			kodyId: z.string().min(1),
			ref: z.string(),
			relativePath: z.string(),
		}),
	]),
	location: z.string().refine((value) => !!normalizeRedirectTo(value)),
	queryRef: z.string().optional(),
})

export const loadPackageFiles = createServerFn({ method: 'GET' })
	.validator((data: z.input<typeof packageFilesInput>) =>
		parseRouteInput(packageFilesInput, data),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ resolveCommunityFilesRoute },
					{ loadAccessiblePackageFilesData, loadListingFilesData },
					{ requireAuthenticatedPageUser },
					{ getSavedPackageByIdInAnyOrg },
					{ viewerCanReadSavedPackage },
					{ loadOrgBindingForOrg },
					{ loadDocumentHead },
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
							'../../src/app/community-package-route.ts',
							() => import('../../src/app/community-package-route.ts'),
						),
						loadServerModule(
							'../../src/app/package-files-data.ts',
							() => import('../../src/app/package-files-data.ts'),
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
							'./document-head.ts',
							() => import('./document-head.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				const original = getRequest()
				const url = new URL(data.location, original.url)
				const parsed = data.resource
				if (parsed.kind !== 'account-files') {
					const request = original
					const target = yield* legacy('resolveCommunityFilesRoute', () =>
						resolveCommunityFilesRoute({
							env: bindings,
							resource: parsed,
							pathname: url.pathname,
							queryRef: data.queryRef,
							request,
						}),
					)
					if (!target || target.kind === 'invalid-path')
						return yield* Effect.fail(notFound())
					if (target.kind === 'no_access') {
						const { packageNoAccessResult } = yield* loadServerModule(
							'./package-no-access.ts',
							() => import('./package-no-access.ts'),
						)
						return {
							...packageNoAccessResult(target, url.pathname),
							data: null,
						}
					}
					if (target.kind === 'unauthorized')
						return yield* Effect.fail(
							redirect({
								href: `/login?redirectTo=${encodeURIComponent(data.location)}`,
								statusCode: 302,
							}),
						)
					if (target.kind === 'redirect') {
						const destination = new URL(target.to, url)
						destination.search = url.search
						destination.hash = url.hash
						setResponseHeader(
							'Cache-Control',
							target.shared ? 'public, max-age=3600' : 'private, no-store',
						)
						return yield* Effect.fail(
							redirect({
								href: destination.toString(),
								statusCode: target.shared ? 301 : 302,
							}),
						)
					}
					const installOrg = url.searchParams.get('org')?.trim() || null
					const payload =
						target.kind === 'package'
							? yield* legacy('loadAccessiblePackageFilesData', () =>
									loadAccessiblePackageFilesData({
										env: bindings,
										request,
										username: target.username,
										kodyId: target.kodyId,
										selectedPath: target.selectedPath,
										ref: target.ref,
										installOrg,
									}),
								)
							: yield* legacy('loadListingFilesData', () =>
									loadListingFilesData({
										env: bindings,
										request,
										listingId: target.listingId,
										packagePath: target.packagePath,
										selectedPath: target.selectedPath,
										ref: target.ref,
										installOrg,
									}),
								)
					if (!payload) return yield* Effect.fail(notFound())
					const { packageSkillReadReceipt } = yield* loadServerModule(
						'#app/package-skill-reads.ts',
						() => import('#app/package-skill-reads.ts'),
					)
					payload.skillRead = yield* legacy('packageSkillReadReceipt', () =>
						packageSkillReadReceipt(bindings, request, payload),
					)
					return {
						kind: 'page' as const,
						data: payload,
						head: loadDocumentHead(
							target.kind === 'package'
								? parsed?.kind === 'package-tree'
									? 'communityPackageTree'
									: 'communityPackageFiles'
								: 'communityDetailFiles',
							url.pathname,
							{ packageFiles: payload },
							url.search,
						),
					}
				}
				const path = normalizePackageFilesPath(parsed.relativePath ?? '')
				if (path == null) return yield* Effect.fail(notFound())
				const request = original
				const user = yield* legacy('requireAuthenticatedPageUser', () =>
					requireAuthenticatedPageUser(request, bindings, {
						redirectTo: data.location,
					}),
				)
				if (user instanceof Response) {
					const cookie = user.headers.get('Set-Cookie')
					if (cookie) setResponseHeader('Set-Cookie', cookie)
					return yield* Effect.fail(
						redirect({
							href: user.headers.get('Location') ?? '/login',
							statusCode: user.status,
						}),
					)
				}
				const saved = yield* legacy('getSavedPackageByIdInAnyOrg', () =>
					getSavedPackageByIdInAnyOrg(bindings.APP_DB, parsed.packageId),
				)
				if (
					!saved ||
					!(yield* legacy('viewerCanReadSavedPackage', () =>
						viewerCanReadSavedPackage({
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
							getPackageTreeHref({
								username: binding?.org.slug ?? user.username,
								kodyId: saved.kodyId,
								relativePath: path,
							}) +
							url.search +
							url.hash,
						statusCode: 302,
					}),
				)
			}),
		),
	)

// Uses the same package and repository authorization as the standalone tree.
export const loadWorkspaceRepoFiles = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			username: z.string().min(1),
			kodyId: z.string().min(1),
			path: z.string(),
			ref: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const path = normalizePackageFilesPath(data.path)
				if (path == null) return yield* Effect.fail(notFound())
				const [
					{ env },
					{ getEnv },
					{ getRequest, setResponseHeader },
					{ setAuthSessionSecret },
					{ loadAccessiblePackageFilesData },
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
							'../../src/app/package-files-data.ts',
							() => import('../../src/app/package-files-data.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const bindings = getEnv(env)
				setAuthSessionSecret(bindings.COOKIE_SECRET)
				setResponseHeader('Cache-Control', 'private, no-store')
				const payload = yield* legacy('loadAccessiblePackageFilesData', () =>
					loadAccessiblePackageFilesData({
						env: bindings,
						request: getRequest(),
						username: data.username,
						kodyId: data.kodyId,
						selectedPath: path,
						ref: data.ref,
					}),
				)
				if (!payload) return yield* Effect.fail(notFound())
				return {
					paths: payload.paths,
					commit: payload.viewedCommit ?? undefined,
					content: payload.content,
					rawHref: payload.rawHref,
					mediaHref: payload.mediaHref,
				}
			}),
		),
	)
