// effect-edge: ReadableStream callbacks are Promise boundaries
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import { outbound } from '@kody-internal/shared/effect/outbound.ts'
import * as Effect from 'effect/Effect'
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { assertMcpEventCallbackUrl } from '../mcp/events/ssrf.ts'

const maxPreviewBytes = 128 * 1024
const previewTimeoutMs = 4_000

/** Read only a bounded public HTML response and extract text metadata. */
export const fetchLinkPreviewTitle = Effect.fn('files.fetchLinkPreviewTitle')(
	function* (input: string) {
		if (!Cloudflare.compatibilityFlags.global_fetch_strictly_public) return null
		return yield* Effect.gen(function* () {
			const url = yield* Effect.try({
				try: () => {
					const url = new URL(input)
					url.hash = ''
					return assertMcpEventCallbackUrl(url.href)
				},
				catch: toEffectError,
			})
			const response = yield* outbound(
				'files.fetchPreviewHtml',
				(signal) =>
					fetch(url, {
						headers: { accept: 'text/html' },
						redirect: 'manual',
						signal: AbortSignal.any([
							signal,
							AbortSignal.timeout(previewTimeoutMs),
						]),
					}),
				{ timeout: previewTimeoutMs },
			)
			if (
				!response.ok ||
				!/^text\/html\b/i.test(response.headers.get('content-type') ?? '') ||
				!response.body
			) {
				yield* outbound(
					'files.cancelPreviewBody',
					() => response.body?.cancel(),
					{
						timeout: previewTimeoutMs,
					},
				)
				return null
			}
			const reader = response.body.getReader()
			let remaining = maxPreviewBytes
			const bounded = new ReadableStream<Uint8Array>({
				pull(controller) {
					return runEdge(
						Effect.gen(function* () {
							const chunk = yield* outbound(
								'files.readPreviewChunk',
								() => reader.read(),
								{
									timeout: previewTimeoutMs,
								},
							)
							if (chunk.done) {
								controller.close()
								return
							}
							const value = chunk.value.subarray(0, remaining)
							controller.enqueue(value)
							remaining -= value.byteLength
							if (!remaining) {
								controller.close()
								yield* outbound(
									'files.cancelTruncatedPreview',
									() => reader.cancel(),
									{
										timeout: previewTimeoutMs,
									},
								)
							}
						}),
					)
				},
				cancel: (reason) =>
					runEdge(
						outbound('files.cancelPreviewStream', () => reader.cancel(reason), {
							timeout: previewTimeoutMs,
						}),
					),
			})
			let openGraph = ''
			let title = ''
			yield* outbound(
				'files.parsePreviewHtml',
				() =>
					new HTMLRewriter()
						.on('meta[property="og:title"]', {
							element(element) {
								openGraph ||= element.getAttribute('content') ?? ''
							},
						})
						.on('title', {
							text(chunk) {
								title += chunk.text
							},
						})
						.transform(
							new Response(bounded, {
								headers: { 'content-type': 'text/html' },
							}),
						)
						.body?.pipeTo(new WritableStream()),
				{ timeout: previewTimeoutMs },
			)
			const value =
				decodeHTMLAttribute(openGraph).trim() || decodeHTML(title).trim()
			return value.replace(/\s+/g, ' ').slice(0, 300) || null
		}).pipe(Effect.orElseSucceed(() => null))
	},
)
