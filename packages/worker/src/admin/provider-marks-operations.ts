import * as Effect from 'effect/Effect'
import { recoverThrown } from '#worker/admin/recover-thrown.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { base64ToBytes } from '@kody-internal/shared/base64.ts'
import { requireUserWithRole } from '#app/permissions-server.ts'
import type { ProviderMarkSaveInput } from '#universal/admin-provider-mutations.ts'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import {
	deletePlatformProviderMark,
	deletePlatformProviderMarkLogoAsset,
	getPlatformProviderMarkBySlug,
	PlatformProviderMarkValidationError,
	setPlatformProviderMarkLogo,
	upsertPlatformProviderMark,
} from '#worker/integrations/provider-marks.ts'
import {
	adminOperationFailure,
	adminOperationResult,
} from './operation-result.ts'

export const saveAdminProviderMark = Effect.fn(
	'provider-marks-operations.saveAdminProviderMark',
)(function* (input: {
	env: Env
	request: Request
	data: ProviderMarkSaveInput
}) {
	const actor = yield* legacy('requireUserWithRole', () =>
		requireUserWithRole(input.request, input.env, 'admin'),
	)
	const record = input.data
	const slug = record.slug.trim()
	if (!slug) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Slug is required.' },
			400,
		)
	}
	const label = record.label?.trim()
	const aliases = record.aliases
	let logoBytes: Uint8Array | null | undefined
	let logoEnv: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'> | undefined
	if (record.logoBase64 !== undefined) {
		const assets = input.env.COMMUNITY_ASSETS
		const images = input.env.IMAGES
		if (!assets || !images) {
			return yield* adminOperationFailure(
				{ ok: false, error: 'Logo storage is not configured.' },
				503,
			)
		}
		logoEnv = { COMMUNITY_ASSETS: assets, IMAGES: images }
		const logoBase64 = record.logoBase64
		if (typeof logoBase64 === 'string' && logoBase64.trim()) {
			const tried = yield* Effect.sync(() => {
				logoBytes = base64ToBytes(logoBase64.trim())
				return { done: false as const }
			}).pipe(
				recoverThrown(() =>
					Effect.gen(function* () {
						return {
							done: true as const,
							value: yield* adminOperationFailure(
								{ ok: false, error: 'Logo file is not valid base64.' },
								400,
							),
						}
					}),
				),
			)
			if (tried.done) return tried.value
		} else {
			logoBytes = null
		}
	}
	const tried2 = yield* Effect.gen(function* () {
		let mark = yield* legacy('upsertPlatformProviderMark', () =>
			upsertPlatformProviderMark({
				db: input.env.APP_DB,
				slug,
				...(label ? { label } : {}),
				...(aliases ? { aliases } : {}),
			}),
		)
		const sourceBytes = logoBytes
		const markEnv = logoEnv
		if (sourceBytes !== undefined && markEnv) {
			const markSlug = mark.slug
			mark = yield* legacy('setPlatformProviderMarkLogo', () =>
				setPlatformProviderMarkLogo({
					db: input.env.APP_DB,
					env: markEnv,
					slug: markSlug,
					sourceBytes,
				}),
			)
		}
		yield* Effect.forkDetach(
			legacy('logAuditEvent', () =>
				logAuditEvent({
					db: auditDatabaseFromEnv(input.env),
					category: 'admin',
					action: 'platform_provider_mark_admin_save',
					result: 'success',
					email: actor.email,
					ip: getRequestIp(input.request) ?? undefined,
					path: '/admin/provider-marks',
					reason: `platform_provider_mark=${mark.slug}`,
				}),
			),
			{ startImmediately: true },
		)
		return {
			done: true as const,
			value: adminOperationResult({ ok: true as const }),
		}
	}).pipe(
		recoverThrown((error) =>
			Effect.gen(function* () {
				if (error instanceof PlatformProviderMarkValidationError) {
					return {
						done: true as const,
						value: yield* adminOperationFailure(
							{ ok: false, error: error.message },
							400,
						),
					}
				}
				return yield* Effect.fail(error)
			}),
		),
	)
	return tried2.value
})

export const deleteAdminProviderMark = Effect.fn(
	'provider-marks-operations.deleteAdminProviderMark',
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
	const existing = yield* legacy('getPlatformProviderMarkBySlug', () =>
		getPlatformProviderMarkBySlug({
			db: input.env.APP_DB,
			slug,
		}),
	)
	if (existing?.logoKey && !input.env.COMMUNITY_ASSETS) {
		return yield* adminOperationFailure(
			{ ok: false, error: 'Logo storage is not configured.' },
			503,
		)
	}
	const deleted = yield* legacy('deletePlatformProviderMark', () =>
		deletePlatformProviderMark({
			db: input.env.APP_DB,
			slug,
		}),
	)
	if (deleted && input.env.COMMUNITY_ASSETS) {
		yield* legacy('deletePlatformProviderMarkLogoAsset', () =>
			deletePlatformProviderMarkLogoAsset({
				env: { COMMUNITY_ASSETS: input.env.COMMUNITY_ASSETS },
				logoKey: existing?.logoKey ?? null,
			}),
		)
	}
	yield* Effect.forkDetach(
		legacy('logAuditEvent', () =>
			logAuditEvent({
				db: auditDatabaseFromEnv(input.env),
				category: 'admin',
				action: 'platform_provider_mark_admin_delete',
				result: 'success',
				email: actor.email,
				ip: getRequestIp(input.request) ?? undefined,
				path: '/admin/provider-marks',
				reason: `platform_provider_mark=${slug}`,
			}),
		),
		{ startImmediately: true },
	)
	return adminOperationResult({ ok: true as const })
})
