// effect-edge: waitUntil background task boundary for MCP server favicon fill and backfill
import * as Cause from 'effect/Cause'
import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	fetchFaviconBytes,
	resolveFaviconOrigin,
} from '#worker/integrations/user-oauth-app-favicon.ts'
import { setMcpServerLogo } from './mcp-server-logo.ts'
import { getMcpServerSettingRowById } from './settings-repo.ts'
import type { McpServerSettingMetadata } from './settings-types.ts'

const maxBackfillPerPage = 5

export function shouldFetchMcpServerFavicon(
	server: Pick<
		McpServerSettingMetadata,
		'url' | 'logoKey' | 'logoSource' | 'faviconSourceHost'
	>,
): boolean {
	const resolved = resolveFaviconOrigin([server.url])
	if (!resolved) return false
	if (server.logoSource === 'favicon' && server.logoKey) {
		return server.faviconSourceHost !== resolved.host
	}
	return true
}

export const fillMcpServerFavicon = Effect.fn(
	'mcp-client.mcp-server-favicon.fillMcpServerFavicon',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'COMMUNITY_ASSETS' | 'IMAGES'>
	userId: string
	serverId: string
}): Effect.fn.Return<void, unknown> {
	const row = yield* getMcpServerSettingRowById({
		db: input.db,
		userId: input.userId,
		id: input.serverId,
	})
	if (!row) return
	const server = {
		url: row.url,
		logoKey: row.logo_key,
		logoSource: row.logo_source,
		faviconSourceHost: row.favicon_source_host,
	}
	if (!shouldFetchMcpServerFavicon(server)) return
	const resolved = resolveFaviconOrigin([row.url])
	if (!resolved) return
	const bytes = yield* fetchFaviconBytes({
		origin: resolved.origin,
	})
	if (!bytes) return
	const exit = yield* Effect.exit(
		setMcpServerLogo({
			db: input.db,
			env: input.env,
			userId: input.userId,
			serverId: row.id,
			sourceBytes: bytes,
			source: 'favicon',
			faviconSourceHost: resolved.host,
		}),
	)
	if (Exit.isFailure(exit)) {
		console.error(
			'mcp-server-favicon-store-failed',
			row.id,
			getErrorMessage(Cause.squash(exit.cause)),
		)
	}
})

export const scheduleMcpServerFaviconFill = Effect.fn(
	'mcp-client.mcp-server-favicon.scheduleMcpServerFaviconFill',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'APP_DB' | 'COMMUNITY_ASSETS' | 'IMAGES'> | Pick<Env, 'APP_DB'>
	userId: string
	serverId: string
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<void> {
	if (
		!('COMMUNITY_ASSETS' in input.env) ||
		!input.env.COMMUNITY_ASSETS ||
		!('IMAGES' in input.env) ||
		!input.env.IMAGES
	) {
		return
	}
	const env = input.env as Pick<Env, 'APP_DB' | 'COMMUNITY_ASSETS' | 'IMAGES'>
	const work = fillMcpServerFavicon({
		db: input.db,
		env,
		userId: input.userId,
		serverId: input.serverId,
	}).pipe(
		Effect.catch((error: unknown) =>
			Effect.sync(() => {
				console.error(
					'mcp-server-favicon-fill-failed',
					input.serverId,
					getErrorMessage(error),
				)
			}),
		),
	)
	if (input.waitUntil) {
		input.waitUntil(runEdge(work))
		return
	}
	yield* work
})

export const backfillMissingMcpServerFavicons = Effect.fn(
	'mcp-client.mcp-server-favicon.backfillMissingMcpServerFavicons',
)(function* (input: {
	db: D1Database
	env: Pick<Env, 'APP_DB' | 'COMMUNITY_ASSETS' | 'IMAGES'> | Pick<Env, 'APP_DB'>
	userId: string
	servers: Array<McpServerSettingMetadata>
	waitUntil?: (promise: Promise<unknown>) => void
}): Effect.fn.Return<void> {
	if (
		!('COMMUNITY_ASSETS' in input.env) ||
		!input.env.COMMUNITY_ASSETS ||
		!('IMAGES' in input.env) ||
		!input.env.IMAGES
	) {
		return
	}
	const pending = input.servers
		.filter((server) => shouldFetchMcpServerFavicon(server))
		.slice(0, maxBackfillPerPage)
	if (pending.length === 0) return
	const env = input.env as Pick<Env, 'APP_DB' | 'COMMUNITY_ASSETS' | 'IMAGES'>
	const work = Effect.gen(function* () {
		for (const server of pending) {
			const exit = yield* Effect.exit(
				fillMcpServerFavicon({
					db: input.db,
					env,
					userId: input.userId,
					serverId: server.id,
				}),
			)
			if (Exit.isFailure(exit)) {
				console.error(
					'mcp-server-favicon-backfill-failed',
					server.id,
					getErrorMessage(Cause.squash(exit.cause)),
				)
			}
		}
	})
	if (input.waitUntil) {
		input.waitUntil(runEdge(work))
		return
	}
	yield* work
})
