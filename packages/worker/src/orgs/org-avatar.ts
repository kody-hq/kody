import * as Cause from 'effect/Cause'
import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import {
	d1,
	outbound,
	outboundCause,
	r2,
} from '@kody-internal/shared/effect/outbound.ts'
import { outboundTimeoutMs } from '@kody-internal/shared/with-deadline.ts'
import { utcSqliteTimestamp } from '@kody-internal/shared/date-keys.ts'
import { toHex } from '@kody-internal/shared/hex.ts'
import { routes } from '#universal/routes.ts'
import type { UserAvatarOutputContentType } from '#universal/user-avatar-limits.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

const orgAvatarR2KeyPrefix = 'org-avatars/'
const orgAvatarCacheControl = 'public, max-age=31536000, immutable'

function extensionForContentType(contentType: UserAvatarOutputContentType) {
	switch (contentType) {
		case 'image/png':
			return 'png'
		case 'image/jpeg':
			return 'jpg'
		case 'image/webp':
			return 'webp'
		default: {
			const unreachable: never = contentType
			throw new Error(`Unsupported avatar content type: ${unreachable}`)
		}
	}
}

/** R2 listing prefix for every avatar object owned by one org. */
export function orgAvatarR2OrgPrefix(orgId: string) {
	return `${orgAvatarR2KeyPrefix}${orgId}/`
}

export function buildOrgAvatarR2Key(input: {
	orgId: string
	contentHash: string
	contentType: UserAvatarOutputContentType
}) {
	const extension = extensionForContentType(input.contentType)
	return `${orgAvatarR2OrgPrefix(input.orgId)}${input.contentHash}.${extension}`
}

export function parseOrgAvatarCacheKey(avatarKey: string): string | null {
	const match = /^org-avatars\/[^/]+\/([^/]+)$/.exec(avatarKey)
	return match?.[1] ?? null
}

export function splitOrgAvatarCacheKey(
	cacheKey: string,
): { hash: string; ext: string } | null {
	const lastDot = cacheKey.lastIndexOf('.')
	if (lastDot <= 0 || lastDot === cacheKey.length - 1) return null
	return {
		hash: cacheKey.slice(0, lastDot),
		ext: cacheKey.slice(lastDot + 1),
	}
}

export function buildOrgAvatarUrl(input: {
	slug: string
	avatarKey: string | null
}): string | null {
	if (!input.avatarKey) return null
	const cacheKey = parseOrgAvatarCacheKey(input.avatarKey)
	if (!cacheKey) return null
	const parts = splitOrgAvatarCacheKey(cacheKey)
	if (!parts) return null
	return routes.orgAvatar.href({
		orgSlug: input.slug,
		hash: parts.hash,
		ext: parts.ext,
	})
}

const sha256Hex = Effect.fn('orgs/org-avatar.sha256Hex')(function* (
	bytes: Uint8Array,
) {
	const copy = new Uint8Array(bytes.byteLength)
	copy.set(bytes)
	const digest = yield* outbound(
		'orgs/org-avatar.sha256Hex.digest',
		() => crypto.subtle.digest('SHA-256', copy),
		{ timeout: outboundTimeoutMs.http },
	).pipe(Effect.mapError(outboundCause))
	return toHex(new Uint8Array(digest))
})

export const saveOrgAvatar = Effect.fn('orgs/org-avatar.saveOrgAvatar')(
	function* (input: {
		env: Pick<Env, 'APP_DB' | 'COMMUNITY_ASSETS'>
		orgId: string
		bytes: Uint8Array
		contentType: UserAvatarOutputContentType
	}): Effect.fn.Return<string, unknown> {
		const contentHash = yield* sha256Hex(input.bytes)
		const r2Key = buildOrgAvatarR2Key({
			orgId: input.orgId,
			contentHash,
			contentType: input.contentType,
		})
		const existing = yield* d1('orgs/org-avatar.saveOrgAvatar.first', () =>
			input.env.APP_DB.prepare(
				`SELECT avatar_key FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(input.orgId)
				.first<{ avatar_key: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		if (!existing) {
			return yield* Effect.fail(new Error('Organization was not found.'))
		}
		const previousKey =
			existing.avatar_key == null ? null : String(existing.avatar_key)

		yield* r2('orgs/org-avatar.saveOrgAvatar.put', () =>
			input.env.COMMUNITY_ASSETS.put(r2Key, input.bytes, {
				httpMetadata: {
					contentType: input.contentType,
					cacheControl: orgAvatarCacheControl,
				},
				customMetadata: {
					orgId: input.orgId,
					contentHash,
				},
			}),
		).pipe(Effect.mapError(outboundCause))

		const updatedAt = utcSqliteTimestamp(
			new Date(yield* Clock.currentTimeMillis),
		)
		const update = yield* d1('orgs/org-avatar.saveOrgAvatar.run', () =>
			input.env.APP_DB.prepare(
				`UPDATE orgs
		 SET avatar_key = ?, updated_at = ?
		 WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
			)
				.bind(r2Key, updatedAt, input.orgId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((update.meta.changes ?? 0) !== 1) {
			yield* r2('orgs/org-avatar.saveOrgAvatar.delete', () =>
				input.env.COMMUNITY_ASSETS.delete(r2Key),
			).pipe(Effect.mapError(outboundCause))
			return yield* Effect.fail(
				new Error(
					'Avatar write was rejected because organization state changed.',
				),
			)
		}

		if (previousKey && previousKey !== r2Key) {
			yield* Effect.gen(function* () {
				yield* r2('orgs/org-avatar.saveOrgAvatar.delete', () =>
					input.env.COMMUNITY_ASSETS.delete(previousKey),
				).pipe(Effect.mapError(outboundCause))
			}).pipe(
				Effect.catchCause((cause) =>
					Effect.sync(function () {
						const error = Cause.squash(cause)

						console.error(
							'org-avatar-previous-delete-failed',
							previousKey,
							error,
						)
					}),
				),
			)
		}

		return r2Key
	},
)

export const deleteOrgAvatar = Effect.fn('orgs/org-avatar.deleteOrgAvatar')(
	function* (input: {
		env: Pick<Env, 'APP_DB' | 'COMMUNITY_ASSETS'>
		orgId: string
	}): Effect.fn.Return<void, unknown> {
		const existing = yield* d1('orgs/org-avatar.deleteOrgAvatar.first', () =>
			input.env.APP_DB.prepare(
				`SELECT avatar_key FROM orgs WHERE id = ?${andLiveDeletedAtSql()}`,
			)
				.bind(input.orgId)
				.first<{ avatar_key: string | null }>(),
		).pipe(Effect.mapError(outboundCause))
		if (!existing) {
			return yield* Effect.fail(new Error('Organization was not found.'))
		}
		const previousKey =
			existing.avatar_key == null ? null : String(existing.avatar_key)

		const updatedAt = utcSqliteTimestamp(
			new Date(yield* Clock.currentTimeMillis),
		)
		const update = yield* d1('orgs/org-avatar.deleteOrgAvatar.run', () =>
			input.env.APP_DB.prepare(
				`UPDATE orgs
		 SET avatar_key = NULL, updated_at = ?
		 WHERE id = ? AND deleting_at IS NULL${andLiveDeletedAtSql()}`,
			)
				.bind(updatedAt, input.orgId)
				.run(),
		).pipe(Effect.mapError(outboundCause))
		if ((update.meta.changes ?? 0) !== 1) {
			return yield* Effect.fail(
				new Error(
					'Avatar delete was rejected because organization state changed.',
				),
			)
		}

		if (!previousKey) return undefined
		yield* Effect.gen(function* () {
			yield* r2('orgs/org-avatar.deleteOrgAvatar.delete', () =>
				input.env.COMMUNITY_ASSETS.delete(previousKey),
			).pipe(Effect.mapError(outboundCause))
		}).pipe(
			Effect.catchCause((cause) =>
				Effect.sync(function () {
					const error = Cause.squash(cause)

					console.error('org-avatar-delete-failed', previousKey, error)
				}),
			),
		)
	},
)

export const getOrgAvatarObject = Effect.fn(
	'orgs/org-avatar.getOrgAvatarObject',
)(function* (input: {
	env: Pick<Env, 'COMMUNITY_ASSETS'>
	avatarKey: string
}): Effect.fn.Return<R2ObjectBody | null, unknown> {
	if (!input.avatarKey.startsWith(orgAvatarR2KeyPrefix)) {
		return null
	}
	return yield* r2('orgs/org-avatar.getOrgAvatarObject.get', () =>
		input.env.COMMUNITY_ASSETS.get(input.avatarKey),
	).pipe(Effect.mapError(outboundCause))
})
