import * as Effect from 'effect/Effect'
import * as Cause from 'effect/Cause'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import {
	auditDatabaseFromEnv,
	getRequestIp,
	logAuditEvent,
} from '#worker/audit-log.ts'
import { requireUserWithRole } from '#app/permissions-server.ts'
import { CommunityActionError } from '#worker/community/errors.ts'
import { setCommunityListingFeatured } from '#worker/community/service.ts'
import { operationResult } from '../operation-result.ts'

const communityFeaturePostSchema = z.object({
	featured: z.boolean(),
})

export const featureWebsiteCommunityPackage = Effect.fn(
	'community-feature.featureWebsiteCommunityPackage',
)(function* (input: {
	env: Env
	request: Request
	listingId: string
	body: unknown
}) {
	const { env, request, listingId } = input

	let actor!: Awaited<ReturnType<typeof requireUserWithRole>>
	const outcome1 = yield* Effect.gen(function* () {
		actor = yield* legacy(
			'community-feature.featureWebsiteCommunityPackage.requireUserWithRole',
			() => requireUserWithRole(request, env, 'admin'),
		)
	}).pipe(
		Effect.catchCause((cause) =>
			Effect.gen(function* () {
				if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
				const error = Cause.squash(cause)
				if (error instanceof Response)
					return {
						value: operationResult(
							{ ok: false as const, error: 'Forbidden.' as const },
							error.status,
						),
					}
				return yield* Effect.fail(error)
			}),
		),
	)
	if (outcome1) return outcome1.value

	const body = input.body
	const parsed = communityFeaturePostSchema.safeParse(body)
	if (!parsed.success) {
		return operationResult(
			{ ok: false as const, error: 'Invalid request body.' as const },
			400,
		)
	}

	return yield* Effect.gen(function* () {
		const listing = yield* legacy(
			'community-feature.featureWebsiteCommunityPackage.setCommunityListingFeatured',
			() =>
				setCommunityListingFeatured({
					env,
					listingId: listingId,
					featured: parsed.data.featured,
				}),
		)
		yield* Effect.forkDetach(
			legacy(
				'community-feature.featureWebsiteCommunityPackage.logAuditEvent',
				() =>
					logAuditEvent({
						db: auditDatabaseFromEnv(env),
						category: 'admin',
						action: 'community_listing_feature',
						result: 'success',
						email: actor.email,
						ip: getRequestIp(request) ?? undefined,
						path: new URL(request.url).pathname,
						reason: `listing_id=${listing.id};featured=${parsed.data.featured}`,
					}),
			),
			{ startImmediately: true },
		)
		return operationResult({ ok: true as const, featured: listing.featured })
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
				console.error('Community feature update failed:', error)
				return operationResult(
					{
						ok: false as const,
						error: 'Unable to update featuring for this listing.' as const,
					},
					500,
				)
			}),
		),
	)
})
