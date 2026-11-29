// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound, redirect } from '@tanstack/react-router'
import { routes } from '#universal/routes.ts'
function validate(data: { username: string; kodyId: string; search?: string }) {
	if (
		!data ||
		typeof data.username !== 'string' ||
		!data.username ||
		typeof data.kodyId !== 'string' ||
		!data.kodyId ||
		(data.search !== undefined &&
			(typeof data.search !== 'string' ||
				(data.search !== '' && !data.search.startsWith('?')) ||
				data.search.includes('#')))
	)
		throw notFound()
	return data
}
const review = Effect.fn('package-capability-review.review')(function* (
	data: ReturnType<typeof validate>,
) {
	const [
		{ env },
		{ getEnv },
		{ getRequest, setResponseHeader },
		{ setAuthSessionSecret },
		{ requireAuthenticatedPageUser },
		{ loadPackagePage },
		{ loadAccountPackageApproveCapabilitiesData },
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
				'../../src/app/page-auth.ts',
				() => import('../../src/app/page-auth.ts'),
			),
			loadServerModule(
				'../../src/app/package-page.ts',
				() => import('../../src/app/package-page.ts'),
			),
			loadServerModule(
				'../../src/app/account-package-capability-approval.ts',
				() => import('../../src/app/account-package-capability-approval.ts'),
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
	const url = new URL(
		routes.communityPackageApproveCapabilities.href(data),
		original.url,
	)
	url.search = data.search ?? ''
	setResponseHeader('Cache-Control', 'private, no-store')
	const user = yield* legacy('requireAuthenticatedPageUser', () =>
		requireAuthenticatedPageUser(original, bindings, {
			redirectTo: `${url.pathname}${url.search}`,
		}),
	)
	if (user instanceof Response) {
		const cookies = user.headers.getSetCookie()
		if (cookies.length) setResponseHeader('Set-Cookie', cookies)
		return yield* Effect.fail(
			redirect({
				href: user.headers.get('Location') ?? '/login',
				statusCode: user.status,
			}),
		)
	}
	const page = yield* legacy('loadPackagePage', () =>
		loadPackagePage({
			env: bindings,
			request: original,
			username: data.username,
			kodyId: data.kodyId,
		}),
	)
	if (page.kind === 'redirect') {
		const destination = new URL(`${page.to}/approve-capabilities`, url)
		destination.search = url.search
		setResponseHeader('Cache-Control', 'private, no-store')
		return yield* Effect.fail(
			redirect({ href: destination.toString(), statusCode: 302 }),
		)
	}
	if (page.kind !== 'page' || !page.viewerCanManage || !page.ownerPackage)
		return yield* Effect.fail(notFound())
	const packageId = page.ownerPackage.id
	const payload = yield* legacy(
		'loadAccountPackageApproveCapabilitiesData',
		() =>
			loadAccountPackageApproveCapabilitiesData({
				env: bindings,
				request: original,
				user,
				packageId,
			}),
	)
	if (!payload.ok) return yield* Effect.fail(notFound())
	return {
		payload,
		head: loadDocumentHead(
			'communityPackageApproveCapabilities',
			url.pathname,
			{
				accountPackageApproveCapabilities: payload,
			},
		),
	}
})

export const loadCapabilityReview = createServerFn({ method: 'GET' })
	.validator(validate)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				return yield* review(data)
			}),
		),
	)
