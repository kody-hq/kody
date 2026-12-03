import type { BundleArtifactDependency } from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { PackageCapabilityDeclarations } from './compute-package-capability-set.ts'

/**
 * Lockfile-like pin recorded with an internet-visible capability approval.
 * Reuses published bundle dependency fields so serving/retention (PR3) can
 * match without a parallel schema. Regular packages keep floating; only
 * internet-visible approvals persist this snapshot.
 */
export type PackageDependencySnapshot = {
	version: 1
	root: {
		packageId: string
		kodyId: string
		sourceId: string
		publishedCommit: string
	}
	dependencies: Array<BundleArtifactDependency>
	reviewDeclarations?: PackageCapabilityDeclarations
}

export function emptyDependencySnapshot(root: {
	packageId: string
	kodyId: string
	sourceId: string
	publishedCommit: string
}): PackageDependencySnapshot {
	return {
		version: 1,
		root: {
			packageId: root.packageId,
			kodyId: root.kodyId,
			sourceId: root.sourceId,
			publishedCommit: root.publishedCommit,
		},
		dependencies: [],
	}
}

export function canonicalizeDependencySnapshot(
	snapshot: PackageDependencySnapshot,
): PackageDependencySnapshot {
	const dependencies = snapshot.dependencies
		.map(canonicalizeDependency)
		.filter(
			(dependency): dependency is BundleArtifactDependency =>
				dependency != null,
		)
		.sort(
			(left, right) =>
				left.kodyId.localeCompare(right.kodyId) ||
				left.sourceId.localeCompare(right.sourceId),
		)
	return {
		version: 1,
		root: emptyDependencySnapshot(snapshot.root).root,
		dependencies,
		...(snapshot.reviewDeclarations
			? { reviewDeclarations: snapshot.reviewDeclarations }
			: {}),
	}
}

function canonicalizeDependency(
	entry: unknown,
): BundleArtifactDependency | null {
	if (!entry || typeof entry !== 'object') return null
	const dep = entry as Record<string, unknown>
	const sourceId = String(dep.sourceId ?? '')
	const publishedCommit = String(dep.publishedCommit ?? '')
	const kodyId = String(dep.kodyId ?? '')
	if (!sourceId || !publishedCommit || !kodyId) return null
	const capabilities = Array.isArray(dep.capabilities)
		? dep.capabilities.filter(
				(value): value is string => typeof value === 'string',
			)
		: []
	return {
		sourceId,
		publishedCommit,
		kodyId,
		...(typeof dep.packageName === 'string' && dep.packageName.trim()
			? { packageName: dep.packageName }
			: {}),
		...(typeof dep.packageId === 'string' && dep.packageId.trim()
			? { packageId: dep.packageId }
			: {}),
		...(capabilities.length ? { capabilities } : {}),
		...(dep.transitive === true ? { transitive: true } : {}),
	}
}

export function serializeDependencySnapshot(
	snapshot: PackageDependencySnapshot,
): string {
	return JSON.stringify(canonicalizeDependencySnapshot(snapshot))
}

export function sameDependencySnapshotPin(
	archived: string,
	current: PackageDependencySnapshot,
) {
	const snapshot = parseDependencySnapshotJson(archived)
	return (
		snapshot != null &&
		serializeDependencySnapshot({
			...snapshot,
			reviewDeclarations: undefined,
		}) ===
			serializeDependencySnapshot({ ...current, reviewDeclarations: undefined })
	)
}

export function parseDependencySnapshotJson(
	raw: string | null | undefined,
): PackageDependencySnapshot | null {
	if (!raw || raw.trim() === '' || raw.trim() === '{}') return null
	try {
		const parsed = JSON.parse(raw) as unknown
		if (!parsed || typeof parsed !== 'object') return null
		const record = parsed as Record<string, unknown>
		if (record.version !== 1) return null
		const root = record.root
		if (!root || typeof root !== 'object') return null
		const rootRecord = root as Record<string, unknown>
		const packageId = String(rootRecord.packageId ?? '')
		const kodyId = String(rootRecord.kodyId ?? '')
		const sourceId = String(rootRecord.sourceId ?? '')
		const publishedCommit = String(rootRecord.publishedCommit ?? '')
		if (!packageId || !kodyId || !sourceId || !publishedCommit) return null
		const dependenciesRaw = Array.isArray(record.dependencies)
			? record.dependencies
			: []
		const dependencies = dependenciesRaw
			.map(canonicalizeDependency)
			.filter(
				(dependency): dependency is BundleArtifactDependency =>
					dependency != null,
			)
		const review = record.reviewDeclarations as
			| PackageCapabilityDeclarations
			| undefined
		return canonicalizeDependencySnapshot({
			version: 1,
			root: { packageId, kodyId, sourceId, publishedCommit },
			dependencies,
			...(Array.isArray(review?.unboundNeeds) &&
			Array.isArray(review?.manifestFields)
				? { reviewDeclarations: review }
				: {}),
		})
	} catch {
		return null
	}
}
