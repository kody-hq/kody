import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	ProtocolError,
	ProtocolErrorCode,
	ResourceNotFoundError,
} from '@modelcontextprotocol/server'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import {
	buildPackageSkillsIndex,
	bytesToBase64,
	collectPackageSkills,
	digestSnapshotContent,
	skillResourceIsBinary,
	type PackageSkillIndexEntry,
	type PackageSkillResourceIndexEntry,
	type PackageSkillsIndex,
} from '#worker/package-registry/package-skills.ts'
import { listSavedPackagesWithCommunityProvenanceByUserId } from '#worker/package-registry/repo.ts'
import {
	readPackageSkillsIndex,
	writePackageSkillsIndex,
} from '#worker/package-registry/skills-index-cache.ts'
import { loadPackageSourceBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'
import { listEntitySourcesByIds } from '#worker/repo/entity-sources.ts'

export const skillsResultTtlMs = 300_000
export const skillsResultCacheScope = 'private' as const

/** One visible package's skills index plus what is needed to read its files. */
export type CallerSkillsCatalogPackage = {
	ownerUserId: OwnerId
	sourceId: string
	packageId: string
	index: PackageSkillsIndex
}

export type CallerSkillsCatalog = ReadonlyArray<CallerSkillsCatalogPackage>

export type CatalogSkill = {
	package: CallerSkillsCatalogPackage
	skill: PackageSkillIndexEntry
}

export type CatalogSkillResource = {
	package: CallerSkillsCatalogPackage
	skill: PackageSkillIndexEntry
	resource: PackageSkillResourceIndexEntry
}

export type WireSkill = {
	uri: string
	frontmatter: PackageSkillIndexEntry['frontmatter']
	resources: Array<{ uri: string; digest: string; size: number }>
}

function skillsInternalError(message: string, cause?: unknown) {
	const detail =
		cause === undefined
			? ''
			: `: ${cause instanceof Error ? cause.message : String(cause)}`
	return new ProtocolError(
		ProtocolErrorCode.InternalError,
		`${message}${detail}`,
	)
}

const listVisibleSkillPackageRecords = Effect.fn(
	'skills-catalog.listVisibleSkillPackageRecords',
)(function* (input: { env: Env; callerContext: McpCallerContext }) {
	const userId = input.callerContext.user?.userId
	const { request } = input.callerContext
	if (!userId || !request) return [] as Array<SavedPackageRecord>
	const access = yield* legacy('authorize.computeEffectivePermissions', () =>
		computeEffectivePermissions({ env: input.env, request }),
	)
	// Skills are source-like content: require package `read`, not mere
	// visibility (execute-only profiles must not pull SKILL.md / assets).
	const records = yield* legacy(
		'package-registry.listSavedPackagesWithCommunityProvenanceByUserId',
		() =>
			listSavedPackagesWithCommunityProvenanceByUserId(input.env.APP_DB, {
				userId: request.org.id,
			}),
	)
	return records.filter(
		(record) =>
			!record.hidden &&
			record.hasSkills &&
			checkPermission(access, 'package:read', packageResource(record)).allowed,
	)
})

const rebuildPackageSkillsIndex = Effect.fn(
	'skills-catalog.rebuildPackageSkillsIndex',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	record: SavedPackageRecord
	publishedCommit: string
}) {
	const { record } = input
	return yield* Effect.gen(function* () {
		const loaded = yield* legacy(
			'package-registry.loadPackageSourceBySourceId',
			() =>
				loadPackageSourceBySourceId({
					env: input.env,
					baseUrl: input.callerContext.baseUrl,
					userId: record.userId,
					sourceId: record.sourceId,
				}),
		)
		const skills = yield* legacy('package-registry.collectPackageSkills', () =>
			collectPackageSkills({
				files: loaded.files,
				// Scoped package.json name (`@owner/slug`), not the leaf kody.id.
				kodyId: loaded.manifest.name,
			}),
		)
		const index = buildPackageSkillsIndex({
			packageId: record.id,
			kodyId: record.name,
			publishedCommit: input.publishedCommit,
			skills,
		})
		yield* legacy('package-registry.writePackageSkillsIndex', () =>
			writePackageSkillsIndex({
				env: input.env,
				userId: record.userId,
				index,
			}),
		)
		return index
	}).pipe(
		Effect.mapError((error) =>
			skillsInternalError(
				`Failed to rebuild the skills index for package "${record.kodyId}"`,
				error,
			),
		),
	)
})

/**
 * Every package-shipped skill the caller can see, read from the per-version
 * skills index in KV. Packages that report `hasSkills` but have no index yet
 * (published before the extension shipped) are rebuilt from the published
 * snapshot. A failed rebuild for one package is logged and skipped so one
 * miss cannot blank the caller's catalog.
 */
export const loadCallerSkillsCatalog = Effect.fn(
	'skills-catalog.loadCallerSkillsCatalog',
)(function* (input: {
	/** Human-facing inventories must not silently omit broken packages. */
	failOnError?: boolean
	env: Env
	callerContext: McpCallerContext
}) {
	const records = yield* listVisibleSkillPackageRecords(input)
	if (records.length === 0) return [] as CallerSkillsCatalog
	const sources = yield* legacy('entity-sources.listEntitySourcesByIds', () =>
		listEntitySourcesByIds(
			input.env.APP_DB,
			records.map((record) => record.sourceId),
		),
	)
	const publishedCommitBySourceId = new Map(
		sources.map((source) => [source.id, source.published_commit]),
	)
	const packages = yield* Effect.forEach(
		records,
		(record) => {
			const publishedCommit = publishedCommitBySourceId.get(record.sourceId)
			if (!publishedCommit) return Effect.succeed(null)
			return Effect.gen(function* () {
				const existing = yield* legacy(
					'package-registry.readPackageSkillsIndex',
					() =>
						readPackageSkillsIndex({
							env: input.env,
							userId: record.userId,
							packageId: record.id,
							publishedCommit,
						}),
				)
				const index =
					existing ??
					(yield* rebuildPackageSkillsIndex({
						env: input.env,
						callerContext: input.callerContext,
						record,
						publishedCommit,
					}))
				return {
					ownerUserId: record.userId,
					sourceId: record.sourceId,
					packageId: record.id,
					index,
				} satisfies CallerSkillsCatalogPackage
			}).pipe(
				Effect.catch((error) => {
					if (input.failOnError) return Effect.fail(error)
					// One package with a missing snapshot or bad skill must not
					// blank the caller's entire skills surface.
					return Effect.sync(() => {
						console.error(
							'package-skills-catalog-load-failed',
							record.id,
							error instanceof Error ? error.message : String(error),
						)
						return null
					})
				}),
			)
		},
		{ concurrency: 'unbounded' },
	)
	return packages.filter(
		(entry): entry is CallerSkillsCatalogPackage => entry !== null,
	) as CallerSkillsCatalog
})

export function listCatalogSkills(catalog: CallerSkillsCatalog) {
	const seen = new Set<string>()
	const skills: Array<CatalogSkill> = []
	for (const pkg of catalog) {
		for (const skill of pkg.index.skills) {
			if (seen.has(skill.uri)) continue
			seen.add(skill.uri)
			skills.push({ package: pkg, skill })
		}
	}
	return skills
}

export function toWireSkill(skill: PackageSkillIndexEntry): WireSkill {
	return {
		uri: skill.uri,
		frontmatter: skill.frontmatter,
		resources: skill.resources.map((resource) => ({
			uri: resource.uri,
			digest: resource.digest,
			size: resource.size,
		})),
	}
}

export function listCatalogSkillResources(catalog: CallerSkillsCatalog) {
	const seen = new Set<string>()
	const resources: Array<CatalogSkillResource> = []
	for (const { package: pkg, skill } of listCatalogSkills(catalog)) {
		for (const resource of skill.resources) {
			if (seen.has(resource.uri)) continue
			seen.add(resource.uri)
			resources.push({ package: pkg, skill, resource })
		}
	}
	return resources
}

export function buildSkillsListResult(catalog: CallerSkillsCatalog) {
	return {
		resultType: 'complete' as const,
		skills: listCatalogSkills(catalog).map(({ skill }) => toWireSkill(skill)),
		ttlMs: skillsResultTtlMs,
		cacheScope: skillsResultCacheScope,
	}
}

/** Exact-match lookup on the skill's `SKILL.md` URI; unknown URIs are -32602. */
export function buildSkillsGetResult(
	catalog: CallerSkillsCatalog,
	uri: string,
) {
	const match = listCatalogSkills(catalog).find(
		({ skill }) => skill.uri === uri,
	)
	if (!match) {
		throw new ProtocolError(
			ProtocolErrorCode.InvalidParams,
			`Unknown skill URI: ${uri}`,
			{ uri },
		)
	}
	return {
		resultType: 'complete' as const,
		skill: toWireSkill(match.skill),
		ttlMs: skillsResultTtlMs,
		cacheScope: skillsResultCacheScope,
	}
}

export function buildSkillResourcesListResult(catalog: CallerSkillsCatalog) {
	return {
		resources: listCatalogSkillResources(catalog).map(({ skill, resource }) => {
			const isManifest = resource.relativePath === 'SKILL.md'
			return {
				uri: resource.uri,
				name: isManifest
					? skill.name
					: `${skill.name}/${resource.relativePath}`,
				mimeType: resource.mimeType,
				size: resource.size,
				...(isManifest ? { description: skill.frontmatter.description } : {}),
			}
		}),
	}
}

/**
 * Reads one skill file from the published snapshot and verifies it against the
 * digest and size recorded at publish time, so a snapshot that moved after the
 * index was written is reported instead of served.
 */
export const readCatalogSkillResource = Effect.fn(
	'skills-catalog.readCatalogSkillResource',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	catalog: CallerSkillsCatalog
	uri: string
}) {
	const match = listCatalogSkillResources(input.catalog).find(
		({ resource }) => resource.uri === input.uri,
	)
	if (!match) return yield* Effect.fail(new ResourceNotFoundError(input.uri))
	const { resource } = match
	const content = yield* legacy(
		'package-registry.loadPackageSourceBySourceId',
		() =>
			loadPackageSourceBySourceId({
				env: input.env,
				baseUrl: input.callerContext.baseUrl,
				userId: match.package.ownerUserId,
				sourceId: match.package.sourceId,
			}),
	).pipe(
		Effect.map((loaded) => loaded.files[resource.packagePath]),
		Effect.mapError((error) =>
			skillsInternalError(
				`Failed to load skill resource "${input.uri}"`,
				error,
			),
		),
	)
	if (content === undefined) {
		return yield* Effect.fail(
			skillsInternalError(
				`Skill resource "${input.uri}" is missing from the published snapshot`,
			),
		)
	}
	const { digest, size, bytes } = yield* legacy(
		'package-registry.digestSnapshotContent',
		() => digestSnapshotContent(content, resource.packagePath),
	)
	if (digest !== resource.digest || size !== resource.size) {
		return yield* Effect.fail(
			skillsInternalError(
				`Skill resource "${input.uri}" does not match its published digest`,
			),
		)
	}
	const binary = skillResourceIsBinary(resource.packagePath, content)
	return {
		contents: [
			binary
				? {
						uri: resource.uri,
						mimeType: resource.mimeType,
						blob: bytesToBase64(bytes),
					}
				: {
						uri: resource.uri,
						mimeType: resource.mimeType,
						text: content,
					},
		],
	}
})
