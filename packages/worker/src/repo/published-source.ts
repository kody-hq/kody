import { memoizeReadPerRequest } from '#worker/request-context.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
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
import {
	ArtifactTreeRepoNotFoundError,
	readArtifactTreeAtCommit,
} from './artifact-file.ts'
import { classifyArtifactsGitExhaustedFailure } from './artifacts-git-retry.ts'
import { readArtifactSourceSnapshot } from './artifact-source-snapshot.ts'
import { getEntitySourceById } from './entity-sources.ts'

export type PublishedEntitySource = {
	source: Awaited<ReturnType<typeof getEntitySourceById>>
	files: Record<string, string>
	/** KV snapshot `createdAt` when finalize wrote this commit; null on artifact backfill. */
	snapshotCreatedAt: string | null
	invalidateArtifactsBefore?: string
}

export type PublishedEntityManifest = {
	source: Awaited<ReturnType<typeof getEntitySourceById>>
	manifest: AuthoredPackageJson
	content: string
	recoveredFiles?: Record<string, string>
}

export class PublishedSourceUnavailableError extends McpCallerError {}

function freezeFiles(files: Record<string, string>) {
	return Object.freeze({ ...files }) as Record<string, string>
}

function assertPublishedCommit(
	source: NonNullable<PublishedEntitySource['source']>,
) {
	if (!source.published_commit) {
		throw new PackageSourceNotPublishedError(source.id)
	}
	return source.published_commit
}

async function describeMissingPublishedSnapshot(input: {
	env: Env
	source: NonNullable<PublishedEntitySource['source']>
	publishedCommit: string
	cause?: unknown
}) {
	let packageLabel = `source "${input.source.id}"`
	if (input.source.entity_kind === 'package') {
		const saved = await getSavedPackageById(input.env.APP_DB, {
			userId: input.source.user_id,
			packageId: input.source.entity_id,
		}).catch((error: unknown) => {
			reportHandledError('describe-missing-published-snapshot-package', error)
			return null
		})
		packageLabel = saved
			? `package "${saved.name}" (${saved.id})`
			: `package "${input.source.entity_id}"`
	}
	// Keep Artifacts remotes/hosts out of the caller-facing message; attach
	// the recovery cause for logs/Sentry without leaking it into Open API.
	const gitFailure = classifyArtifactsGitExhaustedFailure(input.cause)
	const ErrorClass =
		input.cause === undefined ||
		input.cause instanceof ArtifactTreeRepoNotFoundError ||
		(gitFailure.statusClass === 'missing_object' &&
			gitFailure.httpStatus === null)
			? PublishedSourceUnavailableError
			: McpCallerError
	return new ErrorClass(
		`Published snapshot for ${packageLabel} at commit "${input.publishedCommit}" is missing and could not be recovered from the artifact repo. Republish the package to restore it.`,
		input.cause !== undefined ? { cause: input.cause } : undefined,
	)
}

/**
 * Load the published file tree when the KV snapshot is missing. Production
 * never enables the mock artifact-API stand-in, so we rebuild from the
 * Artifacts git tip at `published_commit` and let the caller persist KV.
 */
async function loadSourceSnapshotFromArtifacts(input: {
	env: Env
	source: NonNullable<PublishedEntitySource['source']>
}) {
	const publishedCommit = assertPublishedCommit(input.source)
	try {
		const mockSnapshot = await readArtifactSourceSnapshot({
			env: input.env,
			repoId: input.source.repo_id,
			commit: publishedCommit,
		})
		if (mockSnapshot?.files) {
			return mockSnapshot.files
		}
	} catch (error) {
		// Local mock API is optional; fall through to Artifacts git.
		reportHandledError('load-source-snapshot-from-artifacts-mock', error)
	}
	try {
		const files = await readArtifactTreeAtCommit({
			env: input.env,
			repoId: input.source.repo_id,
			publishSourceRoot: input.source.source_root,
			commit: publishedCommit,
		})
		if (files && Object.keys(files).length > 0) {
			return files
		}
	} catch (error) {
		throw await describeMissingPublishedSnapshot({
			env: input.env,
			source: input.source,
			publishedCommit,
			cause: error,
		})
	}
	throw await describeMissingPublishedSnapshot({
		env: input.env,
		source: input.source,
		publishedCommit,
	})
}

function parsePublishedManifest(input: {
	source: NonNullable<PublishedEntitySource['source']>
	content: string
}) {
	return parseAuthoredPackageJson({
		content: input.content,
		manifestPath: input.source.manifest_path,
		mode: 'published',
	})
}

async function loadManifestSnapshotFromArtifacts(input: {
	env: Env
	source: NonNullable<PublishedEntitySource['source']>
}) {
	const files = await loadSourceSnapshotFromArtifacts(input)
	const content = files[input.source.manifest_path]
	if (!content) {
		throw new PublishedSourceUnavailableError(
			`Published manifest for source "${input.source.id}" at path "${input.source.manifest_path}" was not found. Republish the package to restore it.`,
		)
	}
	return { content, files }
}

export async function loadPublishedEntitySource(input: {
	env: Env
	userId: string
	sourceId: string
	source?: NonNullable<PublishedEntitySource['source']>
	readOnly?: boolean
}): Promise<PublishedEntitySource> {
	const source =
		input.source ??
		(await getEntitySourceById(input.env.APP_DB, input.sourceId))
	if (!source || source.user_id !== input.userId) {
		throw new McpCallerError(
			`Published source "${input.sourceId}" was not found.`,
		)
	}
	if (input.source && input.source.id !== input.sourceId) {
		throw new McpCallerError(
			`Published source "${input.sourceId}" was not found.`,
		)
	}
	assertPublishedCommit(source)
	const storedSnapshot = await loadPublishedSourceSnapshot({
		env: input.env,
		userId: input.userId,
		source,
	})
	const files =
		storedSnapshot?.files ??
		(await loadSourceSnapshotFromArtifacts({
			env: input.env,
			source,
		}))
	if (!storedSnapshot && !input.readOnly) {
		await persistPublishedSourceSnapshot({
			env: input.env,
			userId: input.userId,
			source,
			snapshot: {
				files,
			},
			recoveredFromArtifacts: true,
		}).catch((error: unknown) =>
			// Two loads can heal the same key at once, and KV may refuse one write.
			reportHandledError('recover-published-source-snapshot-write', error),
		)
	}
	return {
		source,
		files: freezeFiles(files),
		snapshotCreatedAt: publishedSourceSnapshotCreatedAt(storedSnapshot),
		invalidateArtifactsBefore: storedSnapshot?.invalidateArtifactsBefore,
	}
}

export async function loadPublishedEntityManifest(input: {
	env: Env
	userId: string
	sourceId: string
	source?: NonNullable<PublishedEntityManifest['source']>
	readOnly?: boolean
}): Promise<PublishedEntityManifest> {
	const source =
		input.source ??
		(await getEntitySourceById(input.env.APP_DB, input.sourceId))
	if (!source || source.user_id !== input.userId) {
		throw new McpCallerError(
			`Published source "${input.sourceId}" was not found.`,
		)
	}
	if (input.source && input.source.id !== input.sourceId) {
		throw new McpCallerError(
			`Published source "${input.sourceId}" was not found.`,
		)
	}
	assertPublishedCommit(source)
	const { content, recoveredFiles } = await memoizeReadPerRequest({
		key: `published-entity-manifest:${JSON.stringify([input.userId, source.id, source.published_commit, input.readOnly === true])}`,
		load: () =>
			loadPublishedEntityManifestContent(input.env, source, input.readOnly),
	})
	return {
		source,
		content,
		manifest: parsePublishedManifest({ source, content }),
		...(recoveredFiles ? { recoveredFiles } : {}),
	}
}

async function loadPublishedEntityManifestContent(
	env: Env,
	source: NonNullable<PublishedEntityManifest['source']>,
	readOnly?: boolean,
) {
	const storedManifest = await loadPublishedSourceManifestSnapshot({
		env,
		userId: source.user_id,
		source,
	})
	if (storedManifest) return { content: storedManifest.manifestContent }
	const recovered = await loadManifestSnapshotFromArtifacts({
		env,
		source,
	})
	if (readOnly)
		return { content: recovered.content, recoveredFiles: recovered.files }
	await persistPublishedSourceManifestSnapshot({
		env,
		userId: source.user_id,
		source,
		snapshot: {
			manifestContent: recovered.content,
		},
	})
	// Also persist the full tree when recovering from artifacts so the next
	// source load does not pay another git fetch.
	await persistPublishedSourceSnapshot({
		env,
		userId: source.user_id,
		source,
		snapshot: {
			files: recovered.files,
		},
		recoveredFromArtifacts: true,
	}).catch((error: unknown) =>
		reportHandledError('recover-published-source-snapshot-write', error),
	)
	return { content: recovered.content }
}
