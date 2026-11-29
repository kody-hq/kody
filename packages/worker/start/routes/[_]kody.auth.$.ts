import { effectRoute } from '../effect-route.ts'
import { createFileRoute } from '@tanstack/react-router'
import { packageAppOauthHostAuth } from '#start/server/package-app-oauth-protocol'
export const Route = createFileRoute('/_kody/auth/$')({
	staticData: { documentNavigation: true },
	server: {
		handlers: {
			GET: effectRoute(packageAppOauthHostAuth),
			HEAD: effectRoute(packageAppOauthHostAuth),
			POST: effectRoute(packageAppOauthHostAuth),
			PUT: effectRoute(packageAppOauthHostAuth),
			PATCH: effectRoute(packageAppOauthHostAuth),
			DELETE: effectRoute(packageAppOauthHostAuth),
			OPTIONS: effectRoute(packageAppOauthHostAuth),
		},
	},
})
