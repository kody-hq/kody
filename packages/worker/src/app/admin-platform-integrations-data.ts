import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import type { AdminPlatformIntegrationsLoaderData } from '#universal/loader-data.ts'
import { buildPlatformOauthAppLogoPath } from '#worker/integrations/platform-app-logo.ts'
import {
	countConnectionsForPlatformApp,
	listPlatformOauthApps,
	type PlatformOauthApp,
} from '#worker/integrations/platform-apps.ts'

export const loadAdminPlatformIntegrationsData = Effect.fn(
	'admin-platform-integrations-data.loadAdminPlatformIntegrationsData',
)(function* (
	env: Env,
): Effect.fn.Return<AdminPlatformIntegrationsLoaderData, unknown> {
	const apps = yield* legacy(
		'admin-platform-integrations-data.listPlatformOauthApps',
		() =>
			listPlatformOauthApps({
				db: env.APP_DB,
				includeDisabled: true,
			}),
	)
	const withCounts = yield* Effect.forEach(
		apps,
		Effect.fnUntraced(function* (app: PlatformOauthApp) {
			return {
				slug: app.slug,
				provider: app.provider,
				label: app.label,
				description: app.description,
				clientId: app.clientId,
				hasClientSecret: app.hasClientSecret,
				tokenUrl: app.tokenUrl,
				authorizeUrl: app.authorizeUrl,
				deviceAuthorizationUrl: app.deviceAuthorizationUrl,
				apiBaseUrl: app.apiBaseUrl,
				flow: app.flow,
				usePkce: app.usePkce,
				tokenExchangeStyle: app.tokenExchangeStyle,
				scopeSeparator: app.scopeSeparator,
				extraAuthorizeParams: app.extraAuthorizeParams,
				allowedScopes: app.allowedScopes,
				defaultScopes: app.defaultScopes,
				requiredHosts: app.requiredHosts,
				enabled: app.enabled,
				visibility: app.visibility,
				logoPath: buildPlatformOauthAppLogoPath(app),
				connectionCount: yield* legacy(
					'admin-platform-integrations-data.countConnectionsForPlatformApp',
					() =>
						countConnectionsForPlatformApp({
							db: env.APP_DB,
							slug: app.slug,
						}),
				),
				createdAt: app.createdAt,
				updatedAt: app.updatedAt,
			}
		}),
		{ concurrency: 'unbounded' },
	)
	return { ok: true, apps: withCounts }
})
