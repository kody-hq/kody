import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { requireUserWithRole } from '#app/permissions-server.ts'
import type { PlatformIntegrationSaveInput } from '#universal/admin-provider-mutations.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	deferAuditEvent,
} from '#worker/audit-log.ts'
import {
	deletePlatformOauthAppLogoAsset,
	savePlatformOauthAppWithLogo,
} from '#worker/integrations/platform-app-logo.ts'
import {
	deletePlatformOauthApp,
	getPlatformOauthAppBySlug,
} from '#worker/integrations/platform-apps.ts'
import { adminOperationResult } from './operation-result.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export async function saveAdminPlatformIntegration(input: {
	env: Env
	request: Request
	data: PlatformIntegrationSaveInput
}) {
	const actor = await requireUserWithRole(input.request, input.env, 'admin')
	const record = input.data
	const slug = record.slug.trim()
	const clientId = record.clientId.trim()
	const tokenUrl = record.tokenUrl.trim()
	const authorizeUrl = record.authorizeUrl.trim()
	const deviceAuthorizationUrl =
		typeof record.deviceAuthorizationUrl === 'string'
			? record.deviceAuthorizationUrl.trim() || null
			: (record.deviceAuthorizationUrl ?? null)
	const flow = record.flow
	if (!slug) {
		return adminOperationResult({ ok: false, error: 'Slug is required.' }, 400)
	}
	if (!clientId || !tokenUrl) {
		return adminOperationResult(
			{
				ok: false,
				error: 'Client id and token URL are required.',
			},
			400,
		)
	}
	if (flow !== 'pkce' && flow !== 'confidential' && flow !== 'device') {
		return adminOperationResult(
			{ ok: false, error: 'Invalid OAuth flow.' },
			400,
		)
	}
	if (flow !== 'device' && !authorizeUrl) {
		return adminOperationResult(
			{ ok: false, error: 'Authorize URL is required.' },
			400,
		)
	}
	if (flow === 'device' && !deviceAuthorizationUrl) {
		return adminOperationResult(
			{
				ok: false,
				error: 'Device authorization URL is required for device flow.',
			},
			400,
		)
	}
	const visibility = record.visibility

	try {
		const logo = record.logoBase64
		await savePlatformOauthAppWithLogo({
			db: input.env.APP_DB,
			env: input.env,
			newSlug: optionalText(record.newSlug),
			sourceBytes:
				logo === undefined
					? undefined
					: logo?.trim()
						? base64ToBytes(logo.trim())
						: null,
			app: {
				slug,
				provider: optionalText(record.provider),
				label: optionalText(record.label),
				description: optionalText(record.description),
				clientId,
				clientSecret: optionalText(record.clientSecret),
				tokenUrl,
				authorizeUrl,
				deviceAuthorizationUrl,
				apiBaseUrl: optionalText(record.apiBaseUrl),
				flow,
				usePkce: record.usePkce,
				tokenExchangeStyle: record.tokenExchangeStyle,
				scopeSeparator: optionalText(record.scopeSeparator),
				extraAuthorizeParams: record.extraAuthorizeParams,
				allowedScopes: record.allowedScopes,
				defaultScopes: record.defaultScopes,
				requiredHosts: record.requiredHosts,
				enabled: record.enabled ?? undefined,
				visibility,
			},
		})
	} catch (error) {
		reportHandledError('save-admin-platform-integration-write', error)
		return adminOperationResult(
			{
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Unable to save platform integration.',
			},
			400,
		)
	}

	deferAuditEvent({
		db: auditDatabaseFromEnv(input.env),
		category: 'admin',
		action: 'platform_oauth_app_admin_save',
		result: 'success',
		email: actor.email,
		ip: getRequestIp(input.request) ?? undefined,
		path: '/admin/platform-integrations',
		reason: `platform_oauth_app=${slug}`,
	})
	return adminOperationResult({ ok: true as const })
}

export async function deleteAdminPlatformIntegration(input: {
	env: Env
	request: Request
	slug: string
}) {
	const actor = await requireUserWithRole(input.request, input.env, 'admin')
	const slug = input.slug.trim()
	if (!slug) {
		return adminOperationResult({ ok: false, error: 'Slug is required.' }, 400)
	}
	try {
		const existing = await getPlatformOauthAppBySlug({
			db: input.env.APP_DB,
			slug,
			includeDisabled: true,
		})
		const deleted = await deletePlatformOauthApp({
			db: input.env.APP_DB,
			slug,
		})
		if (!deleted) {
			return adminOperationResult(
				{ ok: false, error: 'Platform integration not found.' },
				404,
			)
		}
		await deletePlatformOauthAppLogoAsset({
			env: input.env,
			logoKey: existing?.logoKey ?? null,
		})
	} catch (error) {
		reportHandledError('delete-admin-platform-integration-write', error)
		return adminOperationResult(
			{
				ok: false,
				error:
					error instanceof Error
						? error.message
						: 'Unable to delete platform integration.',
			},
			400,
		)
	}

	deferAuditEvent({
		db: auditDatabaseFromEnv(input.env),
		category: 'admin',
		action: 'platform_oauth_app_admin_delete',
		result: 'success',
		email: actor.email,
		ip: getRequestIp(input.request) ?? undefined,
		path: '/admin/platform-integrations',
		reason: `platform_oauth_app=${slug}`,
	})
	return adminOperationResult({ ok: true as const })
}

function optionalText(value: string | null | undefined) {
	return value === undefined ? undefined : value?.trim() || null
}
