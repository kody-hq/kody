// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'

export type NewsletterPageError =
	| 'invalid_email'
	| 'rate_limited'
	| 'unavailable'
	| 'invalid_link'
	| 'verification_failed'

type NewsletterPageStatus = 'sent' | 'confirmed'

export type NewsletterPageData = {
	status: NewsletterPageStatus | null
	error: NewsletterPageError | null
	latest: { slug: string; title: string; description: string } | null
	turnstileSiteKey: string | null
}

const pageErrors = new Set<NewsletterPageError>([
	'invalid_email',
	'rate_limited',
	'unavailable',
	'invalid_link',
	'verification_failed',
])

export const loadNewsletterPage = createServerFn({ method: 'GET' })
	.validator((search: string) => {
		if (
			typeof search !== 'string' ||
			(search !== '' && !search.startsWith('?'))
		)
			throw new Error('Invalid search')
		return search
	})
	.handler(({ data: search }) =>
		runEdge(
			Effect.gen(function* (): Effect.fn.Return<NewsletterPageData, unknown> {
				const [
					{ listBlogCategoryPosts, listBlogPosts },
					{ env },
					{ getTurnstileSiteKey },
					{ getEnv },
				] = yield* Effect.all(
					[
						loadServerModule(
							'../../src/blog/catalog.ts',
							() => import('../../src/blog/catalog.ts'),
						),
						loadServerModule(
							'cloudflare:workers',
							() => import('cloudflare:workers'),
						),
						loadServerModule(
							'../../src/app/public-form-protection.ts',
							() => import('../../src/app/public-form-protection.ts'),
						),
						loadServerModule(
							'../../src/app/env.ts',
							() => import('../../src/app/env.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const params = new URLSearchParams(search)
				const status = params.get('status')
				const error = params.get('error')
				// Product updates are the closest thing to a newsletter issue; fall
				// back to the newest post of any kind.
				const post = listBlogCategoryPosts('updates')[0] ?? listBlogPosts()[0]
				return {
					status: status === 'sent' || status === 'confirmed' ? status : null,
					error: pageErrors.has(error as NewsletterPageError)
						? (error as NewsletterPageError)
						: null,
					latest: post
						? {
								slug: post.slug,
								title: post.title,
								description: post.description,
							}
						: null,
					turnstileSiteKey: getTurnstileSiteKey(getEnv(env)),
				}
			}),
		),
	)
