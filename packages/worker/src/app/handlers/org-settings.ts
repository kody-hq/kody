import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { operationResult } from '../operation-result.ts'
import {
	loadOrgUsageWarningsEnabled,
	updateOrgUsageWarnings,
} from '#worker/orgs/usage-warnings.ts'
import {
	loadOrgSessionAnalyticsState,
	updateOrgSessionAnalytics,
} from '#worker/session-analytics/consent.ts'
import type { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import {
	orgHasPermission,
	resolveOrgManagementAccess,
	type ManagedOrg,
} from '#app/org-management-access.ts'
import { processUserAvatar } from '#worker/community/avatar.ts'
import {
	buildOrgAvatarUrl,
	deleteOrgAvatar,
	saveOrgAvatar,
} from '#worker/orgs/org-avatar.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	loadOrgMemberCreation,
	updateOrgMemberCreation,
} from '#worker/orgs/member-creation.ts'
import { updateOrgProfile } from '#worker/orgs/org-profile.ts'
import {
	loadOrgProfileVisibility,
	type OrgProfileVisibility,
} from '#worker/orgs/org-public-profile.ts'
import {
	AccountDeletionWritersActiveError,
	softDeleteOrg,
} from '#worker/orgs/soft-delete.ts'
import type { OrgSettingsLoaderData } from '#universal/loader-data.ts'
import { routes } from '#universal/routes.ts'
import { packageAppCustomDomainsCnameTargetFromBaseUrl } from '#worker/package-app-custom-hostnames/cname-target.ts'
import {
	addPackageAppCustomHostname,
	deletePackageAppCustomHostname,
	listPackageAppCustomHostnames,
	orgPlanAllowsCustomDomains,
	PackageAppCustomHostnameError,
	packageAppCustomDomainRecordViews,
	syncPackageAppCustomHostname,
} from '#worker/package-app-custom-hostnames/service.ts'

const loadCustomDomainsView = Effect.fn('org-settings.loadCustomDomainsView')(
	function* (
		env: Env,
		orgId: string,
	): Effect.fn.Return<OrgSettingsLoaderData['customDomains'], unknown> {
		return yield* Effect.gen(function* () {
			const listed = yield* legacy(
				'org-settings.loadCustomDomainsView.listPackageAppCustomHostnames',
				() => listPackageAppCustomHostnames({ env, orgId }),
			)
			return {
				canAdd: yield* legacy(
					'org-settings.loadCustomDomainsView.orgPlanAllowsCustomDomains',
					() => orgPlanAllowsCustomDomains(env.APP_DB, orgId),
				),
				dnsTarget: packageAppCustomDomainsCnameTargetFromBaseUrl(
					env.PACKAGE_APP_BASE_URL,
				),
				hostnames: listed.hostnames.map((row) => ({
					id: row.id,
					hostname: row.hostname,
					bindingKind: row.binding_kind,
					packageId: row.package_id,
					hostnameStatus: row.hostname_status,
					sslStatus: row.ssl_status,
					verifiedAt: row.verified_at,
					dnsMissingSince: row.dns_missing_since,
					ownershipVerification: row.verification.ownership_verification,
					sslValidationRecords: row.verification.ssl_validation_records,
					status: row.status,
					setupRecords: packageAppCustomDomainRecordViews(env, {
						hostname: row.hostname,
						ownershipVerification: row.verification.ownership_verification,
						sslValidationRecords: row.verification.ssl_validation_records,
					}),
					createdAt: row.created_at,
					updatedAt: row.updated_at,
				})),
			}
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (error instanceof PackageAppCustomHostnameError) {
						// Env not ready (e.g. no package-app zone) — hide the panel.
						return null
					}
					return yield* Effect.fail(error)
				}),
			),
		)
	},
)

export const loadOrgSettingsData = Effect.fn(
	'org-settings.loadOrgSettingsData',
)(function* (input: {
	env: Env
	user: Parameters<typeof orgHasPermission>[1]
	org: ManagedOrg
}): Effect.fn.Return<OrgSettingsLoaderData, unknown> {
	// Signup orgs keep identity and deletion on Account pages even when
	// another owner somehow holds org:write on that org.
	const teamOrg = !input.org.personal
	const canWrite = yield* legacy(
		'org-settings.loadOrgSettingsData.orgHasPermission',
		() => orgHasPermission(input.env, input.user, 'org:write'),
	)
	const canManage = teamOrg && canWrite
	return {
		ok: true as const,
		org: input.org,
		canManage,
		canManageDomains: canWrite,
		canDelete:
			teamOrg &&
			(yield* legacy('org-settings.loadOrgSettingsData.orgHasPermission', () =>
				orgHasPermission(input.env, input.user, 'org:delete'),
			)),
		profileVisibility: teamOrg
			? yield* legacy(
					'org-settings.loadOrgSettingsData.loadOrgProfileVisibility',
					() => loadOrgProfileVisibility(input.env.APP_DB, input.org.id),
				)
			: null,
		customDomains: canWrite
			? yield* loadCustomDomainsView(input.env, input.org.id)
			: null,
		memberCreation: teamOrg
			? yield* legacy(
					'org-settings.loadOrgSettingsData.loadOrgMemberCreation',
					() => loadOrgMemberCreation(input.env.APP_DB, input.org.id),
				)
			: null,
		usageWarnings: yield* legacy(
			'org-settings.loadOrgSettingsData.loadOrgUsageWarningsEnabled',
			() => loadOrgUsageWarningsEnabled(input.env.APP_DB, input.org.id),
		),
		sessionAnalytics: {
			state: yield* legacy(
				'org-settings.loadOrgSettingsData.loadOrgSessionAnalyticsState',
				() => loadOrgSessionAnalyticsState(input.env.APP_DB, input.org.id),
			),
			canChange: canWrite,
		},
	}
})

const readFileBytes = Effect.fn('org-settings.readFileBytes')(function* (
	file: File,
): Effect.fn.Return<Uint8Array, unknown> {
	return new Uint8Array(
		yield* outbound(
			'org-settings.readFileBytes.arrayBuffer',
			() => file.arrayBuffer(),
			{ timeout: 5_000 },
		).pipe(Effect.mapError(outboundCause)),
	)
})

type OrganizationWriteContext = {
	env: Env
	request: Request
	user: NonNullable<Awaited<ReturnType<typeof readAuthenticatedAppUser>>>
	orgSlug?: string
}

export const updateOrganizationProfile = Effect.fn(
	'org-settings.updateOrganizationProfile',
)(function* (
	input: OrganizationWriteContext & {
		displayName?: string
		slug?: string
		profileVisibility?: OrgProfileVisibility
	},
) {
	const { env, request, user } = input
	const access = yield* legacy(
		'org-settings.updateOrganizationProfile.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: 'org:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) {
		return operationResult(
			{
				ok: false as const,
				error:
					'Your name, photo, and handle live on your account profile.' as const,
			},
			400,
		)
	}
	const updated = yield* legacy(
		'org-settings.updateOrganizationProfile.updateOrgProfile',
		() =>
			updateOrgProfile(env.APP_DB, {
				orgId: access.org.id,
				displayName: input.displayName,
				slug: input.slug,
				profileVisibility: input.profileVisibility,
				...(input.profileVisibility === undefined
					? {}
					: { audit: orgAuditWriterFromRequest(env, user.request) }),
			}),
	)
	if (!updated.ok) {
		return operationResult({ ok: false as const, error: updated.error }, 400)
	}
	const next = {
		...access.org,
		slug: updated.slug,
		displayName: updated.displayName,
	}
	return operationResult({ ok: true as const, org: next })
})

/**
 * Owners choose what every Member may create without a grant. Explicit
 * `package:create`, `secret:create`, and `integration:create` grants still
 * apply when a setting is off.
 */
export const updateOrganizationMemberCreation = Effect.fn(
	'org-settings.updateOrganizationMemberCreation',
)(function* (
	input: OrganizationWriteContext & {
		packages?: boolean
		credentials?: boolean
	},
) {
	const { env, request, user } = input
	const access = yield* legacy(
		'org-settings.updateOrganizationMemberCreation.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: 'org:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) {
		return operationResult(
			{
				ok: false as const,
				error: 'Member permissions apply to team organizations only.' as const,
			},
			400,
		)
	}
	const updated = yield* legacy(
		'org-settings.updateOrganizationMemberCreation.updateOrgMemberCreation',
		() =>
			updateOrgMemberCreation(env.APP_DB, {
				orgId: access.org.id,
				packages: input.packages,
				credentials: input.credentials,
				audit: orgAuditWriterFromRequest(env, user.request),
			}),
	)
	if (!updated.ok) {
		return operationResult(
			{ ok: false as const, error: updated.error },
			updated.code === 'not_found' ? 404 : 409,
		)
	}
	return operationResult({
		ok: true as const,
		memberCreation: updated.settings,
	})
})

/**
 * Owners turn the org's usage warnings on or off: the 80% and 100% usage
 * emails and the monthly heads-up on hosted execute responses.
 */
export const updateOrganizationUsageWarnings = Effect.fn(
	'org-settings.updateOrganizationUsageWarnings',
)(function* (input: OrganizationWriteContext & { enabled: boolean }) {
	const { env, request, user } = input
	const access = yield* legacy(
		'org-settings.updateOrganizationUsageWarnings.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: 'org:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	const updated = yield* legacy(
		'org-settings.updateOrganizationUsageWarnings.updateOrgUsageWarnings',
		() =>
			updateOrgUsageWarnings(env.APP_DB, {
				orgId: access.org.id,
				enabled: input.enabled,
				audit: orgAuditWriterFromRequest(env, user.request),
			}),
	)
	if (!updated.ok) {
		return operationResult(
			{ ok: false as const, error: updated.error },
			updated.code === 'not_found' ? 404 : 409,
		)
	}
	return operationResult({ ok: true as const, usageWarnings: updated.enabled })
})

export const updateOrganizationSessionAnalytics = Effect.fn(
	'org-settings.updateOrganizationSessionAnalytics',
)(function* (input: OrganizationWriteContext & { enabled: boolean }) {
	const { env, request, user } = input
	const access = yield* legacy(
		'org-settings.updateOrganizationSessionAnalytics.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: 'org:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	const updated = yield* legacy(
		'org-settings.updateOrganizationSessionAnalytics.updateOrgSessionAnalytics',
		() =>
			updateOrgSessionAnalytics(env.APP_DB, {
				orgId: access.org.id,
				enabled: input.enabled,
				audit: orgAuditWriterFromRequest(env, user.request),
			}),
	)
	if (!updated.ok) {
		return operationResult(
			{ ok: false as const, error: updated.error },
			updated.code === 'not_found' ? 404 : 409,
		)
	}
	return operationResult({
		ok: true as const,
		sessionAnalytics: { state: updated.state, canChange: true },
	})
})

export const removeOrganizationPhoto = Effect.fn(
	'org-settings.removeOrganizationPhoto',
)(function* (input: OrganizationWriteContext) {
	const { env, request, user } = input
	const access = yield* legacy(
		'org-settings.removeOrganizationPhoto.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: 'org:write',
			}),
	)
	if (!access.ok)
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	if (access.org.personal)
		return operationResult(
			{
				ok: false as const,
				error: 'Your photo lives on your account profile.' as const,
			},
			400,
		)
	yield* legacy('org-settings.removeOrganizationPhoto.deleteOrgAvatar', () =>
		deleteOrgAvatar({ env, orgId: access.org.id }),
	)
	return operationResult({
		ok: true as const,
		org: { ...access.org, avatarUrl: null },
	})
})

export const saveOrganizationPhoto = Effect.fn(
	'org-settings.saveOrganizationPhoto',
)(function* (input: OrganizationWriteContext & { avatar: File | null }) {
	const { env, request, user } = input
	const access = yield* legacy(
		'org-settings.saveOrganizationPhoto.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: 'org:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	if (access.org.personal) {
		return operationResult(
			{
				ok: false as const,
				error: 'Your photo lives on your account profile.' as const,
			},
			400,
		)
	}

	const avatar = input.avatar
	if (!(avatar instanceof File) || avatar.size === 0) {
		return operationResult(
			{ ok: false as const, error: 'Avatar file is required.' as const },
			400,
		)
	}
	let sourceBytes: Uint8Array
	const outcome2 = yield* Effect.gen(function* () {
		sourceBytes = yield* readFileBytes(avatar)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				console.error('org-avatar-read-failed', error)
				return {
					value: operationResult(
						{ ok: false as const, error: 'Unable to read avatar.' as const },
						500,
					),
				}
			}),
		),
	)
	if (outcome2) return outcome2.value
	let processed: ReturnType<typeof processUserAvatar>
	const outcome3 = yield* Effect.sync(() => {
		processed = processUserAvatar({
			contentType: avatar.type || 'application/octet-stream',
			sourceBytes,
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				const message =
					error instanceof Error ? error.message : 'Unable to process avatar.'
				return {
					value: operationResult({ ok: false as const, error: message }, 400),
				}
			}),
		),
	)
	if (outcome3) return outcome3.value
	return yield* Effect.gen(function* () {
		const avatarKey = yield* legacy(
			'org-settings.saveOrganizationPhoto.saveOrgAvatar',
			() =>
				saveOrgAvatar({
					env,
					orgId: access.org.id,
					bytes: processed.bytes,
					contentType: processed.contentType,
				}),
		)
		return operationResult({
			ok: true as const,
			org: {
				...access.org,
				avatarUrl: buildOrgAvatarUrl({ slug: access.org.slug, avatarKey }),
			},
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				console.error('org-avatar-save-failed', error)
				return operationResult(
					{ ok: false as const, error: 'Unable to save avatar.' as const },
					500,
				)
			}),
		),
	)
})

export const deleteOrganization = Effect.fn('org-settings.deleteOrganization')(
	function* (input: OrganizationWriteContext & { confirmation: string }) {
		const { env, request, user } = input
		const access = yield* legacy(
			'org-settings.deleteOrganization.resolveOrgManagementAccess',
			() =>
				resolveOrgManagementAccess({
					request,
					env,
					user,
					orgSlug: input.orgSlug,
					permission: 'org:delete',
				}),
		)
		if (!access.ok) {
			return operationResult(
				{ ok: false as const, error: access.error },
				access.status,
			)
		}
		if (access.org.personal) {
			return operationResult(
				{
					ok: false as const,
					error:
						'Your personal organization is your account. Delete it from Account → Data & deletion.' as const,
				},
				400,
			)
		}
		const confirmation = input.confirmation.trim()
		if (confirmation !== access.org.slug && confirmation !== 'DELETE') {
			return operationResult(
				{
					ok: false as const,
					error: `Type ${access.org.slug} or DELETE to confirm.`,
				},
				400,
			)
		}
		const outcome5 = yield* Effect.gen(function* () {
			yield* legacy('org-settings.deleteOrganization.softDeleteOrg', () =>
				softDeleteOrg({
					env,
					orgId: access.org.id,
					actorUserId: user.mcpUser.userId,
				}),
			)
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.gen(function* () {
					if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
					const error = Cause.squash(cause)
					if (error instanceof AccountDeletionWritersActiveError) {
						return {
							value: operationResult(
								{ ok: false as const, error: error.message },
								409,
							),
						}
					}
					return yield* Effect.fail(error)
				}),
			),
		)
		if (outcome5) return outcome5.value
		return operationResult({
			ok: true as const,
			redirectTo: routes.accountOrganizations.href(),
		})
	},
)

const writeOrganizationDomain = Effect.fn(
	'org-settings.writeOrganizationDomain',
)(function* (
	input: OrganizationWriteContext,
	write: (access: {
		orgId: string
		createdByUserId: string
	}) => Promise<unknown>,
) {
	const { env, request, user } = input
	const access = yield* legacy(
		'org-settings.writeOrganizationDomain.resolveOrgManagementAccess',
		() =>
			resolveOrgManagementAccess({
				request,
				env,
				user,
				orgSlug: input.orgSlug,
				permission: 'org:write',
			}),
	)
	if (!access.ok) {
		return operationResult(
			{ ok: false as const, error: access.error },
			access.status,
		)
	}
	const outcome6 = yield* Effect.gen(function* () {
		yield* legacy('org-settings.writeOrganizationDomain.write', () =>
			write({
				orgId: access.org.id,
				createdByUserId: user.mcpUser.userId,
			}),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof PackageAppCustomHostnameError) {
					return {
						value: operationResult(
							{ ok: false as const, error: error.message },
							400,
						),
					}
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (outcome6) return outcome6.value
	return operationResult({ ok: true as const })
})

export const addOrganizationDomain = Effect.fn(
	'org-settings.addOrganizationDomain',
)(function* (
	input: OrganizationWriteContext & {
		hostname: string
		bindingKind: 'app' | 'org'
		packageId?: string
		sslMethod?: 'txt' | 'http'
	},
) {
	return yield* writeOrganizationDomain(input, (access) =>
		addPackageAppCustomHostname({
			env: input.env,
			...access,
			hostname: input.hostname,
			bindingKind: input.bindingKind,
			packageId: input.packageId,
			sslMethod: input.sslMethod,
		}),
	)
})
export const syncOrganizationDomain = Effect.fn(
	'org-settings.syncOrganizationDomain',
)(function* (
	input: OrganizationWriteContext & { hostname?: string; id?: string },
) {
	return yield* writeOrganizationDomain(input, (access) =>
		syncPackageAppCustomHostname({
			env: input.env,
			...access,
			hostname: input.hostname,
			id: input.id,
		}),
	)
})
export const deleteOrganizationDomain = Effect.fn(
	'org-settings.deleteOrganizationDomain',
)(function* (
	input: OrganizationWriteContext & { hostname?: string; id?: string },
) {
	return yield* writeOrganizationDomain(input, (access) =>
		deletePackageAppCustomHostname({
			env: input.env,
			...access,
			hostname: input.hostname,
			id: input.id,
		}),
	)
})
