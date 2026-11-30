import { communityIconR2ListingPrefixes } from '#worker/community/community-icon.ts'
import { orgAvatarR2OrgPrefix } from '#worker/orgs/org-avatar.ts'
import { identityIconR2RepoPrefixes } from '#worker/repo/identity-icon.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

function userAvatarPrefix(stableUserId: string) {
	return `user-avatars/${stableUserId}/`
}

async function deletePrefixStrict(input: {
	bucket: Pick<R2Bucket, 'list' | 'delete'>
	prefix: string
	label: string
}) {
	let deleted = 0
	let cursor: string | undefined
	do {
		let page: R2Objects
		try {
			page = await withDeadline(
				{ label: 'bucket.list', timeoutMs: outboundTimeoutMs.r2 },
				() => input.bucket.list({ prefix: input.prefix, cursor }),
			)
		} catch (error) {
			throw new Error(
				`${input.label} prefix listing failed for ${input.prefix}: ${getErrorMessage(error)}`,
			)
		}
		const keys = page.objects.map((object) => object.key)
		const outOfScope = keys.find((key) => !key.startsWith(input.prefix))
		if (outOfScope) {
			throw new Error(
				`${input.label} prefix listing returned an out-of-scope key for ${input.prefix}: ${outOfScope}`,
			)
		}
		if (keys.length > 0) {
			try {
				await withDeadline(
					{ label: 'bucket.delete', timeoutMs: outboundTimeoutMs.r2 },
					() => input.bucket.delete(keys),
				)
				deleted += keys.length
			} catch (error) {
				throw new Error(
					`${input.label} prefix delete failed for ${input.prefix}: ${getErrorMessage(error)}`,
				)
			}
		}
		cursor = page.truncated ? page.cursor : undefined
	} while (cursor)
	return deleted
}

export async function deleteAccountCommunityAssetPrefixes(input: {
	bucket: Pick<R2Bucket, 'list' | 'delete'>
	stableUserId: string
	listingIds: ReadonlyArray<string>
	repoIds?: ReadonlyArray<string>
}) {
	let deleted = await deletePrefixStrict({
		bucket: input.bucket,
		prefix: userAvatarPrefix(input.stableUserId),
		label: 'User avatar',
	})
	// Team (and personal) org avatars live under org-avatars/{ownerId}/, not
	// user-avatars/. Owner hard-purge and account deletion share this helper,
	// so sweep both prefixes for the same owner id.
	deleted += await deletePrefixStrict({
		bucket: input.bucket,
		prefix: orgAvatarR2OrgPrefix(input.stableUserId),
		label: 'Org avatar',
	})
	for (const listingId of new Set(input.listingIds)) {
		for (const prefix of communityIconR2ListingPrefixes(listingId)) {
			deleted += await deletePrefixStrict({
				bucket: input.bucket,
				prefix,
				label: 'Community icon',
			})
		}
	}
	for (const repoId of new Set(input.repoIds ?? [])) {
		for (const prefix of identityIconR2RepoPrefixes(repoId)) {
			deleted += await deletePrefixStrict({
				bucket: input.bucket,
				prefix,
				label: 'Identity icon',
			})
		}
	}
	return deleted
}

export async function deleteAccountEmailBlobPrefixes(input: {
	bucket: Pick<R2Bucket, 'list' | 'delete'>
	stableUserId: string
}) {
	return (
		(await deletePrefixStrict({
			bucket: input.bucket,
			prefix: `email-raw:v1:${input.stableUserId}/`,
			label: 'Email raw MIME',
		})) +
		(await deletePrefixStrict({
			bucket: input.bucket,
			prefix: `email-attachment:v1:${input.stableUserId}/`,
			label: 'Email attachment',
		}))
	)
}
