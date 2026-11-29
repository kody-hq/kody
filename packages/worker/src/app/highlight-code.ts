import * as DateTime from 'effect/DateTime'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import { parseKodyMarkdown } from '#universal/markdown.ts'
import type { BlockNode } from '@tanstack/markdown'
import {
	highlightCacheHeaderName,
	highlightServiceOrigin,
} from '#universal/highlight-cache-header.ts'
import { highlightBatchCacheRequest } from '#universal/highlight-cache-request.ts'
import {
	highlightSnippetKey,
	plainHighlightedCode,
	type HighlightedCode,
	type HighlightSnippet,
} from '#universal/highlighted-code.ts'
import type { ServerTimingEntry } from '#worker/server-timing.ts'

export type HighlightEnv = {
	HIGHLIGHT?: Fetcher
}

export type HighlightOptions = {
	serverTiming?: Array<ServerTimingEntry>
}

type HighlightCacheDesc = 'hit' | 'worker' | 'miss' | 'fallback'

function recordHighlight(
	serverTiming: Array<ServerTimingEntry> | undefined,
	startedAt: number,
	desc: HighlightCacheDesc,
) {
	if (!serverTiming) return
	serverTiming.push({
		name: 'highlight',
		durationMs: DateTime.toEpochMillis(DateTime.nowUnsafe()) - startedAt,
		desc,
	})
}

const originCacheOrigin = 'https://highlight-origin.local'
const originHighlightCacheName = 'kody-highlight-origin'

const originHighlightCache = Effect.fn('highlight-code.originHighlightCache')(
	function* () {
		if (typeof caches === 'undefined') return null
		return yield* outbound(
			'highlight-code.open',
			() => caches.open(originHighlightCacheName),
			{ timeout: outboundTimeoutMs.http },
		).pipe(Effect.mapError(outboundCause))
	},
)

function originCacheRequest(snippets: Array<HighlightSnippet>) {
	return outbound(
		'highlight-code.originCacheRequest',
		() => highlightBatchCacheRequest(originCacheOrigin, snippets),
		{ timeout: Infinity },
	).pipe(Effect.mapError(outboundCause))
}

function isHighlightedCode(value: unknown): value is HighlightedCode {
	if (typeof value !== 'object' || value === null) return false
	const item = value as HighlightedCode
	return (
		typeof item.code === 'string' &&
		typeof item.lang === 'string' &&
		typeof item.plain === 'boolean' &&
		Array.isArray(item.lines)
	)
}

const readOriginCache = Effect.fn('highlight-code.readOriginCache')(function* (
	snippets: Array<HighlightSnippet>,
) {
	return yield* Effect.gen(function* () {
		const cache = yield* originHighlightCache()
		if (!cache) return null
		const cached = yield* Effect.gen(function* () {
			const resolvedArgument = yield* originCacheRequest(snippets)
			return yield* outbound(
				'highlight-code.match',
				() => cache.match(resolvedArgument),
				{ timeout: outboundTimeoutMs.http },
			).pipe(Effect.mapError(outboundCause))
		})
		if (!cached?.ok) return null
		const body = (yield* outbound('highlight-code.json', () => cached.json(), {
			timeout: Infinity,
		}).pipe(Effect.mapError(outboundCause))) as { results?: unknown }
		if (!Array.isArray(body.results)) return null
		if (body.results.length !== snippets.length) return null
		if (!body.results.every(isHighlightedCode)) return null
		return body.results
	}).pipe(Effect.catchCause(() => Effect.succeed(null)))
})

const writeOriginCache = Effect.fn('highlight-code.writeOriginCache')(
	function* (
		snippets: Array<HighlightSnippet>,
		results: Array<HighlightedCode>,
	) {
		return yield* Effect.gen(function* () {
			const cache = yield* originHighlightCache()
			if (!cache) return
			yield* Effect.gen(function* () {
				const resolvedArgument2 = yield* originCacheRequest(snippets)
				return yield* outbound(
					'highlight-code.put',
					() =>
						cache.put(
							resolvedArgument2,
							new Response(JSON.stringify({ results }), {
								headers: {
									'content-type': 'application/json',
									'cache-control': 'public, max-age=86400',
								},
							}),
						),
					{ timeout: outboundTimeoutMs.http },
				).pipe(Effect.mapError(outboundCause))
			})
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.sync(() => {
					const error = Cause.squash(caughtCause)

					console.debug('highlight-origin-cache-write-failed', error)
				}),
			),
		)
	},
)

export const highlightSnippets = Effect.fn('highlight-code.highlightSnippets')(
	function* (
		env: HighlightEnv,
		snippets: Array<HighlightSnippet>,
		options?: HighlightOptions,
	): Effect.fn.Return<Array<HighlightedCode>, unknown> {
		if (snippets.length === 0) return []

		const startedAt = yield* Clock.currentTimeMillis
		const cached = yield* readOriginCache(snippets)
		if (cached) {
			recordHighlight(options?.serverTiming, startedAt, 'hit')
			return cached
		}

		const highlight = env.HIGHLIGHT
		if (!highlight) {
			recordHighlight(options?.serverTiming, startedAt, 'fallback')
			return snippets.map((snippet) =>
				plainHighlightedCode(snippet.code, snippet.lang),
			)
		}

		return yield* Effect.gen(function* () {
			const response = yield* outbound(
				'highlight-code.fetch',
				() =>
					highlight.fetch(`${highlightServiceOrigin}/highlight`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ snippets }),
					}),
				{ timeout: Infinity },
			).pipe(Effect.mapError(outboundCause))
			if (!response.ok) {
				return yield* Effect.fail(
					new Error(`highlight worker ${response.status}`),
				)
			}
			const body = (yield* outbound(
				'highlight-code.json',
				() => response.json(),
				{ timeout: Infinity },
			).pipe(Effect.mapError(outboundCause))) as { results?: unknown }
			if (
				!Array.isArray(body.results) ||
				body.results.length !== snippets.length
			) {
				return yield* Effect.fail(
					new Error('highlight worker returned unexpected results'),
				)
			}
			if (!body.results.every(isHighlightedCode)) {
				return yield* Effect.fail(
					new Error('highlight worker returned unexpected results'),
				)
			}
			yield* writeOriginCache(snippets, body.results)
			recordHighlight(
				options?.serverTiming,
				startedAt,
				response.headers.get(highlightCacheHeaderName) === 'hit'
					? 'worker'
					: 'miss',
			)
			return body.results
		}).pipe(
			Effect.catchCause((caughtCause) =>
				Effect.sync(() => {
					const error = Cause.squash(caughtCause)

					console.debug('highlight-binding-failed', error)
					recordHighlight(options?.serverTiming, startedAt, 'fallback')
					return snippets.map((snippet) =>
						plainHighlightedCode(snippet.code, snippet.lang),
					)
				}),
			),
		)
	},
)

function walkMarkdownTokens(
	nodes: Array<BlockNode>,
	fences: Array<HighlightSnippet>,
) {
	for (const node of nodes) {
		if (node.type === 'code') fences.push({ code: node.value, lang: node.lang })
		else if (node.type === 'list' || node.type === 'footnotes') {
			for (const item of node.items) walkMarkdownTokens(item.children, fences)
		} else if (
			'children' in node &&
			node.type !== 'paragraph' &&
			node.type !== 'heading'
		)
			walkMarkdownTokens(node.children, fences)
	}
}

export function collectMarkdownFences(
	markdown: string,
	firstParty = false,
): Array<HighlightSnippet> {
	const fences: Array<HighlightSnippet> = []
	walkMarkdownTokens(parseKodyMarkdown(markdown, firstParty).children, fences)
	return fences
}

export const highlightMarkdownFences = Effect.fn(
	'highlight-code.highlightMarkdownFences',
)(function* (
	env: HighlightEnv,
	markdown: string,
	options?: HighlightOptions & { firstParty?: boolean },
): Effect.fn.Return<Array<HighlightedCode>, unknown> {
	return yield* highlightSnippets(
		env,
		collectMarkdownFences(markdown, options?.firstParty),
		options,
	)
})

export const highlightJsonValue = Effect.fn(
	'highlight-code.highlightJsonValue',
)(function* (
	env: HighlightEnv,
	value: unknown,
	options?: HighlightOptions,
): Effect.fn.Return<HighlightedCode, unknown> {
	const code = JSON.stringify(value, null, 2) ?? 'null'
	const [result] = yield* highlightSnippets(
		env,
		[{ code, lang: 'json' }],
		options,
	)
	return result ?? plainHighlightedCode(code, 'json')
})

export function uniqueHighlightSnippets(
	snippets: Array<HighlightSnippet>,
): Array<HighlightSnippet> {
	const seen = new Set<string>()
	const unique: Array<HighlightSnippet> = []
	for (const snippet of snippets) {
		const key = highlightSnippetKey(snippet)
		if (seen.has(key)) continue
		seen.add(key)
		unique.push(snippet)
	}
	return unique
}

export function highlightResultsByKey(
	snippets: Array<HighlightSnippet>,
	results: Array<HighlightedCode>,
): Record<string, HighlightedCode> {
	const map: Record<string, HighlightedCode> = {}
	for (const [index, snippet] of snippets.entries()) {
		const result = results[index]
		if (!result) continue
		map[highlightSnippetKey(snippet)] = result
	}
	return map
}
