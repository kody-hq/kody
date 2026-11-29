import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	buildCommunityIconFallbackSvg,
	renderCommunityIconFallbackPng,
} from '#worker/community/community-icon.ts'
import {
	getIdentityIconObject,
	identityIconCacheControl,
} from '#worker/repo/identity-icon.ts'
import { identityIconLeafName } from '#universal/identity-icon-leaf.ts'

export const ownerIdentityIconCacheControl =
	'private, max-age=31536000, immutable'

export const serveIdentityIcon = Effect.fn(
	'identity-icon-response.serveIdentityIcon',
)(function* (input: {
	env: Env
	repoId: string
	iconCommit: string
	ownerUserId: OwnerId
	leafName: string
	includePackageAppIcon?: boolean
	cacheControl?: string
	isServableCommit: () => Promise<boolean>
	logLabel: string
}) {
	return yield* Effect.gen(function* () {
		const { descriptor, object } = yield* legacy(
			'identity-icon-response.serveIdentityIcon.getIdentityIconObject',
			() =>
				getIdentityIconObject({
					env: input.env,
					repoId: input.repoId,
					iconCommit: input.iconCommit,
					ownerUserId: input.ownerUserId,
					leafName: input.leafName,
					includePackageAppIcon: input.includePackageAppIcon,
					isServableCommit: input.isServableCommit,
				}),
		)
		return new Response(object.body, {
			headers: {
				'Cache-Control': input.cacheControl ?? identityIconCacheControl,
				'Content-Length': String(descriptor.byteLength),
				'Content-Type': descriptor.contentType,
				ETag: object.httpEtag,
				'X-Content-Type-Options': 'nosniff',
			},
		})
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				console.error(`${input.logLabel}-load-failed`, input.repoId, error)
				const outcome2 = yield* Effect.gen(function* () {
					const fallback = yield* legacy(
						'identity-icon-response.serveIdentityIcon.renderCommunityIconFallbackPng',
						() =>
							renderCommunityIconFallbackPng(
								identityIconLeafName(input.leafName),
							),
					)
					return {
						value: new Response(new Uint8Array(fallback).buffer, {
							headers: {
								'Cache-Control': 'no-store',
								'Content-Length': String(fallback.byteLength),
								'Content-Type': 'image/png',
								'X-Content-Type-Options': 'nosniff',
							},
						}),
					}
				}).pipe(
					Effect.catchCause((cause) =>
						Effect.gen(function* () {
							if (Cause.hasInterrupts(cause))
								return yield* Effect.failCause(cause)
							const fallbackError = Cause.squash(cause)
							console.error(
								`${input.logLabel}-fallback-render-failed`,
								input.repoId,
								fallbackError,
							)
						}),
					),
				)
				if (outcome2) return outcome2.value
				return new Response(buildCommunityIconFallbackSvg(input.leafName), {
					headers: {
						'Cache-Control': 'no-store',
						'Content-Security-Policy': "default-src 'none'; sandbox",
						'Content-Type': 'image/svg+xml; charset=utf-8',
						'X-Content-Type-Options': 'nosniff',
					},
				})
			}),
		),
	)
})

export function identityIconNotFound() {
	return new Response('Not found', { status: 404 })
}
