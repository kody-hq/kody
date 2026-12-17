import {
	buildTargetKey,
	targetManifest,
	type BuildRequestV1,
} from '@kody-internal/shared/build-contract.ts'
import type {
	PublishBuildArtifactTarget,
	PublishBuildPlan,
} from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { sha256Hex } from './module-hashes.ts'

const builders = {
	cloud: { version: 1, generatedAssets: false, delivery: 'internal' },
	context: { version: 1, generatedAssets: true, delivery: 'upload' },
	provider: { version: 1, generatedAssets: true, delivery: 'upload' },
} as const
export type RoutedBuild = BuildRequestV1 & {
	builder: keyof typeof builders
	buildId: string
}

export function requiresUpload(build: RoutedBuild) {
	return builders[build.builder].delivery === 'upload'
}

export function targetDigest(
	targets: ReadonlyArray<PublishBuildArtifactTarget>,
) {
	return sha256Hex(targetManifest(targets))
}

export async function planBuild(
	input: { packageId: string; commit: string },
	plan: PublishBuildPlan,
): Promise<BuildRequestV1> {
	return {
		version: 1,
		packageId: input.packageId,
		commit: input.commit,
		assetDirectory: plan.assetDirectory ?? null,
		targetsSha256: await targetDigest(plan.artifactTargets),
	}
}

export function selectBuilder(
	request: BuildRequestV1,
	route: { kind: 'cloud' } | { kind: 'context' | 'provider'; buildId: string },
): RoutedBuild {
	const builder = builders[route.kind]
	if (request.version !== builder.version)
		throw new McpCallerError(
			'This builder cannot handle the requested build version.',
		)
	if (request.assetDirectory && !builder.generatedAssets)
		throw new McpCallerError(
			'Kody Cloud cannot run kody:build-assets. Select an approved build provider or a Mac execution context.',
		)
	return {
		...request,
		builder: route.kind,
		buildId: route.kind === 'cloud' ? crypto.randomUUID() : route.buildId,
	}
}

// Both delivery methods must cover exactly the targets planned at the pushed commit.
export async function verifyBuildTargets(
	build: RoutedBuild,
	targets: ReadonlyArray<PublishBuildArtifactTarget>,
) {
	if ((await targetDigest(targets)) !== build.targetsSha256)
		throw new McpCallerError(
			'The build targets changed after routing. Publish the current commit again.',
		)
}

export function verifyBatch(
	expected: ReadonlyArray<PublishBuildArtifactTarget>,
	results: ReadonlyArray<{
		target: PublishBuildArtifactTarget
		ok: boolean
		skipped?: boolean
		kvKey?: string | null
	}>,
	build: RoutedBuild,
) {
	const pending = new Set(expected.map(buildTargetKey))
	if (pending.size !== expected.length)
		throw new Error('Duplicate build targets.')
	for (const result of results) {
		if (
			!result.ok ||
			!pending.delete(buildTargetKey(result.target)) ||
			result.skipped ||
			!result.kvKey
		)
			throw new Error(
				'The ' +
					build.builder +
					' builder did not confirm the expected artifacts.',
			)
	}
	if (pending.size)
		throw new Error('The builder did not return every requested artifact.')
}
