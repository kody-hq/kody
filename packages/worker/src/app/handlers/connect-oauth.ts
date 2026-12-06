import { normalizeProviderKey } from '@kody-internal/shared/url-hosts.ts'
import { oauthAppToSetupPrefill } from '#worker/integrations/service.ts'
import { findIntegrationCredentialId } from '#worker/integrations/credentials.ts'
import {
	listPinnedConnectableApps,
	loadOwnPinnedConnection,
	pinnedReconnectHref,
} from '#worker/integrations/pinned-connect.ts'
import {
	hasStoredConnectClientSecret,
	loadAccountIntegrationByName,
	loadExistingConnectionSummary,
	toAppOnlyIntegrationRecord,
} from '#app/account-integrations-data.ts'
import { loadConnectOauthChooser } from '#app/connect-oauth-chooser.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import {
	AuthorizationError,
	authorize,
	listScopeIncludes,
	loadResourceListScope,
} from '#worker/authorization/authorize.ts'
import { joinAppUrl } from '#worker/app-base-url.ts'
import type { ConnectOauthLoaderData } from '#universal/loader-data.ts'
import type { UserOauthApp } from '#worker/integrations/types.ts'

export function isBareConnectOauthVisit(url: URL): boolean {
	const params = url.searchParams
	return (
		!params.get('provider') &&
		!params.get('code') &&
		!params.get('error') &&
		params.get('mode') !== 'personal'
	)
}

type ConnectIntent =
	| { kind: 'normal' }
	| { kind: 'pinned'; app: UserOauthApp }
	| { kind: 'pinned-chooser'; apps: Array<UserOauthApp> }
	| { kind: 'unavailable'; error: string }

function decideConnectIntent(input: {
	personal: boolean
	canWriteShared: boolean
	appSlug: string
	provider: string
	platformSlug: string
	apps: Array<UserOauthApp> | null
}): ConnectIntent {
	const { personal, canWriteShared, appSlug, provider, platformSlug, apps } =
		input
	if (!personal && (canWriteShared || !apps || platformSlug)) {
		return { kind: 'normal' }
	}
	if (!apps) {
		return {
			kind: 'unavailable',
			error:
				'Choose a team organization where you are a member to connect your own account.',
		}
	}
	const exact = apps.find((app) => app.slug === (appSlug || provider))
	if (exact) return { kind: 'pinned', app: exact }
	const matches = appSlug
		? []
		: provider
			? apps.filter((app) => app.provider === provider)
			: apps
	if (provider && matches.length === 1 && matches[0]) {
		return { kind: 'pinned', app: matches[0] }
	}
	if (matches.length > 0) return { kind: 'pinned-chooser', apps: matches }
	return {
		kind: 'unavailable',
		error:
			'No matching OAuth app is ready to connect in this organization. Ask an Owner to set up an app or send you its Connect your own account link.',
	}
}

export async function loadConnectOauthLoaderData(
	env: Env,
	request: Request,
	input: {
		orgSlug?: string
		provider?: string
		code?: string
		error?: string
		appSlug?: string
		platformSlug?: string
		mode?: string
		search?: Array<[string, string]>
	},
	authenticatedUser?: Awaited<ReturnType<typeof readAuthenticatedAppUser>>,
): Promise<ConnectOauthLoaderData> {
	const redirectUri = joinAppUrl({
		env,
		path: '/connect/oauth',
		requestUrl: request.url,
	})
	const provider = input.provider?.trim()
	const providerKey = provider ? normalizeProviderKey(provider) : ''
	const base = {
		ok: true,
		provider: null,
		integration: null,
		redirectUri,
	} as const
	if (input.code || input.error) return base
	const user =
		authenticatedUser ??
		(await readAuthenticatedAppUser(request, env, {
			prefetchFeatureFlags: true,
		}))
	if (!user) {
		return providerKey ? base : { ...base, chooser: { options: [] } }
	}
	const appSlug = normalizeProviderKey(input.appSlug?.trim() ?? '')
	const platformSlug = normalizeProviderKey(input.platformSlug?.trim() ?? '')
	const personal = input.mode === 'personal'
	const targetInput = { env, request: user.request, mcpUser: user.mcpUser }
	const orgApps = input.orgSlug
		? await listPinnedConnectableApps(targetInput)
		: null
	let canWriteShared = false
	if (orgApps && !personal) {
		const writeScope = await loadResourceListScope(
			targetInput,
			'integration:write',
			'credential',
		)
		const app = orgApps.apps.find(
			(app) => app.slug === (appSlug || providerKey),
		)
		const connectionId = providerKey
			? await findIntegrationCredentialId({
					env,
					userId: orgApps.orgId,
					name: providerKey,
				})
			: null
		canWriteShared =
			writeScope.kind === 'all' ||
			(connectionId != null
				? listScopeIncludes(writeScope, connectionId)
				: app != null && listScopeIncludes(writeScope, app.credentialId))
		if (
			!canWriteShared &&
			!connectionId &&
			!appSlug &&
			providerKey &&
			!orgApps.apps.some(
				(app) => app.slug === providerKey || app.provider === providerKey,
			) &&
			new URLSearchParams(input.search).get('tokenUrl')?.trim()
		) {
			try {
				await authorize(targetInput, 'integration:create')
				canWriteShared = true
			} catch (error) {
				if (!(error instanceof AuthorizationError)) throw error
			}
		}
	}
	const intent = decideConnectIntent({
		personal,
		canWriteShared,
		appSlug,
		provider: providerKey,
		platformSlug,
		apps: orgApps?.apps ?? null,
	})
	if (intent.kind === 'unavailable') {
		return { ...base, pinnedConnectError: intent.error }
	}
	if (orgApps && intent.kind === 'pinned') {
		const { app } = intent
		if (app.flow === 'confidential' && !app.hasClientSecret) {
			return {
				...base,
				pinnedConnectError:
					'This OAuth app is missing its client secret. Ask an Owner to finish setting up the app, then try again.',
			}
		}
		const existing = await loadOwnPinnedConnection({
			env,
			org: orgApps,
			appSlug: app.slug,
		})
		const record = toAppOnlyIntegrationRecord(
			oauthAppToSetupPrefill(app),
			app.slug,
		)
		if (existing && record.authorization) {
			record.authorization.scopes = existing.connection.scopes
		}
		return {
			...base,
			provider: record.name,
			integration: { ...record, pinnedAppSlug: app.slug },
			hasStoredClientSecret: app.hasClientSecret,
			pinnedConnect: {
				orgSlug: orgApps.orgSlug,
				appSlug: app.slug,
				appLabel: app.label,
				existing: existing
					? {
							credentialId: existing.connection.credentialId,
							accountLabel: existing.connection.accountLabel,
						}
					: null,
			},
		}
	}
	if (orgApps && intent.kind === 'pinned-chooser') {
		return {
			...base,
			chooser: {
				...(await loadConnectOauthChooser({
					env,
					userId: orgApps.orgId,
					orgSlug: orgApps.orgSlug,
					orgApps: intent.apps,
					pinnedOnly: true,
				})),
				pinnedOnly: true,
			},
		}
	}
	if (!providerKey) {
		if (input.provider) return base
		const listScope = await loadResourceListScope(
			{ env, request: user.request },
			'integration:view',
			'credential',
		)
		return {
			...base,
			chooser: await loadConnectOauthChooser({
				env,
				userId: ownerIdFromCaller({
					request: user.request,
					user: user.mcpUser,
				}),
				listScope,
				orgSlug: input.orgSlug,
				orgApps: orgApps?.apps,
			}),
		}
	}
	const pinnedReconnect = await pinnedReconnectHref({
		env,
		request: user.request,
		mcpUser: user.mcpUser,
		name: providerKey,
	})
	if (pinnedReconnect) {
		return {
			ok: true,
			provider: null,
			integration: null,
			redirectUri,
			pinnedReconnectHref: pinnedReconnect,
		}
	}
	// `app=<slug>` reuses a saved bring-your-own app under `provider`.
	// Explicit platform intent uses the same visibility rules as the integration resolver.
	const integration = await loadAccountIntegrationByName(
		env,
		user,
		providerKey,
		{
			appSlug: appSlug || undefined,
			platformSlug: platformSlug || undefined,
		},
	)
	const [existingConnection, hasStoredClientSecret] = await Promise.all([
		loadExistingConnectionSummary(env, user, providerKey),
		hasStoredConnectClientSecret(env, user, providerKey, integration),
	])
	return {
		ok: true,
		provider: providerKey,
		integration,
		builtInAvailable: false,
		existingConnection,
		hasStoredClientSecret,
		redirectUri,
	}
}
