// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	getPlatformProviderMarkBySlug,
	loadFittedProviderMarkLogo,
} from '#worker/integrations/provider-marks.ts'

/**
 * Public serving route for operator-curated provider brand marks. These are
 * not user assets — anyone who can see a saved-integration list may load the
 * mark.
 */
export function createProviderMarkLogoHandler(env: Env) {
	return ({ params }: { params: { slug: string } }) =>
		runEdge(
			Effect.gen(function* () {
				const mark = yield* legacy(
					'provider-mark-logo.createProviderMarkLogoHandler.getPlatformProviderMarkBySlug',
					() =>
						getPlatformProviderMarkBySlug({
							db: env.APP_DB,
							slug: params.slug,
						}),
				)
				if (!mark?.logoKey) {
					return new Response('Not found', { status: 404 as const })
				}
				const logo = yield* legacy(
					'provider-mark-logo.createProviderMarkLogoHandler.loadFittedProviderMarkLogo',
					() =>
						loadFittedProviderMarkLogo({
							env,
							mark,
						}),
				)
				if (!logo) {
					return new Response('Not found', { status: 404 as const })
				}
				return new Response(logo.body, {
					headers: {
						'Cache-Control': logo.cacheControl,
						'Content-Length': String(logo.size),
						'Content-Type': logo.contentType,
						ETag: logo.httpEtag,
						'X-Content-Type-Options': 'nosniff',
					},
				})
			}),
		)
}
