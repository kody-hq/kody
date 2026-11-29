import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outbound, r2 } from '@kody-internal/shared/effect/outbound.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { routes } from '#universal/routes.ts'
import { processCommunityIcon } from '#worker/community/community-icon.ts'
import {
	iconFitCustomMetadata,
	logoNeedsIconFit,
	publicFittedIconCacheControl,
	uint8ArrayToStream,
} from '#worker/community/icon-fit.ts'
import {
	getPlatformOauthAppBySlug,
	type PlatformOauthApp,
} from './platform-apps.ts'

const platformOauthAppLogoR2KeyPrefix = 'platform-oauth-app-logos/'
const platformOauthAppLogoCacheControl = publicFittedIconCacheControl
const maxPlatformOauthAppLogoSourceBytes = 1_000_000

export type PlatformOauthAppLogoContentType =
	| 'image/png'
	| 'image/jpeg'
	| 'image/webp'

export type ServedFittedLogo = {
	body: ReadableStream
	contentType: string
	size: number
	httpEtag: string
	cacheControl: string
}

type ProcessedPlatformOauthAppLogo = {
	bytes: Uint8Array
	contentType: PlatformOauthAppLogoContentType
}

/**
 * Relative serving path for a platform app logo. The `v` parameter carries
 * the content hash from the R2 key so the immutable cache busts on upload.
 */
export function buildPlatformOauthAppLogoPath(app: {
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

/**
 * Detects the upload format from magic bytes. SVG is accepted as *input*
 * only: it is sanitized, rasterized, and fitted to WebP by the shared icon
 * pipeline, so an active image format is never stored or served.
 */
function isValidUtf8(bytes: Uint8Array): boolean {
	let i = 0
	while (i < bytes.length) {
		const b0 = bytes[i]!
		if (b0 <= 0x7f) {
			i += 1
		} else if (b0 >= 0xc2 && b0 <= 0xdf) {
			if (i + 1 >= bytes.length || (bytes[i + 1]! & 0xc0) !== 0x80) return false
			i += 2
		} else if (b0 >= 0xe0 && b0 <= 0xef) {
			if (i + 2 >= bytes.length) return false
			const b1 = bytes[i + 1]!
			const b2 = bytes[i + 2]!
			if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return false
			if (b0 === 0xe0 && b1 < 0xa0) return false
			if (b0 === 0xed && b1 >= 0xa0) return false
			i += 3
		} else if (b0 >= 0xf0 && b0 <= 0xf4) {
			if (i + 3 >= bytes.length) return false
			const b1 = bytes[i + 1]!
			const b2 = bytes[i + 2]!
			const b3 = bytes[i + 3]!
			if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80)
				return false
			if (b0 === 0xf0 && b1 < 0x90) return false
			if (b0 === 0xf4 && b1 > 0x8f) return false
			i += 4
		} else {
			return false
		}
	}
	return true
}

export function sniffPlatformOauthAppLogoFormat(
	bytes: Uint8Array,
): 'svg' | 'png' | 'jpeg' | 'webp' | null {
	if (bytes.byteLength < 4) return null
	if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) return 'png'
	if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg'
	if (
		bytes.byteLength >= 16 &&
		String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
		String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
	) {
		return 'webp'
	}
	const sample = bytes.slice(0, 1024)
	if (!isValidUtf8(sample)) return null
	const head = new TextDecoder('utf-8').decode(sample).trimStart()
	if (head.startsWith('<')) return 'svg'
	return null
}

export const processPlatformOauthAppLogo = Effect.fn(
	'integrations.platform-app-logo.processPlatformOauthAppLogo',
)(function* (
	sourceBytes: Uint8Array,
	images: ImagesBinding,
): Effect.fn.Return<ProcessedPlatformOauthAppLogo, unknown> {
	if (
		sourceBytes.byteLength === 0 ||
		sourceBytes.byteLength > maxPlatformOauthAppLogoSourceBytes
	) {
		return yield* Effect.fail(
			new Error(
				`Platform app logos must be between 1 byte and ${maxPlatformOauthAppLogoSourceBytes} bytes.`,
			),
		)
	}
	const format = sniffPlatformOauthAppLogoFormat(sourceBytes)
	if (!format) {
		return yield* Effect.fail(
			new Error('Platform app logos must be SVG, PNG, JPEG, or WebP.'),
		)
	}
	const path = (
		{
			svg: 'community-icon.svg',
			png: 'community-icon.png',
			jpeg: 'community-icon.jpeg',
			webp: 'community-icon.webp',
		} as const
	)[format]
	const processed = yield* legacy('community.processCommunityIcon', () =>
		processCommunityIcon({
			path,
			sourceBytes,
			images,
		}),
	)
	return {
		bytes: processed.bytes,
		contentType: processed.contentType,
	}
})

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

const sha256Hex = Effect.fn('integrations.platform-app-logo.sha256Hex')(
	function* (bytes: Uint8Array) {
		const copy = new Uint8Array(bytes.byteLength)
		copy.set(bytes)
		const digest = yield* outbound(
			'integrations.platform-app-logo.sha256',
			() => crypto.subtle.digest('SHA-256', copy),
			{ timeout: Duration.seconds(5) },
		)
		return toHex(new Uint8Array(digest))
	},
)

/**
 * Upload (sourceBytes) or clear (null) the operator logo for a platform app.
 * Assets are operator-owned like the app row itself: content-hashed keys in
 * COMMUNITY_ASSETS, immutable cache headers, previous asset deleted after a
 * successful column update.
 */
export const setPlatformOauthAppLogo = Effect.fn(
	'integrations.platform-app-logo.setPlatformOauthAppLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	slug: string
	sourceBytes: Uint8Array | null
	/**
	 * When set, the column update is compare-and-swap on `logo_key` so a
	 * concurrent ingest cannot be overwritten by a stale lazy refit.
	 */
	replaceLogoKey?: string | null
}): Effect.fn.Return<PlatformOauthApp, unknown> {
	const app = yield* getPlatformOauthAppBySlug({
		db: input.db,
		slug: input.slug,
		includeDisabled: true,
	})
	if (!app) {
		return yield* Effect.fail(
			new Error(`Platform OAuth app "${input.slug}" was not found.`),
		)
	}
	const previousKey = app.logoKey

	let nextKey: string | null = null
	let nextContentType: PlatformOauthAppLogoContentType | null = null
	if (input.sourceBytes) {
		const processed = yield* processPlatformOauthAppLogo(
			input.sourceBytes,
			input.env.IMAGES,
		)
		const contentHash = (yield* sha256Hex(processed.bytes)).slice(0, 16)
		const key = `${platformOauthAppLogoR2KeyPrefix}${app.slug}/${contentHash}.${extensionForContentType(processed.contentType)}`
		nextKey = key
		nextContentType = processed.contentType
		yield* r2('integrations.platform-app-logo.put', () =>
			input.env.COMMUNITY_ASSETS.put(key, processed.bytes, {
				httpMetadata: {
					contentType: processed.contentType,
					cacheControl: platformOauthAppLogoCacheControl,
				},
				customMetadata: iconFitCustomMetadata({
					platformAppSlug: app.slug,
					contentHash,
				}),
			}),
		)
	}

	const casLogoKey = input.replaceLogoKey !== undefined
	const nowIso = new Date(yield* Clock.currentTimeMillis).toISOString()
	const updated = yield* d1('integrations.platform-app-logo.updateRow', () =>
		input.db
			.prepare(
				casLogoKey
					? `UPDATE platform_oauth_apps
			SET logo_key = ?, logo_content_type = ?, updated_at = ?
			WHERE slug = ? AND logo_key IS ?`
					: `UPDATE platform_oauth_apps
			SET logo_key = ?, logo_content_type = ?, updated_at = ?
			WHERE slug = ?`,
			)
			.bind(
				nextKey,
				nextContentType,
				nowIso,
				app.slug,
				...(casLogoKey ? [input.replaceLogoKey] : []),
			)
			.run(),
	)

	if ((updated.meta.changes ?? 0) === 0) {
		const current = yield* getPlatformOauthAppBySlug({
			db: input.db,
			slug: app.slug,
			includeDisabled: true,
		})
		if (!current) {
			return yield* Effect.fail(
				new Error(
					`Platform OAuth app "${app.slug}" disappeared during logo update.`,
				),
			)
		}
		// Leave nextKey. A concurrent writer can store the same content hash
		// after this lookup; deleting here can remove a live object.
		return current
	}

	if (previousKey && previousKey !== nextKey) {
		yield* r2('integrations.platform-app-logo.deletePrevious', () =>
			input.env.COMMUNITY_ASSETS.delete(previousKey),
		).pipe(
			Effect.catch((error) =>
				Effect.sync(() => {
					console.error(
						'platform-oauth-app-logo-previous-delete-failed',
						previousKey,
						error,
					)
				}),
			),
		)
	}

	const saved = yield* getPlatformOauthAppBySlug({
		db: input.db,
		slug: app.slug,
		includeDisabled: true,
	})
	if (!saved) {
		return yield* Effect.fail(
			new Error(
				`Platform OAuth app "${app.slug}" disappeared during logo update.`,
			),
		)
	}
	return saved
})

/** Deletes the logo asset when a platform app row is removed. */
export const deletePlatformOauthAppLogoAsset = Effect.fn(
	'integrations.platform-app-logo.deletePlatformOauthAppLogoAsset',
)(function* (input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string | null
}) {
	if (!input.logoKey) return
	if (!input.logoKey.startsWith(platformOauthAppLogoR2KeyPrefix)) return
	const logoKey = input.logoKey
	yield* r2('integrations.platform-app-logo.delete', () =>
		input.env.COMMUNITY_ASSETS.delete(logoKey),
	).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.error('platform-oauth-app-logo-delete-failed', logoKey, error)
			}),
		),
	)
})

export const getPlatformOauthAppLogoObject = Effect.fn(
	'integrations.platform-app-logo.getPlatformOauthAppLogoObject',
)(function* (input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string
}): Effect.fn.Return<R2ObjectBody | null, unknown> {
	if (!input.logoKey.startsWith(platformOauthAppLogoR2KeyPrefix)) return null
	return yield* r2('integrations.platform-app-logo.get', () =>
		input.env.COMMUNITY_ASSETS.get(input.logoKey),
	)
})

export function servedLogoFromObject(
	object: R2ObjectBody,
	contentType: string | null | undefined,
	cacheControl: string,
): ServedFittedLogo {
	return {
		body: object.body,
		contentType: contentType ?? 'application/octet-stream',
		size: object.size,
		httpEtag: object.httpEtag,
		cacheControl,
	}
}

export function servedFittedLogoFromBytes(input: {
	bytes: Uint8Array
	contentType: string | null | undefined
	httpEtag: string
	cacheControl: string
}): ServedFittedLogo {
	return {
		body: uint8ArrayToStream(input.bytes),
		contentType: input.contentType ?? 'application/octet-stream',
		size: input.bytes.byteLength,
		httpEtag: input.httpEtag,
		cacheControl: input.cacheControl,
	}
}

/**
 * Serves the current platform logo, lazily re-fitting assets stored before
 * the ingest pipeline started writing 256px WebP derivatives.
 */
export const loadFittedPlatformOauthAppLogo = Effect.fn(
	'integrations.platform-app-logo.loadFittedPlatformOauthAppLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	app: PlatformOauthApp
}): Effect.fn.Return<ServedFittedLogo | null, unknown> {
	if (!input.app.logoKey) return null
	const object = yield* getPlatformOauthAppLogoObject({
		env: input.env,
		logoKey: input.app.logoKey,
	})
	if (!object) return yield* serveCurrentPlatformOauthAppLogo(input)
	if (!logoNeedsIconFit(object.customMetadata)) {
		return servedLogoFromObject(
			object,
			input.app.logoContentType,
			platformOauthAppLogoCacheControl,
		)
	}
	const sourceBytes = new Uint8Array(
		yield* r2('integrations.platform-app-logo.arrayBuffer', () =>
			object.arrayBuffer(),
		),
	)
	const refitted = yield* Effect.gen(function* () {
		const updated = yield* setPlatformOauthAppLogo({
			db: input.db,
			env: input.env,
			slug: input.app.slug,
			sourceBytes,
			replaceLogoKey: input.app.logoKey,
		})
		if (!updated.logoKey) return { done: true as const, value: null }
		const fitted = yield* getPlatformOauthAppLogoObject({
			env: input.env,
			logoKey: updated.logoKey,
		})
		if (fitted) {
			return {
				done: true as const,
				value: servedLogoFromObject(
					fitted,
					updated.logoContentType,
					platformOauthAppLogoCacheControl,
				),
			}
		}
		return { done: false as const, value: null }
	}).pipe(
		Effect.catch((error) =>
			Effect.sync(() => {
				console.error(
					'platform-oauth-app-logo-refit-failed',
					input.app.slug,
					error,
				)
				return {
					done: true as const,
					value: servedFittedLogoFromBytes({
						bytes: sourceBytes,
						contentType: input.app.logoContentType,
						httpEtag: object.httpEtag,
						cacheControl: platformOauthAppLogoCacheControl,
					}),
				}
			}),
		),
	)
	if (refitted.done) return refitted.value
	return yield* serveCurrentPlatformOauthAppLogo(input)
})

const serveCurrentPlatformOauthAppLogo = Effect.fn(
	'integrations.platform-app-logo.serveCurrentPlatformOauthAppLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	app: PlatformOauthApp
}): Effect.fn.Return<ServedFittedLogo | null, unknown> {
	const current = yield* getPlatformOauthAppBySlug({
		db: input.db,
		slug: input.app.slug,
		includeDisabled: true,
	})
	if (!current?.logoKey || current.logoKey === input.app.logoKey) return null
	const latest = yield* getPlatformOauthAppLogoObject({
		env: input.env,
		logoKey: current.logoKey,
	})
	if (!latest) return null
	return servedLogoFromObject(
		latest,
		current.logoContentType,
		platformOauthAppLogoCacheControl,
	)
})
