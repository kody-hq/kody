import { canonicalIntegrationName } from '#mcp/capabilities/integrations/integration-shared.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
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
	renamePlatformOauthApp,
	upsertPlatformOauthApp,
	type PlatformOauthAppSaveInput,
	type PlatformOauthApp,
} from './platform-apps.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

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
	try {
		const head = new TextDecoder('utf-8', { fatal: true })
			.decode(bytes.slice(0, 1024))
			.trimStart()
		if (head.startsWith('<')) return 'svg'
	} catch {
		return null
	}
	return null
}

export async function processPlatformOauthAppLogo(
	sourceBytes: Uint8Array,
	images: ImagesBinding,
): Promise<ProcessedPlatformOauthAppLogo> {
	if (
		sourceBytes.byteLength === 0 ||
		sourceBytes.byteLength > maxPlatformOauthAppLogoSourceBytes
	) {
		throw new Error(
			`Platform app logos must be between 1 byte and ${maxPlatformOauthAppLogoSourceBytes} bytes.`,
		)
	}
	const format = sniffPlatformOauthAppLogoFormat(sourceBytes)
	if (!format) {
		throw new Error('Platform app logos must be SVG, PNG, JPEG, or WebP.')
	}
	const path = (
		{
			svg: 'community-icon.svg',
			png: 'community-icon.png',
			jpeg: 'community-icon.jpeg',
			webp: 'community-icon.webp',
		} as const
	)[format]
	const processed = await processCommunityIcon({
		path,
		sourceBytes,
		images,
	})
	return {
		bytes: processed.bytes,
		contentType: processed.contentType,
	}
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

async function sha256Hex(bytes: Uint8Array) {
	const copy = new Uint8Array(bytes.byteLength)
	copy.set(bytes)
	const digest = await crypto.subtle.digest('SHA-256', copy)
	return toHex(new Uint8Array(digest))
}

async function preparePlatformLogo(input: {
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	slug: string
	sourceBytes: Uint8Array | null
}) {
	let nextKey: string | null = null
	let nextContentType: PlatformOauthAppLogoContentType | null = null
	if (input.sourceBytes) {
		const processed = await processPlatformOauthAppLogo(
			input.sourceBytes,
			input.env.IMAGES,
		)
		const contentHash = (await sha256Hex(processed.bytes)).slice(0, 16)
		nextKey = `${platformOauthAppLogoR2KeyPrefix}${input.slug}/${contentHash}.${extensionForContentType(processed.contentType)}`
		nextContentType = processed.contentType
		await withDeadline(
			{ label: 'community_assets.put', timeoutMs: outboundTimeoutMs.r2 },
			() =>
				input.env.COMMUNITY_ASSETS.put(nextKey!, processed.bytes, {
					httpMetadata: {
						contentType: processed.contentType,
						cacheControl: platformOauthAppLogoCacheControl,
					},
					customMetadata: iconFitCustomMetadata({
						platformAppSlug: input.slug,
						contentHash,
					}),
				}),
		)
	}

	return { logoKey: nextKey, logoContentType: nextContentType }
}

/**
 * The admin UI and capability share this write. A logo is immutable and
 * content-addressed. Finish its upload before changing enrollment, then
 * commit the registration, any rename, and its logo reference together.
 */
export async function savePlatformOauthAppWithLogo(input: {
	db: D1Database
	env: Pick<Env, 'SECRET_STORE_KEY' | 'COMMUNITY_ASSETS' | 'IMAGES'>
	app: PlatformOauthAppSaveInput
	newSlug?: string | null
	sourceBytes?: Uint8Array | null
}) {
	const { db, env, app, newSlug, sourceBytes } = input
	let previousKey: string | null = null
	const prepareLogo =
		sourceBytes === undefined
			? undefined
			: async (slug: string, previous: string | null) => {
					previousKey = previous
					return preparePlatformLogo({ env, slug, sourceBytes })
				}
	const saved =
		newSlug &&
		canonicalIntegrationName(newSlug) !== canonicalIntegrationName(app.slug)
			? await renamePlatformOauthApp({
					db,
					env,
					slug: app.slug,
					newSlug,
					edit: app,
					prepareLogo,
				})
			: await upsertPlatformOauthApp({ db, env, app, prepareLogo })
	if (previousKey && previousKey !== saved.logoKey)
		await deletePlatformOauthAppLogoAsset({ env, logoKey: previousKey })
	return saved
}

/**
 * Upload (sourceBytes) or clear (null) the operator logo for a platform app.
 * Assets are operator-owned like the app row itself: content-hashed keys in
 * COMMUNITY_ASSETS, immutable cache headers, previous asset deleted after a
 * successful column update.
 */
export async function setPlatformOauthAppLogo(input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	slug: string
	sourceBytes: Uint8Array | null
	/**
	 * When set, the column update is compare-and-swap on `logo_key` so a
	 * concurrent ingest cannot be overwritten by a stale lazy refit.
	 */
	replaceLogoKey?: string | null
}): Promise<PlatformOauthApp> {
	const app = await getPlatformOauthAppBySlug({
		db: input.db,
		slug: input.slug,
		includeDisabled: true,
	})
	if (!app) {
		throw new McpCallerError(
			`Platform OAuth app "${input.slug}" was not found.`,
		)
	}
	const previousKey = app.logoKey

	const { logoKey: nextKey, logoContentType: nextContentType } =
		await preparePlatformLogo({ ...input, slug: app.slug })
	const casLogoKey = input.replaceLogoKey !== undefined
	const updated = await input.db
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
			new Date().toISOString(),
			app.slug,
			...(casLogoKey ? [input.replaceLogoKey] : []),
		)
		.run()

	if ((updated.meta.changes ?? 0) === 0) {
		const current = await getPlatformOauthAppBySlug({
			db: input.db,
			slug: app.slug,
			includeDisabled: true,
		})
		if (!current) {
			throw new Error(
				`Platform OAuth app "${app.slug}" disappeared during logo update.`,
			)
		}
		// Leave nextKey. A concurrent writer can store the same content hash
		// after this lookup; deleting here can remove a live object.
		return current
	}

	if (previousKey && previousKey !== nextKey) {
		try {
			await withDeadline(
				{ label: 'community_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
				() => input.env.COMMUNITY_ASSETS.delete(previousKey),
			)
		} catch (error) {
			console.error(
				'platform-oauth-app-logo-previous-delete-failed',
				previousKey,
				error,
			)
		}
	}

	const saved = await getPlatformOauthAppBySlug({
		db: input.db,
		slug: app.slug,
		includeDisabled: true,
	})
	if (!saved) {
		throw new Error(
			`Platform OAuth app "${app.slug}" disappeared during logo update.`,
		)
	}
	return saved
}

/** Deletes the logo asset when a platform app row is removed. */
export async function deletePlatformOauthAppLogoAsset(input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string | null
}) {
	if (!input.logoKey) return
	if (!input.logoKey.startsWith(platformOauthAppLogoR2KeyPrefix)) return
	try {
		await withDeadline(
			{ label: 'community_assets.delete', timeoutMs: outboundTimeoutMs.r2 },
			() => input.env.COMMUNITY_ASSETS.delete(input.logoKey!),
		)
	} catch (error) {
		console.error('platform-oauth-app-logo-delete-failed', input.logoKey, error)
	}
}

export async function getPlatformOauthAppLogoObject(input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string
}): Promise<R2ObjectBody | null> {
	if (!input.logoKey.startsWith(platformOauthAppLogoR2KeyPrefix)) return null
	return await withDeadline(
		{ label: 'community_assets.get', timeoutMs: outboundTimeoutMs.r2 },
		() => input.env.COMMUNITY_ASSETS.get(input.logoKey),
	)
}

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
export async function loadFittedPlatformOauthAppLogo(input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	app: PlatformOauthApp
}): Promise<ServedFittedLogo | null> {
	if (!input.app.logoKey) return null
	const object = await getPlatformOauthAppLogoObject({
		env: input.env,
		logoKey: input.app.logoKey,
	})
	if (!object) return await serveCurrentPlatformOauthAppLogo(input)
	if (!logoNeedsIconFit(object.customMetadata)) {
		return servedLogoFromObject(
			object,
			input.app.logoContentType,
			platformOauthAppLogoCacheControl,
		)
	}
	const sourceBytes = new Uint8Array(await object.arrayBuffer())
	try {
		const updated = await setPlatformOauthAppLogo({
			db: input.db,
			env: input.env,
			slug: input.app.slug,
			sourceBytes,
			replaceLogoKey: input.app.logoKey,
		})
		if (!updated.logoKey) return null
		const fitted = await getPlatformOauthAppLogoObject({
			env: input.env,
			logoKey: updated.logoKey,
		})
		if (fitted) {
			return servedLogoFromObject(
				fitted,
				updated.logoContentType,
				platformOauthAppLogoCacheControl,
			)
		}
	} catch (error) {
		console.error('platform-oauth-app-logo-refit-failed', input.app.slug, error)
		return servedFittedLogoFromBytes({
			bytes: sourceBytes,
			contentType: input.app.logoContentType,
			httpEtag: object.httpEtag,
			cacheControl: platformOauthAppLogoCacheControl,
		})
	}
	return await serveCurrentPlatformOauthAppLogo(input)
}

async function serveCurrentPlatformOauthAppLogo(input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	app: PlatformOauthApp
}): Promise<ServedFittedLogo | null> {
	const current = await getPlatformOauthAppBySlug({
		db: input.db,
		slug: input.app.slug,
		includeDisabled: true,
	})
	if (!current?.logoKey || current.logoKey === input.app.logoKey) return null
	const latest = await getPlatformOauthAppLogoObject({
		env: input.env,
		logoKey: current.logoKey,
	})
	if (!latest) return null
	return servedLogoFromObject(
		latest,
		current.logoContentType,
		platformOauthAppLogoCacheControl,
	)
}
