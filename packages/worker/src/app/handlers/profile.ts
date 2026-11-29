// effect-edge: framework callbacks return Promises
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { bytesToBase64 } from '@kody-internal/shared/base64.ts'
import { getUserAvatarObject } from '#worker/community/avatar.ts'
import { getCommunityProfileByUsername } from '#worker/community/profile-service.ts'
import type { CommunityProfileRecord } from '#worker/community/types.ts'
import { listOrganizationsForPerson } from '#worker/orgs/repo.ts'
import { parseOgTheme } from '#worker/og/palette.ts'

/**
 * A non-personal organization has no person profile behind its handle. Its
 * members and grant-only collaborators (the people its org switcher lists)
 * get the organization home there; everyone else gets the 404.
 */
export const findMemberOrganization = Effect.fn(
	'profile.findMemberOrganization',
)(function* (env: Env, request: Request, slug: string) {
	const user = yield* legacy(
		'profile.findMemberOrganization.readAuthenticatedAppUser',
		() => readAuthenticatedAppUser(request, env),
	)
	if (!user) return null
	const organizations = yield* legacy(
		'profile.findMemberOrganization.listOrganizationsForPerson',
		() => listOrganizationsForPerson(env.APP_DB, user.mcpUser.userId),
	)
	return organizations.find((org) => org.slug === slug && !org.personal) ?? null
})

/**
 * Resolve a satori-safe data URI for the profile avatar. PNG and JPEG bytes
 * embed directly; WebP (unsupported by satori) and load failures fall back to
 * a null placeholder so the OG renderer can draw an initial-letter circle.
 */
const loadProfileOgAvatarDataUri = Effect.fn(
	'profile.loadProfileOgAvatarDataUri',
)(function* (input: {
	env: Env
	profile: CommunityProfileRecord
}): Effect.fn.Return<string | null, unknown> {
	if (!input.profile.avatarKey) return null

	return yield* Effect.gen(function* () {
		const object = yield* legacy(
			'profile.loadProfileOgAvatarDataUri.getUserAvatarObject',
			() =>
				getUserAvatarObject({
					env: input.env,
					avatarKey: input.profile.avatarKey!,
				}),
		)
		if (!object) return null

		const contentType = object.httpMetadata?.contentType ?? ''
		if (contentType !== 'image/png' && contentType !== 'image/jpeg') {
			return null
		}

		const bytes = new Uint8Array(
			yield* legacy('profile.loadProfileOgAvatarDataUri.arrayBuffer', () =>
				object.arrayBuffer(),
			),
		)
		return `data:${contentType};base64,${bytesToBase64(bytes)}`
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				console.error(
					'profile-og-avatar-load-failed',
					input.profile.username,
					error,
				)
				return null
			}),
		),
	)
})

export function createProfileOgImageHandler(env: Env) {
	return ({
		request,
		params,
	}: {
		request: Request
		params: { username: string }
	}) =>
		runEdge(
			Effect.gen(function* () {
				const profile = yield* legacy(
					'profile.createProfileOgImageHandler.getCommunityProfileByUsername',
					() =>
						getCommunityProfileByUsername({
							env,
							username: params.username,
							includePrivate: false,
						}),
				)
				if (!profile) {
					return new Response('Not found', { status: 404 as const })
				}

				const avatarDataUri = yield* loadProfileOgAvatarDataUri({
					env,
					profile,
				})
				// `?theme=light` renders the pale variant; anything unrecognised
				// falls back to the default rather than erroring.
				const theme = parseOgTheme(
					new URL(request.url).searchParams.get('theme'),
				)

				// Lazy import (sanctioned exception to the no-inline-imports rule):
				// the OG renderer pulls in satori and @resvg/resvg-wasm plus two wasm
				// binaries, which would otherwise bloat isolate cold starts for a
				// route that is only hit by social-media crawlers.
				const { renderProfileOgImage } = yield* legacy(
					'profile.createProfileOgImageHandler.import.profile-og-image',
					() => import('#worker/community/profile-og-image.ts'),
				)
				const png = yield* legacy(
					'profile.createProfileOgImageHandler.renderProfileOgImage',
					() =>
						renderProfileOgImage({
							displayName: profile.displayName,
							username: profile.username,
							bio: profile.bio,
							publicPackageCount: profile.publicPackageCount,
							listingCount: profile.listingCount,
							avatarDataUri,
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
