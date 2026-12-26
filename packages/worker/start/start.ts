import { applyDocumentPolicies } from '#start/server/document-policy'
import { protocolCsrf } from '../src/app/cross-origin-protection.ts'
import {
	createCsrfMiddleware,
	createMiddleware,
	createStart,
	getRouterInstance,
} from '@tanstack/react-start'
import {
	markRpcResponsePrivate,
	verifyBrowserDocument,
} from '#start/server/document-actor'
import { fetchWithDeploySkewCheck } from './deploy-skew-fetch.ts'
import { readDocumentActor } from './document-actor.ts'
import { permissionDeniedSerializationAdapter } from './permission-denied-serialization.ts'
import { deferReadRedirectDuringSignOut } from './sign-out-navigation.ts'
import {
	documentActorHeader,
	documentDestinationHeader,
} from './session-identity.ts'

const documentIdentity = createMiddleware({ type: 'function' })
	.client(async ({ next, method }) => {
		if (typeof document === 'undefined') return next()
		const actor = readDocumentActor()
		const router: { latestLocation: { href: string } } =
			await getRouterInstance()
		try {
			return await next({
				headers: {
					[documentActorHeader]: actor,
					[documentDestinationHeader]: router.latestLocation.href,
				},
			})
		} catch (error) {
			if (method === 'GET') return deferReadRedirectDuringSignOut(error)
			throw error
		}
	})
	.server(async ({ next, serverFnMeta }) => {
		await verifyBrowserDocument(serverFnMeta)
		return next()
	})

const rpcResponsePolicy = createMiddleware().server(({ handlerType, next }) => {
	if (handlerType === 'serverFn') markRpcResponsePrivate()
	return next()
})

const documentPolicies = createMiddleware().server(
	({ request, handlerType, next }) => {
		if (handlerType === 'serverFn') return next()
		return applyDocumentPolicies(request, async () => next())
	},
)

export const startInstance = createStart(() => ({
	requestMiddleware: [
		rpcResponsePolicy,
		protocolCsrf,
		documentPolicies,
		createCsrfMiddleware({
			filter: ({ handlerType }) => handlerType === 'serverFn',
		}),
	],
	functionMiddleware: [documentIdentity],
	serializationAdapters: [permissionDeniedSerializationAdapter],
	// Client-only: compare X-Kody-Build on server-fn responses to the boot
	// build on deploy skew (KODY-DP). SSR calls handlers directly and never
	// uses this fetch.
	serverFns: { fetch: fetchWithDeploySkewCheck },
}))
