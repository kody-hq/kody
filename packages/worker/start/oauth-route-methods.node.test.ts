import { expect, test, vi } from 'vitest'
import { createMemoryHistory, createRouter } from '@tanstack/react-router'
import { QueryClient } from '@tanstack/react-query'
import { routeTree } from './routeTree.gen.ts'
import {
	oauthAuthorizeDocumentRoute,
	oauthAuthorizePostRoute,
	oauthCallbackDocument,
	rejectOAuthAuthorizeMethod,
} from '#start/server/oauth-protocol'

vi.mock('./server/request-env.ts', () => ({ getStartRequestEnv: () => ({}) }))

const router = createRouter({
	routeTree,
	history: createMemoryHistory(),
	context: { queryClient: new QueryClient(), getCommittedPage: () => null },
})
test('OAuth document dispatch belongs to Start and never enables authorize preloading or HEAD consumption', () => {
	const [, , route] = router.getMatchedRoutes('/oauth/authorize')
	expect(route?.options.preload).toBe(false)
	expect(route?.options.server?.handlers).toMatchObject({
		GET: oauthAuthorizeDocumentRoute,
		POST: oauthAuthorizePostRoute,
		HEAD: rejectOAuthAuthorizeMethod,
		PUT: rejectOAuthAuthorizeMethod,
		PATCH: rejectOAuthAuthorizeMethod,
		DELETE: rejectOAuthAuthorizeMethod,
		OPTIONS: rejectOAuthAuthorizeMethod,
	})
})
test('callback status belongs to the native document handler', () => {
	const [, , route] = router.getMatchedRoutes('/oauth/callback')
	expect(route?.options.server?.handlers).toMatchObject({
		GET: oauthCallbackDocument,
		HEAD: oauthCallbackDocument,
	})
})

test('authorization renders its error response when document navigation rejects', async () => {
	const request = new Request('https://kody.test/oauth/authorize', {
		headers: { Accept: 'application/json' },
	})
	const next = vi.fn(async () => {
		throw new Error('document navigation failed')
	})

	const response = await oauthAuthorizeDocumentRoute({ request, next })

	expect(next).toHaveBeenCalledOnce()
	expect(response).toBeInstanceOf(Response)
	if (!(response instanceof Response)) throw new Error('Expected a response')
	expect(response.status).toBe(500)
	expect(await response.json()).toMatchObject({ code: 'server_error' })
})
