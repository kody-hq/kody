// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	durableObject,
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import {
	getBlogPost,
	getBlogSeriesNav,
	listBlogCategoryPosts,
	listBlogPosts,
} from '#worker/blog/catalog.ts'
import { getBlogCategory } from '#universal/blog-taxonomy.ts'
import type { BlogPost } from '#worker/blog/parse-frontmatter.ts'
import { buildBlogRssXml } from '#worker/blog/rss.ts'
import { markdownResponse } from '#app/markdown-negotiation.ts'
import { parseOgTheme } from '#worker/og/palette.ts'

export function createBlogPostMarkdownHandler(_env: Env) {
	return ({ params }: { params: { slug: string } }) =>
		runEdge(
			Effect.sync(() => {
				const post = getBlogPost(params.slug)
				if (!post) {
					return markdownResponse('# Blog post not found\n', 404)
				}
				const series = getBlogSeriesNav(post.slug)
				if (!series) return markdownResponse(post.body)
				const parts = series.parts
					.map((part, index) =>
						part.slug === post.slug
							? `${index + 1}. ${part.title} (this post)`
							: `${index + 1}. [${part.title}](/blog/${part.slug})`,
					)
					.join('\n')
				return markdownResponse(
					`${post.body.trimEnd()}\n\n## ${series.title} (part ${series.part} of ${series.parts.length})\n\n${parts}\n`,
				)
			}),
		)
}

/**
 * Resolve a Satori-safe PNG/JPEG data URI for optional blog artwork.
 * Only `ogImage` is composed into the card. Headline `image` stays on
 * the post. WebP and AVIF are skipped because Satori cannot embed them.
 */
const loadBlogOgArtworkDataUri = Effect.fn('blog.loadBlogOgArtworkDataUri')(
	function* (input: {
		env: Env
		request: Request
		post: BlogPost
	}): Effect.fn.Return<string | null, unknown> {
		const artworkPath = input.post.ogImage
		const assets = input.env.ASSETS
		if (!artworkPath || !assets) return null

		const imageResponse = yield* durableObject(
			'blog.loadBlogOgArtworkDataUri.fetch',
			() => assets.fetch(new Request(new URL(artworkPath, input.request.url))),
		).pipe(Effect.mapError(outboundCause))
		if (!imageResponse.ok) return null

		const contentType = imageResponse.headers.get('content-type') ?? ''
		if (contentType !== 'image/png' && contentType !== 'image/jpeg') {
			return null
		}

		return `data:${contentType};base64,${bytesToBase64(
			new Uint8Array(
				yield* outbound(
					'blog.loadBlogOgArtworkDataUri.arrayBuffer',
					() => imageResponse.arrayBuffer(),
					{ timeout: 5_000 },
				).pipe(Effect.mapError(outboundCause)),
			),
		)}`
	},
)

export function createBlogPostOgImageHandler(env: Env) {
	return ({
		request,
		params,
	}: {
		request: Request
		params: { slug: string }
	}) =>
		runEdge(
			Effect.gen(function* () {
				const post = getBlogPost(params.slug)
				if (!post) {
					return new Response('Not found', { status: 404 as const })
				}

				// `?theme=light` renders the pale variant; anything unrecognised
				// falls back to the default rather than erroring.
				const theme = parseOgTheme(
					new URL(request.url).searchParams.get('theme'),
				)

				// Lazy import (sanctioned exception to the no-inline-imports rule):
				// the OG renderer pulls in satori and @resvg/resvg-wasm plus two wasm
				// binaries, which would otherwise bloat isolate cold starts for a
				// route that is only hit by social-media crawlers.
				const { renderBlogPostOgImage } = yield* legacy(
					'blog.createBlogPostOgImageHandler.import.og-image',
					() => import('#worker/blog/og-image.ts'),
				)
				const imageDataUri = yield* loadBlogOgArtworkDataUri({
					env,
					request,
					post,
				})
				const png = yield* legacy(
					'blog.createBlogPostOgImageHandler.renderBlogPostOgImage',
					() =>
						renderBlogPostOgImage({
							title: post.title,
							description: post.description,
							date: post.date,
							category: getBlogCategory(post.category)?.label ?? null,
							theme,
							assets: env.ASSETS,
							...(imageDataUri ? { imageDataUri } : {}),
						}),
				)

				return new Response(png, {
					status: 200 as const,
					headers: {
						'Cache-Control': 'public, max-age=3600',
						'Content-Type': 'image/png',
					},
				})
			}),
		)
}

export function createBlogRssHandler(env: Env) {
	return ({
		request,
		category: categorySlug,
	}: {
		request: Request
		category?: string
	}) =>
		runEdge(
			Effect.sync(() => {
				const category =
					categorySlug === undefined ? null : getBlogCategory(categorySlug)
				if (categorySlug !== undefined && !category) {
					return new Response('Not found', { status: 404 as const })
				}
				const origin = getAppBaseUrl({ env, requestUrl: request.url })
				const xml = buildBlogRssXml({
					origin,
					posts: category
						? listBlogCategoryPosts(category.slug)
						: listBlogPosts(),
					...(category ? { category } : {}),
				})

				return new Response(xml, {
					status: 200 as const,
					headers: {
						'Cache-Control': 'public, max-age=300',
						'Content-Type': 'application/rss+xml; charset=utf-8',
					},
				})
			}),
		)
}
