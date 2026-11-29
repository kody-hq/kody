import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { toServingSourceView } from '#worker/repo/serving-commit.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'
import {
	normalizePackageWorkspacePath,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import {
	loadPublishedEntitySource,
	type PublishedEntitySource,
} from '#worker/repo/published-source.ts'
import { formatJobError } from './schedule.ts'
import type { JobRecord, JobSourceInspection, JobView } from './types.ts'

export type PublishedJobSourceResolution = {
	source: NonNullable<PublishedEntitySource['source']>
	files: Record<string, string>
	snapshotCreatedAt: PublishedEntitySource['snapshotCreatedAt']
	artifactName: string
	entryPoint: string
	emittedEventTopics: Array<string>
	packageContext: {
		packageId: string
		kodyId: string
		sourceId: string
	}
}

export const resolvePublishedJobSource = Effect.fn(
	'inspect-published-source.resolvePublishedJobSource',
)(function* (input: {
	env: Env
	userId: string
	job: Pick<JobRecord, 'id' | 'name' | 'sourceId'>
}): Effect.fn.Return<PublishedJobSourceResolution, unknown> {
	if (!input.job.sourceId) {
		return yield* Effect.fail(new Error('Repo-backed job source is missing.'))
	}
	const row = yield* legacy(
		'inspect-published-source.resolvePublishedJobSource.getEntitySourceById',
		() => getEntitySourceById(input.env.APP_DB, input.job.sourceId),
	)
	const published = yield* legacy(
		'inspect-published-source.resolvePublishedJobSource.loadPublishedEntitySource',
		() =>
			loadPublishedEntitySource({
				env: input.env,
				userId: input.userId,
				sourceId: input.job.sourceId,
				...(row ? { source: toServingSourceView(row) } : {}),
			}),
	)
	const publishedSource = published.source
	if (!publishedSource) {
		return yield* Effect.fail(
			new Error(`Published source "${input.job.sourceId}" was not found.`),
		)
	}
	if (publishedSource.entity_kind !== 'package') {
		return yield* Effect.fail(
			new Error(
				`Job "${input.job.id}" source "${input.job.sourceId}" is not a package source (ADR 0032).`,
			),
		)
	}
	const manifestPath = publishedSource.manifest_path.replace(/^\/+/, '')
	const manifestContent = published.files[manifestPath]
	if (!manifestContent) {
		return yield* Effect.fail(
			new Error(`Job manifest "${manifestPath}" was not found.`),
		)
	}

	const manifest = parseAuthoredPackageJson({
		content: manifestContent,
		manifestPath,
		mode: 'published',
	})
	const jobDefinition = manifest.kody.jobs?.[input.job.name]
	if (!jobDefinition) {
		return yield* Effect.fail(
			new Error(
				`Package "${manifest.kody.id}" does not define job "${input.job.name}".`,
			),
		)
	}
	return {
		source: publishedSource,
		files: published.files,
		snapshotCreatedAt: published.snapshotCreatedAt,
		artifactName: input.job.name,
		entryPoint: normalizePackageWorkspacePath(jobDefinition.entry),
		emittedEventTopics: Object.keys(manifest.kody.emits ?? {}),
		packageContext: {
			packageId: publishedSource.entity_id,
			kodyId: manifest.kody.id,
			sourceId: input.job.sourceId,
		},
	}
})

function buildJobSourceInspectionError(error: unknown): JobSourceInspection {
	return {
		entrypoint: null,
		code: null,
		error: formatJobError(error),
	}
}

export const inspectPublishedJobSource = Effect.fn(
	'inspect-published-source.inspectPublishedJobSource',
)(function* (input: {
	env: Env
	userId: string
	job: JobView
}): Effect.fn.Return<JobSourceInspection, unknown> {
	{
		const attempt1 = yield* Effect.exit(
			Effect.gen(function* () {
				const resolved = yield* resolvePublishedJobSource({
					env: input.env,
					userId: input.userId,
					job: input.job,
				})
				const code = resolved.files[resolved.entryPoint]
				if (typeof code !== 'string') {
					return {
						entrypoint: resolved.entryPoint,
						code: null,
						error: `Job entrypoint "${resolved.entryPoint}" was not found.`,
					}
				}
				return {
					entrypoint: resolved.entryPoint,
					code,
					error: null,
				}
			}),
		)
		if (Exit.isFailure(attempt1)) {
			const error = Cause.squash(attempt1.cause)

			return buildJobSourceInspectionError(error)
		}
		return attempt1.value
	}
})
