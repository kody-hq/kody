import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { d1, outbound, r2 } from '@kody-internal/shared/effect/outbound.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { routes } from '#universal/routes.ts'
import {
	iconFitCustomMetadata,
	logoNeedsIconFit,
} from '#worker/community/icon-fit.ts'
import { getOauthAppBySlug } from './repo.ts'
import {
	processPlatformOauthAppLogo,
	servedFittedLogoFromBytes,
	servedLogoFromObject,
	type PlatformOauthAppLogoContentType,
	type ServedFittedLogo,
} from './platform-app-logo.ts'
import type { UserOauthApp } from './types.ts'

export const userOauthAppLogoR2KeyPrefix = 'user-oauth-app-logos/'
const userOauthAppLogoCacheControl = 'private, no-store'

export type UserOauthAppLogoSource = 'upload' | 'favicon'

/**
 * Relative serving path for a user-lane OAuth app logo. Uses the same
 * public route as platform logos; the handler resolves the signed-in
 * user's app after a platform miss. `v` is the content hash.
 */
export function buildUserOauthAppLogoPath(app: {
	slug: string
	logoKey: string | null
}): string | null {
	if (!app.logoKey) return null
	const contentTag = /\/([0-9a-f]{16})[^/]*$/.exec(app.logoKey)?.[1]
	return routes.integrationLogo.href(
		{ integrationSlug: app.slug },
		contentTag ? { searchParams: { v: contentTag } } : undefined,
	)
}

export function buildUserOauthAppLogoPaths(app: {
	slug: string
	logoKey?: string | null
	logoSource?: UserOauthAppLogoSource | null
}): { logoPath: string | null; autoLogoPath: string | null } {
	const path = buildUserOauthAppLogoPath({
		slug: app.slug,
		logoKey: app.logoKey ?? null,
	})
	if (!path || !app.logoSource) {
		return { logoPath: null, autoLogoPath: null }
	}
	if (app.logoSource === 'upload') {
		return { logoPath: path, autoLogoPath: null }
	}
	return { logoPath: null, autoLogoPath: path }
}

function extensionForContentType(contentType: PlatformOauthAppLogoContentType) {
	switch (contentType) {
		case 'image/png':
			return 'png'
		case 'image/jpeg':
			return 'jpg'
		case 'image/webp':
			return 'webp'
		default: {
			const unreachable: never = contentType
			throw new Error(`Unsupported logo content type: ${unreachable}`)
		}
	}
}

const sha256Hex = Effect.fn('integrations.user-oauth-app-logo.sha256Hex')(
	function* (bytes: Uint8Array) {
		const copy = new Uint8Array(bytes.byteLength)
		copy.set(bytes)
		const digest = yield* outbound(
			'integrations.user-oauth-app-logo.sha256',
			() => crypto.subtle.digest('SHA-256', copy),
			{ timeout: Duration.seconds(5) },
		)
		return toHex(new Uint8Array(digest))
	},
)

export const setUserOauthAppLogo = Effect.fn(
	'integrations.user-oauth-app-logo.setUserOauthAppLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	userId: string
	slug: string
	sourceBytes: Uint8Array | null
	source: UserOauthAppLogoSource
	faviconSourceHost?: string | null
	/**
	 * When set, the column update is compare-and-swap on `logo_key` so a
	 * concurrent ingest cannot be overwritten by a stale lazy refit.
	 */
	replaceLogoKey?: string | null
}): Effect.fn.Return<UserOauthApp, unknown> {
	const app = yield* getOauthAppBySlug({
		db: input.db,
		userId: input.userId,
		slug: input.slug,
	})
	if (!app) {
		return yield* Effect.fail(
			new Error(`OAuth app "${input.slug}" was not found.`),
		)
	}
	// Favicon fill is async; a user upload that lands while we are fetching
	// must win. Re-read happens here so the write itself is the guard.
	if (
		input.source === 'favicon' &&
		app.logoSource === 'upload' &&
		app.logoKey
	) {
		return app
	}
	const previousKey = app.logoKey

	let nextKey: string | null = null
	let nextContentType: PlatformOauthAppLogoContentType | null = null
	let nextSource: UserOauthAppLogoSource | null = null
	let nextFaviconHost: string | null = null
	if (input.sourceBytes) {
		const processed = yield* processPlatformOauthAppLogo(
			input.sourceBytes,
			input.env.IMAGES,
		)
		const contentHash = (yield* sha256Hex(processed.bytes)).slice(0, 16)
		const key = `${userOauthAppLogoR2KeyPrefix}${input.userId}/${app.slug}/${contentHash}.${extensionForContentType(processed.contentType)}`
		nextKey = key
		nextContentType = processed.contentType
		nextSource = input.source
		nextFaviconHost =
			input.source === 'favicon' ? (input.faviconSourceHost ?? null) : null
		yield* r2('integrations.user-oauth-app-logo.put', () =>
			input.env.COMMUNITY_ASSETS.put(key, processed.bytes, {
				httpMetadata: {
					contentType: processed.contentType,
					cacheControl: userOauthAppLogoCacheControl,
				},
				customMetadata: iconFitCustomMetadata({
					userId: input.userId,
					userAppSlug: app.slug,
					logoSource: input.source,
					contentHash,
				}),
			}),
		)
	}

	const casLogoKey = input.replaceLogoKey !== undefined
	let updateSql = `UPDATE user_oauth_apps
			SET logo_key = ?, logo_content_type = ?, logo_source = ?,
				favicon_source_host = ?, updated_at = ?
			WHERE user_id = ? AND slug = ?`
	if (input.source === 'favicon') {
		updateSql += `
				AND (logo_source IS NULL OR logo_source <> 'upload')`
	}
	if (casLogoKey) {
		updateSql += `
				AND logo_key IS ?`
	}
	const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
	const updated = yield* d1('integrations.user-oauth-app-logo.updateRow', () =>
		input.db
			.prepare(updateSql)
			.bind(
				nextKey,
				nextContentType,
				nextSource,
				nextFaviconHost,
				nowIso,
				input.userId,
				app.slug,
				...(casLogoKey ? [input.replaceLogoKey] : []),
			)
			.run(),
	)

	if ((updated.meta.changes ?? 0) === 0) {
		// Leave nextKey. A concurrent writer can store the same content hash
		// after this lookup; deleting here can remove a live object.
		return (
			(yield* getOauthAppBySlug({
				db: input.db,
				userId: input.userId,
				slug: app.slug,
			})) ?? app
		)
	}

	if (previousKey && previousKey !== nextKey) {
		yield* r2('integrations.user-oauth-app-logo.deletePrevious', () =>
			input.env.COMMUNITY_ASSETS.delete(previousKey),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.error(
						'user-oauth-app-logo-previous-delete-failed',
						previousKey,
						error,
					)
				}),
			),
		)
	}

	const saved = yield* getOauthAppBySlug({
		db: input.db,
		userId: input.userId,
		slug: app.slug,
	})
	if (!saved) {
		return yield* Effect.fail(
			new Error(`OAuth app "${app.slug}" disappeared during logo update.`),
		)
	}
	return saved
})

export const deleteUserOauthAppLogoAsset = Effect.fn(
	'integrations.user-oauth-app-logo.deleteUserOauthAppLogoAsset',
)(function* (input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string | null
}) {
	if (!input.logoKey) return
	if (!input.logoKey.startsWith(userOauthAppLogoR2KeyPrefix)) return
	const logoKey = input.logoKey
	yield* r2('integrations.user-oauth-app-logo.delete', () =>
		input.env.COMMUNITY_ASSETS.delete(logoKey),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.error('user-oauth-app-logo-delete-failed', logoKey, error)
			}),
		),
	)
})

export const getUserOauthAppLogoObject = Effect.fn(
	'integrations.user-oauth-app-logo.getUserOauthAppLogoObject',
)(function* (input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string
}): Effect.fn.Return<R2ObjectBody | null, unknown> {
	if (!input.logoKey.startsWith(userOauthAppLogoR2KeyPrefix)) return null
	return yield* r2('integrations.user-oauth-app-logo.get', () =>
		input.env.COMMUNITY_ASSETS.get(input.logoKey),
	)
})

export const loadFittedUserOauthAppLogo = Effect.fn(
	'integrations.user-oauth-app-logo.loadFittedUserOauthAppLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	userId: string
	app: UserOauthApp
}): Effect.fn.Return<ServedFittedLogo | null, unknown> {
	if (!input.app.logoKey) return null
	const object = yield* getUserOauthAppLogoObject({
		env: input.env,
		logoKey: input.app.logoKey,
	})
	if (!object) return yield* serveCurrentUserOauthAppLogo(input)
	if (!logoNeedsIconFit(object.customMetadata)) {
		return servedLogoFromObject(
			object,
			input.app.logoContentType,
			userOauthAppLogoCacheControl,
		)
	}
	const sourceBytes = new Uint8Array(
		yield* r2('integrations.user-oauth-app-logo.arrayBuffer', () =>
			object.arrayBuffer(),
		),
	)
	const refitted = yield* Effect.gen(function* () {
		const updated = yield* setUserOauthAppLogo({
			db: input.db,
			env: input.env,
			userId: input.userId,
			slug: input.app.slug,
			sourceBytes,
			source: input.app.logoSource ?? 'upload',
			faviconSourceHost: input.app.faviconSourceHost,
			replaceLogoKey: input.app.logoKey,
		})
		if (!updated.logoKey) return { done: true as const, value: null }
		const fitted = yield* getUserOauthAppLogoObject({
			env: input.env,
			logoKey: updated.logoKey,
		})
		if (fitted) {
			return {
				done: true as const,
				value: servedLogoFromObject(
					fitted,
					updated.logoContentType,
					userOauthAppLogoCacheControl,
				),
			}
		}
		return { done: false as const, value: null }
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.error('user-oauth-app-logo-refit-failed', input.app.slug, error)
				return {
					done: true as const,
					value: servedFittedLogoFromBytes({
						bytes: sourceBytes,
						contentType: input.app.logoContentType,
						httpEtag: object.httpEtag,
						cacheControl: userOauthAppLogoCacheControl,
					}),
				}
			}),
		),
	)
	if (refitted.done) return refitted.value
	return yield* serveCurrentUserOauthAppLogo(input)
})

const serveCurrentUserOauthAppLogo = Effect.fn(
	'integrations.user-oauth-app-logo.serveCurrentUserOauthAppLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	userId: string
	app: UserOauthApp
}): Effect.fn.Return<ServedFittedLogo | null, unknown> {
	const current = yield* getOauthAppBySlug({
		db: input.db,
		userId: input.userId,
		slug: input.app.slug,
	})
	if (!current?.logoKey || current.logoKey === input.app.logoKey) return null
	const latest = yield* getUserOauthAppLogoObject({
		env: input.env,
		logoKey: current.logoKey,
	})
	if (!latest) return null
	return servedLogoFromObject(
		latest,
		current.logoContentType,
		userOauthAppLogoCacheControl,
	)
})
