import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import { requireUserWithRole } from '#app/permissions-server.ts'
import type { PlatformIntegrationSaveInput } from '#universal/admin-provider-mutations.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	deletePlatformOauthAppLogoAsset,
	setPlatformOauthAppLogo,
} from '#worker/integrations/platform-app-logo.ts'
import {
	deletePlatformOauthApp,
	getPlatformOauthAppBySlug,
	renamePlatformOauthApp,
	upsertPlatformOauthApp,
} from '#worker/integrations/platform-apps.ts'
import {
	adminOperationFailure,
	adminOperationResult,
} from './operation-result.ts'

export const saveAdminPlatformIntegration = Effect.fn(
	'platform-integrations-operations.saveAdminPlatformIntegration',
)(function* (input: {
	env: Env
	request: Request
	data: PlatformIntegrationSaveInput
}) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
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
		return yield* adminOperationFailure(
			{ ok: false, error: 'Slug is required.' },
			400,
		)
	}
	if (!clientId || !tokenUrl) {
		return yield* adminOperationFailure(
			{
				ok: false,
				error: 'Client id and token URL are required.',
			},
			400,
		)
	}
	if (flow !== 'pkce' && flow !== 'confidential' && flow !== 'device') {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Invalid OAuth flow.' },
			400,
		)
	}
	if (flow !== 'device' && !authorizeUrl) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Authorize URL is required.' },
			400,
		)
	}
	if (flow === 'device' && !deviceAuthorizationUrl) {
		return yield* adminOperationFailure(
			{
				ok: false,
				error: 'Device authorization URL is required for device flow.',
			},
			400,
		)
	}
	const visibility = record.visibility

	// A changed slug renames in place first, carrying the write-only client
	// secret, logo, and user connections, then the normal upsert applies the
	// rest of the edit against the new slug. Case-only edits canonicalize to
	// the same slug and are not renames.
	const newSlug = optionalText(record.newSlug)
	const renameTo =
		newSlug &&
		canonicalIntegrationName(newSlug) !== canonicalIntegrationName(slug)
			? newSlug
			: null
	let renamedSlug: string | null = null
	const tried = yield* Effect.gen(function* () {
		if (renameTo) {
			const renamed = yield* legacy('renamePlatformOauthApp', () =>
				renamePlatformOauthApp({
					db: input.env.APP_DB,
					env: input.env,
					slug,
					newSlug: renameTo,
				}),
			)
			renamedSlug = renamed.slug
		}
		const targetSlug = renamedSlug ?? slug
		const app = yield* legacy('upsertPlatformOauthApp', () =>
			upsertPlatformOauthApp({
				db: input.env.APP_DB,
				env: input.env,
				app: {
					slug: targetSlug,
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
			}),
		)
		const logoBase64 = record.logoBase64
		if (logoBase64 !== undefined) {
			yield* legacy('setPlatformOauthAppLogo', () =>
				setPlatformOauthAppLogo({
					db: input.env.APP_DB,
					env: input.env,
					slug: app.slug,
					sourceBytes:
						typeof logoBase64 === 'string' && logoBase64.trim()
							? base64ToBytes(logoBase64.trim())
							: null,
				}),
			)
		}
		return { done: false as const }
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				// The rename committed before the failing step; undo it (best effort)
				// so a rejected edit never leaves the row under a half-applied slug.
				const committedSlug = renamedSlug
				if (committedSlug) {
					yield* legacy('renamePlatformOauthApp', () =>
						renamePlatformOauthApp({
							db: input.env.APP_DB,
							env: input.env,
							slug: committedSlug,
							newSlug: slug,
						}).catch(() => {}),
					)
				}
				return {
					done: true as const,
					value: yield* adminOperationFailure(
						{
							ok: false,
							error:
								error instanceof Error
									? error.message
									: 'Unable to save platform integration.',
						},
						400,
					),
				}
			}),
		),
	)
	if (tried.done) return tried.value

	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'platform_oauth_app_admin_save',
				result: 'success',
				email: actor.email,
				ip: getRequestIp(input.request) ?? undefined,
				path: '/admin/platform-integrations',
				reason: `platform_oauth_app=${slug}`,
			}),
		),
		{ startImmediately: true },
	)
	return adminOperationResult({ ok: true as const })
})

export const deleteAdminPlatformIntegration = Effect.fn(
	'platform-integrations-operations.deleteAdminPlatformIntegration',
)(function* (input: { env: Env; request: Request; slug: string }) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const slug = input.slug.trim()
	if (!slug) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Slug is required.' },
			400,
		)
	}
	const tried2 = yield* Effect.gen(function* () {
		const existing = yield* legacy('getPlatformOauthAppBySlug', () =>
			getPlatformOauthAppBySlug({
				db: input.env.APP_DB,
				slug,
				includeDisabled: true,
			}),
		)
		const deleted = yield* legacy('deletePlatformOauthApp', () =>
			deletePlatformOauthApp({
				db: input.env.APP_DB,
				slug,
			}),
		)
		if (!deleted) {
			return {
				done: true as const,
				value: yield* adminOperationFailure(
					{ ok: false, error: 'Platform integration not found.' },
					404,
				),
			}
		}
		yield* legacy('deletePlatformOauthAppLogoAsset', () =>
			deletePlatformOauthAppLogoAsset({
				env: input.env,
				logoKey: existing?.logoKey ?? null,
			}),
		)
		return { done: false as const }
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				return {
					done: true as const,
					value: yield* adminOperationFailure(
						{
							ok: false,
							error:
								error instanceof Error
									? error.message
									: 'Unable to delete platform integration.',
						},
						400,
					),
				}
			}),
		),
	)
	if (tried2.done) return tried2.value

	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'platform_oauth_app_admin_delete',
				result: 'success',
				email: actor.email,
				ip: getRequestIp(input.request) ?? undefined,
				path: '/admin/platform-integrations',
				reason: `platform_oauth_app=${slug}`,
			}),
		),
		{ startImmediately: true },
	)
	return adminOperationResult({ ok: true as const })
})

function optionalText(value: string | null | undefined) {
	return value === undefined ? undefined : value?.trim() || null
}
