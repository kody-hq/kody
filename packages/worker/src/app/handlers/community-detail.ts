// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { personalOrgId } from '@kody-internal/shared/owner-person-ids.ts'
import { z } from 'zod'
import { toPublicCommunityListing } from '#app/community-public.ts'
import type { AuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '../operation-result.ts'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import {
	getCommunityIconObject,
	renderCommunityIconFallbackPng,
} from '#worker/community/community-icon.ts'
import { convertIconRasterToPng } from '#worker/community/icon-fit.ts'
import {
	getCommunityListingWithAggregates,
	reportCommunityListing,
} from '#worker/community/service.ts'
import type { CommunityListingRecord } from '#worker/community/types.ts'
import { parseOgTheme } from '#worker/og/palette.ts'

const reportReasonSchema = z
	.string()
	.trim()
	.min(1, 'Report reason is required.')
	.max(2000, 'Report reason must be at most 2000 characters.')

export {
	highlightReadmeFences,
	readmeForPackagePage,
} from '#app/community-package-payload.ts'

/**
 * Resolve a satori-safe data URI for the package community icon. PNG and JPEG
 * bytes embed directly; WebP is converted to PNG through Images because satori
 * cannot decode it. Load failures fall back to the generated mark.
 */
const loadCommunityOgIconDataUri = Effect.fn(
	'community-detail.loadCommunityOgIconDataUri',
)(function* (input: {
	env: Env
	listing: CommunityListingRecord
}): Effect.fn.Return<string, unknown> {
	const outcome1 = yield* Effect.gen(function* () {
		const { descriptor, object } = yield* legacy(
			'community-detail.loadCommunityOgIconDataUri.getCommunityIconObject',
			() =>
				getCommunityIconObject({
					env: input.env,
					listing: input.listing,
					iconCommit: input.listing.iconCommit,
				}),
		)
		const bytes = new Uint8Array(
			yield* legacy(
				'community-detail.loadCommunityOgIconDataUri.arrayBuffer',
				() => object.arrayBuffer(),
			),
		)
		if (
			descriptor.contentType === 'image/png' ||
			descriptor.contentType === 'image/jpeg'
		) {
			return {
				value: `data:${descriptor.contentType};base64,${bytesToBase64(bytes)}`,
			}
		}
		if (descriptor.contentType === 'image/webp') {
			const png = yield* legacy(
				'community-detail.loadCommunityOgIconDataUri.convertIconRasterToPng',
				() =>
					convertIconRasterToPng({
						images: input.env.IMAGES,
						bytes,
					}),
			)
			return { value: `data:image/png;base64,${bytesToBase64(png)}` }
		}
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				console.error('community-og-icon-load-failed', input.listing.id, error)
			}),
		),
	)
	if (outcome1) return outcome1.value

	const fallback = yield* legacy(
		'community-detail.loadCommunityOgIconDataUri.renderCommunityIconFallbackPng',
		() => renderCommunityIconFallbackPng(input.listing.name),
	)
	return `data:image/png;base64,${bytesToBase64(fallback)}`
})

export function createCommunityDetailOgImageHandler(env: Env) {
	return ({
		request,
		params,
	}: {
		request: Request
		params: { listingId: string }
	}) =>
		runEdge(
			Effect.gen(function* () {
				const listingId = params.listingId
				const listing = yield* legacy(
					'community-detail.createCommunityDetailOgImageHandler.getCommunityListingWithAggregates',
					() =>
						getCommunityListingWithAggregates({
							env,
							listingId,
							includeDelisted: false,
						}),
				)
				if (!listing) {
					return new Response('Not found', { status: 404 as const })
				}

				const publicListing = toPublicCommunityListing(listing)
				const iconDataUri = yield* loadCommunityOgIconDataUri({ env, listing })
				// `?theme=light` renders the pale variant; anything unrecognised
				// falls back to the default rather than erroring.
				const theme = parseOgTheme(
					new URL(request.url).searchParams.get('theme'),
				)

				// Lazy import (sanctioned exception to the no-inline-imports rule):
				// the OG renderer pulls in satori and @resvg/resvg-wasm plus two wasm
				// binaries, which would otherwise bloat isolate cold starts for a
				// route that is only hit by social-media crawlers.
				const { renderCommunityOgImage } = yield* legacy(
					'community-detail.createCommunityDetailOgImageHandler.import.og-image',
					() => import('#worker/community/og-image.ts'),
				)
				const png = yield* legacy(
					'community-detail.createCommunityDetailOgImageHandler.renderCommunityOgImage',
					() =>
						renderCommunityOgImage({
							name: publicListing.name,
							description: publicListing.description,
							ownerUsername: publicListing.ownerUsername,
							averageStars: publicListing.averageStars,
							ratingCount: publicListing.ratingCount,
							forkCount: publicListing.forkCount,
							iconDataUri,
							theme,
							assets: env.ASSETS,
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

export const reportWebsiteCommunityPackage = Effect.fn(
	'community-detail.reportWebsiteCommunityPackage',
)(function* (input: {
	env: Env
	user: AuthenticatedAppUser
	listingId: string
	body: unknown
}) {
	const { env, user, listingId } = input

	const body = input.body
	if (!body || typeof body !== 'object') {
		return operationResult(
			{ ok: false as const, error: 'Invalid request body.' as const },
			400,
		)
	}

	const parsedReason = reportReasonSchema.safeParse(
		(body as Record<string, unknown>).reason,
	)
	if (!parsedReason.success) {
		return operationResult(
			{
				ok: false as const,
				error:
					parsedReason.error.issues[0]?.message ?? 'Invalid report reason.',
			},
			400,
		)
	}

	return yield* Effect.gen(function* () {
		yield* legacy(
			'community-detail.reportWebsiteCommunityPackage.reportCommunityListing',
			() =>
				reportCommunityListing({
					env,
					// Reports identify the acting person, not their personal org.
					userId: personalOrgId(user.mcpUser.userId),
					listingId: listingId,
					reason: parsedReason.data,
				}),
		)
		return operationResult({ ok: true as const })
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof CommunityActionError) {
					return operationResult(
						{ ok: false as const, error: error.message },
						400,
					)
				}
				console.error('Community report submission failed:', error)
				return operationResult(
					{ ok: false as const, error: 'Unable to submit report.' as const },
					500,
				)
			}),
		),
	)
})
