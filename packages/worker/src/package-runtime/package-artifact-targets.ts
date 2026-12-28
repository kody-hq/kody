import {
	buildPackageMcpAppArtifactName,
	getPackageAppArtifactName,
	getPackageAppClientEntryPath,
	getPackageAppEntryPath,
	listPackageAppManifests,
	listPackageMcpApps,
	listPackageSubscriptions,
	normalizePackageExportKey,
	normalizePackageWorkspacePath,
} from '#worker/package-registry/manifest.ts'
import type {
	AuthoredPackageJson,
	PackageExportTarget,
} from '#worker/package-registry/types.ts'
import type { PublishBuildArtifactTarget } from '@kody-internal/shared/execution-context-protocol/frames.ts'
import { buildPackageSubscriptionArtifactName } from './subscription-artifacts.ts'

export type PublishedPackageArtifactBuildTarget = PublishBuildArtifactTarget

/**
 * Current artifacts loaded at once when checking which targets a commit still
 * needs. Each one holds its whole bundle (megabytes for an app), so a package
 * with many exports loads them in passes instead of all together.
 */
export const publishedArtifactPreloadChunkSize = 16

/**
 * Targets with the same key build the same bundle: an export's `module`
 * target and every job or subscription handler on that file.
 */
export function publishedPackageArtifactBuildKey(
	target: Pick<
		PublishedPackageArtifactBuildTarget,
		'bundleKind' | 'entryPoint'
	>,
) {
	return `${target.bundleKind}\0${target.entryPoint}`
}

function resolvePackageExportRuntimeEntryPoint(target: PackageExportTarget) {
	return typeof target === 'string'
		? target
		: (target.import ?? target.default ?? null)
}

export function collectPublishedPackageArtifactTargets(
	manifest: AuthoredPackageJson,
) {
	const targets: Array<PublishedPackageArtifactBuildTarget> = []
	for (const { manifest: appManifest } of listPackageAppManifests(manifest)) {
		// Null for the primary app, the name every existing artifact uses.
		const artifactName = getPackageAppArtifactName(appManifest)
		const entryPoint = getPackageAppEntryPath(appManifest)
		if (entryPoint) {
			targets.push({
				kind: 'app',
				...(artifactName && { artifactName }),
				entryPoint,
				bundleKind: 'app',
			})
		}
		const clientEntryPoint = getPackageAppClientEntryPath(appManifest)
		if (clientEntryPoint) {
			targets.push({
				kind: 'app-client',
				...(artifactName && { artifactName }),
				entryPoint: clientEntryPoint,
				bundleKind: 'app-client',
			})
		}
	}
	for (const { appId, definition } of listPackageMcpApps(manifest)) {
		targets.push({
			kind: 'app-client',
			artifactName: buildPackageMcpAppArtifactName(appId),
			entryPoint: normalizePackageWorkspacePath(
				typeof definition.client === 'string'
					? definition.client
					: definition.client.entry,
			),
			bundleKind: 'app-client',
		})
	}
	for (const [exportName, exportTarget] of Object.entries(manifest.exports)) {
		const entryPoint = resolvePackageExportRuntimeEntryPoint(exportTarget)
		if (!entryPoint) continue
		const normalizedEntryPoint = normalizePackageWorkspacePath(entryPoint)
		const artifactName = normalizePackageExportKey(exportName)
		targets.push({
			kind: 'module',
			artifactName,
			entryPoint: normalizedEntryPoint,
			bundleKind: 'module',
		})
		targets.push({
			kind: 'importable-module',
			artifactName,
			entryPoint: normalizedEntryPoint,
			bundleKind: 'importable-module',
		})
	}
	for (const subscription of listPackageSubscriptions(manifest)) {
		targets.push({
			kind: 'module',
			artifactName: buildPackageSubscriptionArtifactName(subscription.topic),
			entryPoint: subscription.handler,
			bundleKind: 'module',
		})
	}
	for (const [jobName, jobDefinition] of Object.entries(
		manifest.kody.jobs ?? {},
	)) {
		targets.push({
			kind: 'job',
			artifactName: jobName,
			entryPoint: normalizePackageWorkspacePath(jobDefinition.entry),
			bundleKind: 'module',
		})
	}
	return targets
}
