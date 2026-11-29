// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgIdForPerson } from '#worker/orgs/personal-org-id.ts'
import { buildPackagePagePath } from '@kody-internal/shared/public-urls.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	getAuthSessionExpiresAtMs,
	readParsedAuthSession,
} from '#app/auth-session.ts'
import { requestHasSessionCookie } from '#app/anonymous-html-cache.ts'
import { redirectToLoginWhenUnauthenticated } from '#app/auth-redirect.ts'
import { isNonProductionRuntime } from '#app/deployment-env.ts'
import { resolvePackageAppOrgOwnerByHandle } from '#app/package-app-owner.ts'
import { readPackageAppSession } from '#app/package-app-session.ts'
import { resolvePackageAppIdentityOnlyVisitor } from '#app/package-app-origin.ts'
import {
	authorizePackageAppVisitorForOrg,
	packageAppVisitSessionFor,
} from '#app/package-app-visit-authorization.ts'
import { viewerCanExecutePackageApp } from '#app/package-viewer-access.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { resolveSavedPackageForPackageAppSlug } from '#worker/package-invocations/module-artifacts.ts'
import {
	logPackageAppAuthFailed,
	logPackageAppHttpError,
	withPackageAppRequestId,
} from '#worker/package-runtime/package-app-diagnostics.ts'
import { buildPackageAppNotFoundMessage } from '#worker/package-runtime/package-app-synthetic.ts'
import { applyPackageAppCacheHeaders } from '#worker/package-runtime/package-app-cache-headers.ts'
import { resolveInternetVisibleApprovedCommit } from '#app/package-app-internet-visible.ts'
import { runWithRequestContext } from '#worker/request-context.ts'
import {
	createPackageCodeRequest,
	isPackageAppRequestPath,
	parsePackageAppCustomHostnamePath,
	parsePackageAppPath,
	parsePackageAppSubdomainPath,
	servePackageAppRequest,
	type PackageAppPath,
} from '#worker/package-runtime/package-app-serve.ts'

export {
	createPackageCodeRequest,
	isPackageAppRequestPath,
	parsePackageAppCustomHostnamePath,
	parsePackageAppPath,
	parsePackageAppSubdomainPath,
	servePackageAppRequest,
	type PackageAppPath,
}

/**
 * Serve a hosted package app inline on the app origin, authenticated by the
 * browser `kody_session` cookie. An internet-visible app also serves a
 * visitor who is signed out or cannot run it, anonymously.
 *
 * This is the local dev / preview / test path. When `PACKAGE_APP_BASE_URL` is
 * configured, package apps are served from that origin instead and this handler
 * is never reached — see `packages/worker/src/app/package-app-origin.ts`.
 */
export const handlePackageAppRequest = Effect.fn(
	'package-app.handlePackageAppRequest',
)(function* (request: Request, env: Env) {
	const tagged = withPackageAppRequestId(request)
	return yield* legacy(
		'package-app.handlePackageAppRequest.runWithRequestContext',
		() =>
			runWithRequestContext(tagged.request, () =>
				runEdge(
					handleTaggedPackageAppRequest(tagged.request, tagged.requestId, env),
				),
			),
	)
})

const handleTaggedPackageAppRequest = Effect.fn(
	'package-app.handleTaggedPackageAppRequest',
)(function* (request: Request, requestId: string, env: Env) {
	if (!isNonProductionRuntime(env)) {
		logPackageAppHttpError({
			request,
			status: 500,
			phase: 'inline-disabled',
			runtimeRunId: null,
		})
		return new Response(
			'Hosted package apps are unavailable. Inline package-app serving is disabled in production.',
			{
				status: 500 as const,
				headers: {
					'Cache-Control': 'no-store',
					'Content-Type': 'text/plain; charset=utf-8',
				},
			},
		)
	}

	const requestUrl = new URL(request.url)
	const packagePath = parsePackageAppPath(requestUrl.pathname)
	if (!packagePath) {
		return new Response(buildPackageAppNotFoundMessage(), {
			status: 404 as const,
		})
	}
	const org = yield* legacy(
		'package-app.handleTaggedPackageAppRequest.resolvePackageAppOrgOwnerByHandle',
		() =>
			resolvePackageAppOrgOwnerByHandle({
				env,
				handle: packagePath.username,
			}),
	)
	const slugLookup = org
		? yield* legacy(
				'package-app.handleTaggedPackageAppRequest.resolveSavedPackageForPackageAppSlug',
				() =>
					resolveSavedPackageForPackageAppSlug({
						db: env.APP_DB,
						userId: org.userId,
						slug: packagePath.kodyId,
					}),
			)
		: null
	const approvedPublishedCommit = yield* legacy(
		'package-app.handleTaggedPackageAppRequest.resolveInternetVisibleApprovedCommit',
		() =>
			resolveInternetVisibleApprovedCommit({
				env,
				lookup: slugLookup,
			}),
	)
	// Mirrors the app origin: a signed-in person who cannot run the app is
	// served anonymously plus identity while they hold a live grant for it.
	const serveAnonymously =
		org && approvedPublishedCommit
			? (
					identity: Awaited<
						ReturnType<typeof resolvePackageAppIdentityOnlyVisitor>
					> = null,
					consentPrincipal: typeof identity = null,
				) =>
					runEdge(
						Effect.gen(function* () {
							return applyPackageAppCacheHeaders(
								yield* legacy(
									'package-app.handleTaggedPackageAppRequest.servePackageAppRequest',
									() =>
										servePackageAppRequest({
											request,
											env,
											packagePath,
											owner: {
												userId: org.userId,
												username: org.username,
												email: '',
												displayName: org.displayName,
											},
											visitor: null,
											identity,
											consentPrincipal: identity ? null : consentPrincipal,
											approvedPublishedCommit,
										}),
								),
								identity ? 'signed-in' : 'anonymous',
							)
						}),
					)
			: null
	const packageAppSession = yield* legacy(
		'package-app.handleTaggedPackageAppRequest.readPackageAppSession',
		() =>
			readPackageAppSession({
				request,
				env,
				slug: packagePath.kodyId,
			}),
	)
	if (packageAppSession) {
		const authorized = yield* legacy(
			'package-app.handleTaggedPackageAppRequest.authorizePackageAppVisitorForOrg',
			() =>
				authorizePackageAppVisitorForOrg({
					env,
					stableUserId: packageAppSession.session.stableUserId,
					issuedAt: packageAppSession.issuedAt,
					handle: packagePath.username,
					kodyId: packagePath.kodyId,
					credential: packageAppSession.session.credential,
				}),
		)
		if (authorized.kind === 'ok') {
			const response = yield* legacy(
				'package-app.handleTaggedPackageAppRequest.servePackageAppRequest',
				() =>
					servePackageAppRequest({
						request,
						env,
						packagePath,
						owner: authorized.owner,
						visitor: authorized.visitor,
						visitSession: packageAppVisitSessionFor({
							parsed: packageAppSession,
							handle: packagePath.username,
							kodyId: packagePath.kodyId,
						}),
						...(authorized.agent ? { dispatch: { agent: true } } : {}),
					}),
			)
			return applyPackageAppCacheHeaders(response, 'signed-in')
		}
		if (serveAnonymously) {
			const identity = yield* legacy(
				'package-app.handleTaggedPackageAppRequest.resolvePackageAppIdentityOnlyVisitor',
				() =>
					resolvePackageAppIdentityOnlyVisitor({
						env,
						authorized,
						handle: packagePath.username,
						packagePath,
						kodyId: slugLookup?.savedPackage.kodyId,
					}),
			).pipe(
				Effect.catch((error: unknown) =>
					Effect.sync(() => {
						console.warn('package-app-identity-lookup-failed', error)
						return null
					}),
				),
			)
			return yield* legacy(
				'package-app.handleTaggedPackageAppRequest.serveAnonymously',
				() =>
					serveAnonymously(
						identity,
						authorized.kind === 'forbidden' ? authorized.person : null,
					),
			)
		}
		if (authorized.kind === 'forbidden') {
			return new Response(null, {
				status: 302 as const,
				headers: {
					Location: buildPackagePagePath({
						username: packagePath.username,
						kodyId: packagePath.kodyId,
					}),
					'Cache-Control': 'no-store',
				},
			})
		}
		return yield* legacy(
			'package-app.handleTaggedPackageAppRequest.redirectToLoginWhenUnauthenticated',
			() => redirectToLoginWhenUnauthenticated(request, env),
		)
	}
	const user = yield* legacy(
		'package-app.handleTaggedPackageAppRequest.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) {
		if (serveAnonymously)
			return yield* legacy(
				'package-app.handleTaggedPackageAppRequest.serveAnonymously',
				() => serveAnonymously(),
			)
		if (requestHasSessionCookie(request)) {
			logPackageAppAuthFailed({
				requestId,
				method: request.method,
				pathname: requestUrl.pathname,
			})
		}
		return yield* legacy(
			'package-app.handleTaggedPackageAppRequest.redirectToLoginWhenUnauthenticated',
			() => redirectToLoginWhenUnauthenticated(request, env),
		)
	}
	if (!org) {
		return new Response(buildPackageAppNotFoundMessage(), {
			status: 404 as const,
		})
	}
	const canExecute = yield* legacy(
		'package-app.handleTaggedPackageAppRequest.viewerCanExecutePackageApp',
		() =>
			viewerCanExecutePackageApp({
				env,
				viewer: user.mcpUser,
				ownerId: org.userId,
				appId: slugLookup?.savedPackage.id ?? null,
			}),
	)
	if (!canExecute) {
		if (serveAnonymously) {
			const username = user.mcpUser.username
			const identity = username
				? yield* legacy(
						'package-app.handleTaggedPackageAppRequest.resolvePackageAppIdentityOnlyVisitor',
						() =>
							resolvePackageAppIdentityOnlyVisitor({
								env,
								authorized: {
									kind: 'forbidden',
									visitorEmail: '',
									person: { userId: user.mcpUser.userId, username },
								},
								handle: packagePath.username,
								packagePath,
								kodyId: slugLookup?.savedPackage.kodyId,
							}),
					).pipe(
						Effect.catch((error: unknown) =>
							Effect.sync(() => {
								console.warn('package-app-identity-lookup-failed', error)
								return null
							}),
						),
					)
				: null
			return yield* legacy(
				'package-app.handleTaggedPackageAppRequest.serveAnonymously',
				() =>
					serveAnonymously(
						identity,
						username ? { userId: user.mcpUser.userId, username } : null,
					),
			)
		}
		return new Response(null, {
			status: 302 as const,
			headers: {
				Location: buildPackagePagePath({
					username: packagePath.username,
					kodyId: packagePath.kodyId,
				}),
				'Cache-Control': 'no-store',
			},
		})
	}
	const [binding, parsedAuthSession] = yield* Effect.all(
		[
			legacy(
				'package-app.handleTaggedPackageAppRequest.loadOrgBindingForOrg',
				() => loadOrgBindingForOrg(env.APP_DB, user.mcpUser.userId, org.userId),
			),
			legacy(
				'package-app.handleTaggedPackageAppRequest.readParsedAuthSession',
				() => readParsedAuthSession(request),
			),
		],
		{ concurrency: 'unbounded' },
	)
	const response = yield* legacy(
		'package-app.handleTaggedPackageAppRequest.servePackageAppRequest',
		() =>
			servePackageAppRequest({
				request,
				env,
				packagePath,
				owner: {
					userId: org.userId,
					username: org.username,
					email:
						org.userId === personalOrgIdForPerson(user.mcpUser)
							? user.email
							: '',
					displayName: org.displayName,
				},
				visitor: {
					userId: user.mcpUser.userId,
					username: user.username,
					role: binding?.role ?? null,
				},
				visitSession:
					parsedAuthSession?.issuedAt !== undefined
						? {
								stableUserId: user.mcpUser.userId,
								issuedAt: parsedAuthSession.issuedAt,
								expiresAt: getAuthSessionExpiresAtMs({
									rememberMe: parsedAuthSession.session.rememberMe,
									issuedAt: parsedAuthSession.issuedAt,
								}),
								handle: packagePath.username,
								kodyId: packagePath.kodyId,
							}
						: null,
			}),
	)
	return applyPackageAppCacheHeaders(response, 'signed-in')
})
