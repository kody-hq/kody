import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { d1, outbound, r2 } from '@kody-internal/shared/effect/outbound.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { routes } from '#universal/routes.ts'
import {
	iconFitCustomMetadata,
	logoNeedsIconFit,
} from '#worker/community/icon-fit.ts'
import {
	processPlatformOauthAppLogo,
	servedFittedLogoFromBytes,
	servedLogoFromObject,
	type PlatformOauthAppLogoContentType,
	type ServedFittedLogo,
} from '#worker/integrations/platform-app-logo.ts'
import { getMcpServerSettingRowById } from './settings-repo.ts'
import type { McpServerLogoSource } from './settings-types.ts'

export const mcpServerLogoR2KeyPrefix = 'user-mcp-server-logos/'
const mcpServerLogoCacheControl = 'private, no-store'

/**
 * Relative serving path for a user-added MCP server favicon. `v` is the
 * content hash so a re-fetch busts the private cache key.
 */
export function buildMcpServerLogoPath(server: {
	id: string
	logoKey: string | null
}): string | null {
	if (!server.logoKey) return null
	const contentTag = /\/([0-9a-f]{16})[^/]*$/.exec(server.logoKey)?.[1]
	return routes.accountMcpServerLogo.href(
		{ serverId: server.id },
		contentTag ? { searchParams: { v: contentTag } } : undefined,
	)
}

export function buildMcpServerAutoLogoPath(server: {
	id: string
	logoKey?: string | null
}): string | null {
	return buildMcpServerLogoPath({
		id: server.id,
		logoKey: server.logoKey ?? null,
	})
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

const sha256Hex = Effect.fn('mcp-client.mcp-server-logo.sha256Hex')(function* (
	bytes: Uint8Array,
) {
	const copy = new Uint8Array(bytes.byteLength)
	copy.set(bytes)
	const digest = yield* outbound(
		'crypto.subtle.digest',
		() => crypto.subtle.digest('SHA-256', copy),
		{ timeout: '5 seconds' },
	)
	return toHex(new Uint8Array(digest))
})

export const setMcpServerLogo = Effect.fn(
	'mcp-client.mcp-server-logo.setMcpServerLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	userId: string
	serverId: string
	sourceBytes: Uint8Array
	source: McpServerLogoSource
	faviconSourceHost: string
	/**
	 * When set, the column update is compare-and-swap on `logo_key` so a
	 * concurrent ingest cannot be overwritten by a stale lazy refit.
	 */
	replaceLogoKey?: string | null
}): Effect.fn.Return<void, unknown> {
	const existing = yield* getMcpServerSettingRowById({
		db: input.db,
		userId: input.userId,
		id: input.serverId,
	})
	if (!existing) return
	const previousKey = existing.logo_key
	const processed = yield* processPlatformOauthAppLogo(
		input.sourceBytes,
		input.env.IMAGES,
	)
	const contentHash = (yield* sha256Hex(processed.bytes)).slice(0, 16)
	const nextKey = `${mcpServerLogoR2KeyPrefix}${input.userId}/${existing.id}/${contentHash}.${extensionForContentType(processed.contentType)}`
	yield* r2('mcp-client.mcp-server-logo.put', () =>
		input.env.COMMUNITY_ASSETS.put(nextKey, processed.bytes, {
			httpMetadata: {
				contentType: processed.contentType,
				cacheControl: mcpServerLogoCacheControl,
			},
			customMetadata: iconFitCustomMetadata({
				userId: input.userId,
				mcpServerId: existing.id,
				logoSource: input.source,
				contentHash,
			}),
		}),
	)

	const casLogoKey = input.replaceLogoKey !== undefined
	const now = new Date(yield* Clock.currentTimeMillis).toISOString()
	const updated = yield* d1('mcp-client.mcp-server-logo.updateRow', () =>
		input.db
			.prepare(
				casLogoKey
					? `UPDATE mcp_server_settings
			SET logo_key = ?, logo_content_type = ?, logo_source = ?,
				favicon_source_host = ?, updated_at = ?
			WHERE user_id = ? AND id = ? AND logo_key IS ?`
					: `UPDATE mcp_server_settings
			SET logo_key = ?, logo_content_type = ?, logo_source = ?,
				favicon_source_host = ?, updated_at = ?
			WHERE user_id = ? AND id = ?`,
			)
			.bind(
				nextKey,
				processed.contentType,
				input.source,
				input.faviconSourceHost,
				now,
				input.userId,
				existing.id,
				...(casLogoKey ? [input.replaceLogoKey] : []),
			)
			.run(),
	)

	if ((updated.meta.changes ?? 0) === 0) {
		// Leave nextKey. A concurrent writer can store the same content hash
		// after this lookup; deleting here can remove a live object.
		return
	}

	if (previousKey && previousKey !== nextKey) {
		const deleteExit = yield* Effect.exit(
			r2('mcp-client.mcp-server-logo.deletePrevious', () =>
				input.env.COMMUNITY_ASSETS.delete(previousKey),
			),
		)
		if (Exit.isFailure(deleteExit)) {
			console.error(
				'mcp-server-logo-previous-delete-failed',
				previousKey,
				Cause.squash(deleteExit.cause),
			)
		}
	}
})

export const deleteMcpServerLogoAsset = Effect.fn(
	'mcp-client.mcp-server-logo.deleteMcpServerLogoAsset',
)(function* (input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string | null
}): Effect.fn.Return<void> {
	if (!input.logoKey) return
	if (!input.logoKey.startsWith(mcpServerLogoR2KeyPrefix)) return
	const exit = yield* Effect.exit(
		r2('mcp-client.mcp-server-logo.deleteAsset', () =>
			input.env.COMMUNITY_ASSETS.delete(input.logoKey!),
		),
	)
	if (Exit.isFailure(exit)) {
		console.error(
			'mcp-server-logo-delete-failed',
			input.logoKey,
			Cause.squash(exit.cause),
		)
	}
})

export const getMcpServerLogoObject = Effect.fn(
	'mcp-client.mcp-server-logo.getMcpServerLogoObject',
)(function* (input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	logoKey: string
}): Effect.fn.Return<R2ObjectBody | null, unknown> {
	if (!input.logoKey.startsWith(mcpServerLogoR2KeyPrefix)) return null
	return yield* r2('mcp-client.mcp-server-logo.getObject', () =>
		input.env.COMMUNITY_ASSETS.get(input.logoKey),
	)
})

export const loadFittedMcpServerLogo = Effect.fn(
	'mcp-client.mcp-server-logo.loadFittedMcpServerLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	userId: string
	serverId: string
	logoKey: string
	logoContentType: string | null
	logoSource: McpServerLogoSource | null
	faviconSourceHost: string | null
}): Effect.fn.Return<ServedFittedLogo | null, unknown> {
	const object = yield* getMcpServerLogoObject({
		env: input.env,
		logoKey: input.logoKey,
	})
	if (!object) return yield* serveCurrentMcpServerLogo(input)
	if (!logoNeedsIconFit(object.customMetadata)) {
		return servedLogoFromObject(
			object,
			input.logoContentType,
			mcpServerLogoCacheControl,
		)
	}
	const sourceBytes = new Uint8Array(
		yield* r2('r2.object.arrayBuffer', () => object.arrayBuffer()),
	)
	const refitExit = yield* Effect.exit(
		Effect.gen(function* () {
			yield* setMcpServerLogo({
				db: input.db,
				env: input.env,
				userId: input.userId,
				serverId: input.serverId,
				sourceBytes,
				source: input.logoSource ?? 'favicon',
				faviconSourceHost: input.faviconSourceHost ?? '',
				replaceLogoKey: input.logoKey,
			})
			const row = yield* getMcpServerSettingRowById({
				db: input.db,
				userId: input.userId,
				id: input.serverId,
			})
			if (!row?.logo_key) return { kind: 'missing' as const }
			const fitted = yield* getMcpServerLogoObject({
				env: input.env,
				logoKey: row.logo_key,
			})
			if (fitted) {
				return {
					kind: 'served' as const,
					logo: servedLogoFromObject(
						fitted,
						row.logo_content_type,
						mcpServerLogoCacheControl,
					),
				}
			}
			return { kind: 'fallback' as const }
		}),
	)
	if (Exit.isFailure(refitExit)) {
		console.error(
			'mcp-server-logo-refit-failed',
			input.serverId,
			Cause.squash(refitExit.cause),
		)
		return servedFittedLogoFromBytes({
			bytes: sourceBytes,
			contentType: input.logoContentType,
			httpEtag: object.httpEtag,
			cacheControl: mcpServerLogoCacheControl,
		})
	}
	if (refitExit.value.kind === 'missing') return null
	if (refitExit.value.kind === 'served') return refitExit.value.logo
	return yield* serveCurrentMcpServerLogo(input)
})

const serveCurrentMcpServerLogo = Effect.fn(
	'mcp-client.mcp-server-logo.serveCurrentMcpServerLogo',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	userId: string
	serverId: string
	logoKey: string
}): Effect.fn.Return<ServedFittedLogo | null, unknown> {
	const row = yield* getMcpServerSettingRowById({
		db: input.db,
		userId: input.userId,
		id: input.serverId,
	})
	if (!row?.logo_key || row.logo_key === input.logoKey) return null
	const latest = yield* getMcpServerLogoObject({
		env: input.env,
		logoKey: row.logo_key,
	})
	if (!latest) return null
	return servedLogoFromObject(
		latest,
		row.logo_content_type,
		mcpServerLogoCacheControl,
	)
})
