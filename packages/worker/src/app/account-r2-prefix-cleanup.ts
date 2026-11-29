import * as Effect from 'effect/Effect'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { r2, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import { communityIconR2ListingPrefixes } from '#worker/community/community-icon.ts'
import { orgAvatarR2OrgPrefix } from '#worker/orgs/org-avatar.ts'
import { identityIconR2RepoPrefixes } from '#worker/repo/identity-icon.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'

function userAvatarPrefix(stableUserId: string) {
	return `user-avatars/${stableUserId}/`
}

const deletePrefixStrict = Effect.fn(
	'account-r2-prefix-cleanup.deletePrefixStrict',
)(function* (input: {
	bucket: Pick<R2Bucket, 'list' | 'delete'>
	prefix: string
	label: string
}) {
	let deleted = 0
	let cursor: string | undefined
	do {
		let page: R2Objects
		{
			const attempt = yield* Effect.exit(
				Effect.gen(function* () {
					return yield* r2('account-r2-prefix-cleanup.list', () =>
						input.bucket.list({ prefix: input.prefix, cursor }),
					).pipe(Effect.mapError(outboundCause))
				}),
			)
			if (Exit.isFailure(attempt)) {
				const error = Cause.squash(attempt.cause)

				return yield* Effect.fail(
					new Error(
						`${input.label} prefix listing failed for ${input.prefix}: ${getErrorMessage(error)}`,
					),
				)
			} else {
				page = attempt.value
			}
		}
		const keys = page.objects.map((object) => object.key)
		const outOfScope = keys.find((key) => !key.startsWith(input.prefix))
		if (outOfScope) {
			return yield* Effect.fail(
				new Error(
					`${input.label} prefix listing returned an out-of-scope key for ${input.prefix}: ${outOfScope}`,
				),
			)
		}
		if (keys.length > 0) {
			yield* Effect.gen(function* () {
				yield* r2('account-r2-prefix-cleanup.delete', () =>
					input.bucket.delete(keys),
				).pipe(Effect.mapError(outboundCause))
				deleted += keys.length
			}).pipe(
				Effect.catchCause((caughtCause) =>
					Effect.gen(function* () {
						const error = Cause.squash(caughtCause)

						return yield* Effect.fail(
							new Error(
								`${input.label} prefix delete failed for ${input.prefix}: ${getErrorMessage(error)}`,
							),
						)
					}),
				),
			)
		}
		cursor = page.truncated ? page.cursor : undefined
	} while (cursor)
	return deleted
})

export const deleteAccountCommunityAssetPrefixes = Effect.fn(
	'account-r2-prefix-cleanup.deleteAccountCommunityAssetPrefixes',
)(function* (input: {
	bucket: Pick<R2Bucket, 'list' | 'delete'>
	stableUserId: string
	listingIds: ReadonlyArray<string>
	repoIds?: ReadonlyArray<string>
}) {
	let deleted = yield* deletePrefixStrict({
		bucket: input.bucket,
		prefix: userAvatarPrefix(input.stableUserId),
		label: 'User avatar',
	})
	// Team (and personal) org avatars live under org-avatars/{ownerId}/, not
	// user-avatars/. Owner hard-purge and account deletion share this helper,
	// so sweep both prefixes for the same owner id.
	deleted += yield* deletePrefixStrict({
		bucket: input.bucket,
		prefix: orgAvatarR2OrgPrefix(input.stableUserId),
		label: 'Org avatar',
	})
	for (const listingId of new Set(input.listingIds)) {
		for (const prefix of communityIconR2ListingPrefixes(listingId)) {
			deleted += yield* deletePrefixStrict({
				bucket: input.bucket,
				prefix,
				label: 'Community icon',
			})
		}
	}
	for (const repoId of new Set(input.repoIds ?? [])) {
		for (const prefix of identityIconR2RepoPrefixes(repoId)) {
			deleted += yield* deletePrefixStrict({
				bucket: input.bucket,
				prefix,
				label: 'Identity icon',
			})
		}
	}
	return deleted
})

export const deleteAccountEmailBlobPrefixes = Effect.fn(
	'account-r2-prefix-cleanup.deleteAccountEmailBlobPrefixes',
)(function* (input: {
	bucket: Pick<R2Bucket, 'list' | 'delete'>
	stableUserId: string
}) {
	return (
		(yield* deletePrefixStrict({
			bucket: input.bucket,
			prefix: `email-raw:v1:${input.stableUserId}/`,
			label: 'Email raw MIME',
		})) +
		(yield* deletePrefixStrict({
			bucket: input.bucket,
			prefix: `email-attachment:v1:${input.stableUserId}/`,
			label: 'Email attachment',
		}))
	)
})
