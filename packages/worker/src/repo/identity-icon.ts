// effect-edge: cachified and withAccountWriteLease callbacks require Promise
import { cachified } from '@epic-web/cachified'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	kv as kvOutbound,
	outbound,
	outboundCause,
	r2,
} from '@kody-internal/shared/effect/outbound.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import { identityIconLeafName } from '#universal/identity-icon-leaf.ts'
import {
	assertAccountWritableDb,
	withAccountWriteLease,
} from '#worker/account/deletion-state.ts'
import {
	processCommunityIcon,
	renderCommunityIconFallbackPng,
} from '#worker/community/community-icon.ts'
import {
	fitIconRaster,
	iconFitCustomMetadata,
	publicFittedIconCacheControl,
} from '#worker/community/icon-fit.ts'
import {
	createKvCachifiedCache,
	derivedCacheKeyPrefix,
} from '#worker/kv-cachified.ts'
import { deleteKvKeys } from '#worker/kv-delete.ts'
import { readFirstArtifactFileAtCommit } from './artifact-file.ts'
import { updateEntitySource } from './entity-sources.ts'
import {
	identityIconAliasPaths,
	identityIconSourcePaths,
	isIdentityIconSourcePath,
	type IdentityIconSourcePath,
} from './identity-icon-paths.ts'
import type { EntityKind, EntitySourceRow } from './types.ts'

export const identityIconVersion = 1 as const
const identityIconDescriptorTtlMs = 30 * 24 * 60 * 60 * 1000
const identityIconCachifiedTimeout = Duration.seconds(30)
export const identityIconCacheControl = publicFittedIconCacheControl

type IdentityIconContentType = 'image/png' | 'image/webp' | 'image/jpeg'

type IdentityIconDescriptor = {
	version: typeof identityIconVersion
	repoId: string
	iconCommit: string
	r2Key: string
	contentType: IdentityIconContentType
	sourcePath: IdentityIconSourcePath | null
	byteLength: number
}

export function buildIdentityIconCacheKey(input: {
	repoId: string
	commit: string
}) {
	return `identity-icon:v${identityIconVersion}:${input.repoId}:${input.commit}`
}

export function buildIdentityIconR2Key(input: {
	repoId: string
	commit: string
}) {
	return `identity-icon:v${identityIconVersion}/${input.repoId}/${input.commit}/asset`
}

export function identityIconKvRepoPrefixes(repoId: string) {
	return [
		`${derivedCacheKeyPrefix}identity-icon:v${identityIconVersion}:${repoId}:`,
	]
}

export function identityIconR2RepoPrefixes(repoId: string) {
	return [`identity-icon:v${identityIconVersion}/${repoId}/`]
}

export function identityIconCommitForKind(input: {
	entityKind: EntityKind
	publishedCommit: string | null
	indexedCommit: string | null
}) {
	if (input.entityKind === 'package') {
		return input.publishedCommit
	}
	return input.indexedCommit ?? input.publishedCommit
}

export function identityIconCommitForSource(source: EntitySourceRow) {
	return identityIconCommitForKind({
		entityKind: source.entity_kind,
		publishedCommit: source.published_commit,
		indexedCommit: source.indexed_commit,
	})
}

export const getIdentityIconObject = Effect.fn('repo.getIdentityIconObject')(
	function* (input: {
		env: Env
		repoId: string
		iconCommit: string
		ownerUserId: OwnerId
		leafName: string
		includePackageAppIcon?: boolean
		isServableCommit: () => Promise<boolean>
	}) {
		const baseCache = createKvCachifiedCache(input.env.BUNDLE_ARTIFACTS_KV)
		const cache = {
			...baseCache,
			set(key: string, entry: Parameters<typeof baseCache.set>[1]) {
				return runEdge(
					Effect.gen(function* () {
						const servable = yield* legacy(
							'repo.identityIcon.isServableCommit',
							() => input.isServableCommit(),
						)
						if (!servable) return
						const write = () => Promise.resolve(baseCache.set(key, entry))
						if (typeof input.env.APP_DB.prepare === 'function') {
							yield* legacy('account.withAccountWriteLease', () =>
								withAccountWriteLease({
									db: input.env.APP_DB,
									stableUserId: input.ownerUserId,
									env: input.env,
									write,
								}),
							)
						} else {
							yield* kvOutbound('repo.identityIcon.cacheSet', write).pipe(
								Effect.mapError(outboundCause),
							)
						}
					}),
				)
			},
		}
		const key = buildIdentityIconCacheKey({
			repoId: input.repoId,
			commit: input.iconCommit,
		})
		const expectedR2Key = buildIdentityIconR2Key({
			repoId: input.repoId,
			commit: input.iconCommit,
		})
		const loadDescriptor = (forceFresh = false) =>
			outbound(
				'repo.identityIcon.cachified',
				() =>
					cachified({
						key,
						cache,
						ttl: identityIconDescriptorTtlMs,
						forceFresh,
						checkValue: (value) =>
							isIdentityIconDescriptor(value) &&
							value.repoId === input.repoId &&
							value.iconCommit === input.iconCommit &&
							value.r2Key === expectedR2Key,
						getFreshValue: () => runEdge(createIdentityIconDescriptor(input)),
					}),
				{ timeout: identityIconCachifiedTimeout },
			).pipe(Effect.mapError(outboundCause))

		let descriptor = yield* loadDescriptor()
		let object = yield* r2('repo.identityIcon.getObject', () =>
			input.env.COMMUNITY_ASSETS.get(descriptor.r2Key),
		).pipe(Effect.mapError(outboundCause))
		if (!object) {
			yield* kvOutbound('repo.identityIcon.cacheDelete', () =>
				cache.delete(key),
			).pipe(Effect.mapError(outboundCause))
			descriptor = yield* loadDescriptor(true)
			object = yield* r2('repo.identityIcon.getObjectRetry', () =>
				input.env.COMMUNITY_ASSETS.get(descriptor.r2Key),
			).pipe(Effect.mapError(outboundCause))
		}
		if (!object) {
			return yield* Effect.fail(
				new Error(
					`Identity icon object "${descriptor.r2Key}" was not available after regeneration.`,
				),
			)
		}
		return { descriptor, object }
	},
)

export const deleteIdentityIconAssets = Effect.fn(
	'repo.deleteIdentityIconAssets',
)(function* (input: {
	env: Pick<Env, 'BUNDLE_ARTIFACTS_KV' | 'COMMUNITY_ASSETS'>
	repoId: string
	keepCommits?: ReadonlyArray<string>
}) {
	if (
		!input.env.BUNDLE_ARTIFACTS_KV?.list ||
		!input.env.COMMUNITY_ASSETS?.list
	) {
		return
	}
	const keptKvKeys = new Set(
		(input.keepCommits ?? []).map(
			(commit) =>
				derivedCacheKeyPrefix +
				buildIdentityIconCacheKey({ repoId: input.repoId, commit }),
		),
	)
	const keptR2Keys = new Set(
		(input.keepCommits ?? []).map((commit) =>
			buildIdentityIconR2Key({ repoId: input.repoId, commit }),
		),
	)
	for (const prefix of identityIconKvRepoPrefixes(input.repoId)) {
		let kvCursor: string | undefined
		do {
			const cursor = kvCursor
			const page = yield* kvOutbound('repo.identityIcon.kvList', () =>
				input.env.BUNDLE_ARTIFACTS_KV.list({
					prefix,
					cursor,
				}),
			).pipe(Effect.mapError(outboundCause))
			yield* legacy('kv.deleteKvKeys', () =>
				deleteKvKeys(
					input.env.BUNDLE_ARTIFACTS_KV,
					page.keys
						.map((key) => key.name)
						.filter((name) => !keptKvKeys.has(name)),
				),
			)
			kvCursor = page.list_complete ? undefined : page.cursor
		} while (kvCursor)
	}
	for (const prefix of identityIconR2RepoPrefixes(input.repoId)) {
		let r2Cursor: string | undefined
		do {
			const cursor = r2Cursor
			const page = yield* r2('repo.identityIcon.r2List', () =>
				input.env.COMMUNITY_ASSETS.list({
					prefix,
					cursor,
				}),
			).pipe(Effect.mapError(outboundCause))
			const objectKeysToDelete = page.objects
				.map((object) => object.key)
				.filter((objectKey) => !keptR2Keys.has(objectKey))
			yield* Effect.forEach(
				objectKeysToDelete,
				(objectKey) =>
					r2('repo.identityIcon.r2Delete', () =>
						input.env.COMMUNITY_ASSETS.delete(objectKey),
					).pipe(Effect.mapError(outboundCause)),
				{ concurrency: 'unbounded' },
			)
			r2Cursor = page.truncated ? page.cursor : undefined
		} while (r2Cursor)
	}
})

/**
 * Push/publish hook: stamp the indexed commit for live-at-HEAD repos and drop
 * superseded derived marks so the next list request regenerates from the new
 * commit. Failures must not unwind publish.
 */
export const refreshIdentityIconForSource = Effect.fn(
	'repo.refreshIdentityIconForSource',
)(function* (input: {
	env: Env
	source: EntitySourceRow
	iconCommit: string
	indexLiveHead?: boolean
}) {
	if (input.indexLiveHead && input.source.entity_kind === 'repo') {
		yield* updateEntitySource(input.env.APP_DB, {
			id: input.source.id,
			userId: input.source.user_id,
			indexedCommit: input.iconCommit,
		})
	}
	yield* deleteIdentityIconAssets({
		env: input.env,
		repoId: input.source.repo_id,
		keepCommits: [input.iconCommit],
	})
})

const createIdentityIconDescriptor = Effect.fn(
	'repo.createIdentityIconDescriptor',
)(function* (input: {
	env: Env
	repoId: string
	iconCommit: string
	ownerUserId: OwnerId
	leafName: string
	includePackageAppIcon?: boolean
	isServableCommit: () => Promise<boolean>
}): Effect.fn.Return<IdentityIconDescriptor, unknown> {
	const writeEffect = Effect.gen(function* () {
		if (typeof input.env.APP_DB.prepare === 'function') {
			yield* legacy('account.assertAccountWritableDb', () =>
				assertAccountWritableDb(input.env.APP_DB, input.ownerUserId),
			)
		}
		const iconSource = yield* loadIdentityIconSource(input)
		const processed = iconSource
			? yield* legacy('community.processCommunityIcon', () =>
					processCommunityIcon({
						path: iconSource.path,
						sourceBytes: iconSource.bytes,
						images: input.env.IMAGES,
					}),
				)
			: yield* Effect.gen(function* () {
					const fallbackBytes = yield* legacy(
						'community.renderCommunityIconFallbackPng',
						() =>
							renderCommunityIconFallbackPng(
								identityIconLeafName(input.leafName),
							),
					)
					return yield* legacy('community.fitIconRaster', () =>
						fitIconRaster({
							images: input.env.IMAGES,
							bytes: fallbackBytes,
						}),
					)
				})
		const r2Key = buildIdentityIconR2Key({
			repoId: input.repoId,
			commit: input.iconCommit,
		})
		yield* r2('repo.identityIcon.r2Put', () =>
			input.env.COMMUNITY_ASSETS.put(r2Key, processed.bytes, {
				httpMetadata: {
					contentType: processed.contentType,
					cacheControl: identityIconCacheControl,
				},
				customMetadata: iconFitCustomMetadata({
					repoId: input.repoId,
					iconCommit: input.iconCommit,
					sourcePath: iconSource?.path ?? '',
				}),
			}),
		).pipe(Effect.mapError(outboundCause))
		const stillServable = yield* legacy(
			'repo.identityIcon.isServableCommit',
			() => input.isServableCommit(),
		)
		if (!stillServable) {
			yield* r2('repo.identityIcon.r2DeleteStale', () =>
				input.env.COMMUNITY_ASSETS.delete(r2Key),
			).pipe(Effect.mapError(outboundCause))
			return yield* Effect.fail(
				new Error(
					`Identity icon for repo "${input.repoId}" was removed while it was generated.`,
				),
			)
		}
		return {
			version: identityIconVersion,
			repoId: input.repoId,
			iconCommit: input.iconCommit,
			r2Key,
			contentType: processed.contentType,
			sourcePath: iconSource?.path ?? null,
			byteLength: processed.bytes.byteLength,
		} satisfies IdentityIconDescriptor
	})
	return typeof input.env.APP_DB.prepare === 'function'
		? yield* legacy('account.withAccountWriteLease', () =>
				withAccountWriteLease({
					db: input.env.APP_DB,
					stableUserId: input.ownerUserId,
					env: input.env,
					write: () => runEdge(writeEffect),
				}),
			)
		: yield* writeEffect
})

const loadIdentityIconSource = Effect.fn('repo.loadIdentityIconSource')(
	function* (input: {
		env: Env
		repoId: string
		iconCommit: string
		includePackageAppIcon?: boolean
	}): Effect.fn.Return<
		{
			path: IdentityIconSourcePath
			bytes: Uint8Array
		} | null,
		unknown
	> {
		const found = yield* readFirstArtifactFileAtCommit({
			env: input.env,
			repoId: input.repoId,
			commit: input.iconCommit,
			filePaths: input.includePackageAppIcon
				? identityIconSourcePaths
				: identityIconAliasPaths,
		})
		if (!found || !isIdentityIconSourcePath(found.path)) return null
		return { path: found.path, bytes: found.bytes }
	},
)

function isIdentityIconDescriptor(
	value: unknown,
): value is IdentityIconDescriptor {
	if (!value || typeof value !== 'object') return false
	const descriptor = value as Partial<IdentityIconDescriptor>
	return (
		descriptor.version === identityIconVersion &&
		typeof descriptor.repoId === 'string' &&
		typeof descriptor.iconCommit === 'string' &&
		typeof descriptor.r2Key === 'string' &&
		['image/png', 'image/webp', 'image/jpeg'].includes(
			descriptor.contentType ?? '',
		) &&
		(descriptor.sourcePath === null ||
			isIdentityIconSourcePath(descriptor.sourcePath ?? '')) &&
		typeof descriptor.byteLength === 'number'
	)
}
