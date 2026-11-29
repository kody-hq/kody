import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { McpCallerError } from '#mcp/caller-error.ts'
import { PackageSourceNotPublishedError } from '#worker/repo/source-not-published-error.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import type { AuthoredPackageJson } from '#worker/package-registry/types.ts'
import {
	loadPublishedSourceManifestSnapshot,
	loadPublishedSourceSnapshot,
	persistPublishedSourceManifestSnapshot,
	persistPublishedSourceSnapshot,
	publishedSourceSnapshotCreatedAt,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { readArtifactTreeAtCommit } from './artifact-file.ts'
import { readArtifactSourceSnapshot } from './artifact-source-snapshot.ts'
import { getEntitySourceById } from './entity-sources.ts'

export type PublishedEntitySource = {
	source: Awaited<ReturnType<typeof getEntitySourceById>>
	files: Record<string, string>
	/** KV snapshot `createdAt` when finalize wrote this commit; null on artifact backfill. */
	snapshotCreatedAt: string | null
}

export type PublishedEntityManifest = {
	source: Awaited<ReturnType<typeof getEntitySourceById>>
	manifest: AuthoredPackageJson
	content: string
}

function freezeFiles(files: Record<string, string>) {
	return Object.freeze({ ...files }) as Record<string, string>
}

const assertPublishedCommit = (
	source: NonNullable<PublishedEntitySource['source']>,
) =>
	source.published_commit
		? Effect.succeed(source.published_commit)
		: Effect.fail(new PackageSourceNotPublishedError(source.id))

const describeMissingPublishedSnapshot = Effect.fn(
	'published-source.describeMissingPublishedSnapshot',
)(function* (input: {
	env: Env
	source: NonNullable<PublishedEntitySource['source']>
	publishedCommit: string
	cause?: unknown
}) {
	let packageLabel = `source "${input.source.id}"`
	if (input.source.entity_kind === 'package') {
		const saved = yield* legacy('getSavedPackageById', () =>
			getSavedPackageById(input.env.APP_DB, {
				userId: input.source.user_id,
				packageId: input.source.entity_id,
			}),
		).pipe(Effect.orElseSucceed(() => null))
		packageLabel = saved
			? `package "${saved.name}" (${saved.id})`
			: `package "${input.source.entity_id}"`
	}
	// Keep Artifacts remotes/hosts out of the caller-facing message; attach
	// the recovery cause for logs/Sentry without leaking it into Open API.
	return new McpCallerError(
		`Published snapshot for ${packageLabel} at commit "${input.publishedCommit}" is missing and could not be recovered from the artifact repo. Republish the package to restore it.`,
		input.cause !== undefined ? { cause: input.cause } : undefined,
	)
})

/**
 * Load the published file tree when the KV snapshot is missing. Production
 * never enables the mock artifact-API stand-in, so we rebuild from the
 * Artifacts git tip at `published_commit` and let the caller persist KV.
 */
const loadSourceSnapshotFromArtifacts = Effect.fn(
	'published-source.loadSourceSnapshotFromArtifacts',
)(function* (input: {
	env: Env
	source: NonNullable<PublishedEntitySource['source']>
}) {
	const publishedCommit = yield* assertPublishedCommit(input.source)
	// Local mock API is optional; fall through to Artifacts git.
	const mockSnapshot = yield* legacy('readArtifactSourceSnapshot', () =>
		readArtifactSourceSnapshot({
			env: input.env,
			repoId: input.source.repo_id,
			commit: publishedCommit,
		}),
	).pipe(Effect.orElseSucceed(() => null))
	if (mockSnapshot?.files) return mockSnapshot.files
	const tree = yield* legacy('readArtifactTreeAtCommit', () =>
		readArtifactTreeAtCommit({
			env: input.env,
			repoId: input.source.repo_id,
			commit: publishedCommit,
		}),
	).pipe(Effect.result)
	if (
		Result.isSuccess(tree) &&
		tree.success &&
		Object.keys(tree.success).length > 0
	) {
		return tree.success
	}
	return yield* Effect.fail(
		yield* describeMissingPublishedSnapshot({
			env: input.env,
			source: input.source,
			publishedCommit,
			...(Result.isFailure(tree) ? { cause: tree.failure } : {}),
		}),
	)
})

function parsePublishedManifest(input: {
	source: NonNullable<PublishedEntitySource['source']>
	content: string
}) {
	return Effect.try({
		try: () =>
			parseAuthoredPackageJson({
				content: input.content,
				manifestPath: input.source.manifest_path,
				mode: 'published',
			}),
		catch: (error) => error,
	})
}

const loadManifestSnapshotFromArtifacts = Effect.fn(
	'published-source.loadManifestSnapshotFromArtifacts',
)(function* (input: {
	env: Env
	source: NonNullable<PublishedEntitySource['source']>
}) {
	const files = yield* loadSourceSnapshotFromArtifacts(input)
	const content = files[input.source.manifest_path]
	if (!content) {
		return yield* Effect.fail(
			new McpCallerError(
				`Published manifest for source "${input.source.id}" at path "${input.source.manifest_path}" was not found. Republish the package to restore it.`,
			),
		)
	}
	return { content, files }
})

export const loadPublishedEntitySource = Effect.fn(
	'published-source.loadPublishedEntitySource',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	source?: NonNullable<PublishedEntitySource['source']>
}): Effect.fn.Return<PublishedEntitySource, unknown> {
	const source =
		input.source ??
		(yield* legacy('getEntitySourceById', () =>
			getEntitySourceById(input.env.APP_DB, input.sourceId),
		))
	if (!source || source.user_id !== input.userId) {
		return yield* Effect.fail(
			new Error(`Published source "${input.sourceId}" was not found.`),
		)
	}
	if (input.source && input.source.id !== input.sourceId) {
		return yield* Effect.fail(
			new Error(`Published source "${input.sourceId}" was not found.`),
		)
	}
	yield* assertPublishedCommit(source)
	const storedSnapshot = yield* legacy('loadPublishedSourceSnapshot', () =>
		loadPublishedSourceSnapshot({
			env: input.env,
			userId: input.userId,
			source,
		}),
	)
	const files =
		storedSnapshot?.files ??
		(yield* loadSourceSnapshotFromArtifacts({
			env: input.env,
			source,
		}))
	if (!storedSnapshot) {
		yield* legacy('persistPublishedSourceSnapshot', () =>
			persistPublishedSourceSnapshot({
				env: input.env,
				userId: input.userId,
				source,
				snapshot: {
					files,
				},
				recoveredFromArtifacts: true,
			}),
		)
	}
	return {
		source,
		files: freezeFiles(files),
		snapshotCreatedAt: publishedSourceSnapshotCreatedAt(storedSnapshot),
	}
})

export const loadPublishedEntityManifest = Effect.fn(
	'published-source.loadPublishedEntityManifest',
)(function* (input: {
	env: Env
	userId: string
	sourceId: string
	source?: NonNullable<PublishedEntityManifest['source']>
}): Effect.fn.Return<PublishedEntityManifest, unknown> {
	const source =
		input.source ??
		(yield* legacy('getEntitySourceById', () =>
			getEntitySourceById(input.env.APP_DB, input.sourceId),
		))
	if (!source || source.user_id !== input.userId) {
		return yield* Effect.fail(
			new Error(`Published source "${input.sourceId}" was not found.`),
		)
	}
	if (input.source && input.source.id !== input.sourceId) {
		return yield* Effect.fail(
			new Error(`Published source "${input.sourceId}" was not found.`),
		)
	}
	yield* assertPublishedCommit(source)
	const storedManifest = yield* legacy(
		'loadPublishedSourceManifestSnapshot',
		() =>
			loadPublishedSourceManifestSnapshot({
				env: input.env,
				userId: input.userId,
				source,
			}),
	)
	if (storedManifest) {
		return {
			source,
			content: storedManifest.manifestContent,
			manifest: yield* parsePublishedManifest({
				source,
				content: storedManifest.manifestContent,
			}),
		}
	}
	const recovered = yield* loadManifestSnapshotFromArtifacts({
		env: input.env,
		source,
	})
	yield* legacy('persistPublishedSourceManifestSnapshot', () =>
		persistPublishedSourceManifestSnapshot({
			env: input.env,
			userId: input.userId,
			source,
			snapshot: {
				manifestContent: recovered.content,
			},
		}),
	)
	// Also persist the full tree when recovering from artifacts so the next
	// source load does not pay another git fetch.
	yield* legacy('persistPublishedSourceSnapshot', () =>
		persistPublishedSourceSnapshot({
			env: input.env,
			userId: input.userId,
			source,
			snapshot: {
				files: recovered.files,
			},
			recoveredFromArtifacts: true,
		}),
	).pipe(Effect.ignore)
	return {
		source,
		content: recovered.content,
		manifest: yield* parsePublishedManifest({
			source,
			content: recovered.content,
		}),
	}
})
