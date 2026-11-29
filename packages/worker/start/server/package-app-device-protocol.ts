import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { setResponseHeader } from '@tanstack/react-start/server'
import { getStartRequestEnv } from './request-env.ts'

// Server route handlers for `/oauth/package-app/device`. Kept apart from the
// page loader so the client build drops this module with `server.handlers`.

/** Document GET: finish an approved sign-in, or keep the page refreshing. */
export const packageAppDeviceSignInDocument = Effect.fn(
	'package-app-device-protocol.packageAppDeviceSignInDocument',
)(function* <T>({ request, next }: { request: Request; next: () => T }) {
	const [{ setAuthSessionSecret }, { handlePackageAppDeviceSignInDocument }] =
		yield* Effect.all(
			[
				loadServerModule(
					'../../src/app/auth-session.ts',
					() => import('../../src/app/auth-session.ts'),
				),
				loadServerModule(
					'../../src/app/package-app-device-sign-in.ts',
					() => import('../../src/app/package-app-device-sign-in.ts'),
				),
			],
			{ concurrency: 'unbounded' },
		)
	const env = getStartRequestEnv()
	setAuthSessionSecret(env.COOKIE_SECRET)
	const result = yield* legacy('handlePackageAppDeviceSignInDocument', () =>
		handlePackageAppDeviceSignInDocument({ request, env }),
	)
	if (result instanceof Response) return result
	setResponseHeader('Cache-Control', 'private, no-store')
	setResponseHeader('Referrer-Policy', 'no-referrer')
	if (result.pending) {
		// A plain HTTP refresh keeps checking without any page JavaScript.
		const { packageAppDeviceRefreshSeconds } = yield* loadServerModule(
			'../../src/app/package-app-device-sign-in.ts',
			() => import('../../src/app/package-app-device-sign-in.ts'),
		)
		setResponseHeader('Refresh', String(packageAppDeviceRefreshSeconds))
	}
	return next()
})

/** `POST`: start a sign-in from the app's sign-in page. */
export const packageAppDeviceSignInPost = Effect.fn(
	'package-app-device-protocol.packageAppDeviceSignInPost',
)(function* ({ request }: { request: Request }) {
	const { startPackageAppDeviceSignIn } = yield* loadServerModule(
		'../../src/app/package-app-device-sign-in.ts',
		() => import('../../src/app/package-app-device-sign-in.ts'),
	)
	return yield* legacy('startPackageAppDeviceSignIn', () =>
		startPackageAppDeviceSignIn({ request, env: getStartRequestEnv() }),
	)
})

export function rejectPackageAppDeviceMethod() {
	return new Response('Method not allowed.', {
		status: 405,
		headers: { Allow: 'GET, HEAD, POST', 'Cache-Control': 'no-store' },
	})
}
