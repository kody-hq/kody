import {
	DeadlineExceededError,
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import {
	packageSourceFiles,
	PublishedCredentialNeedsMissingError,
	readStoredPublishedCredentialNeeds,
} from '#worker/credentials/credential-needs-closure.ts'
import {
	savedCredentialNeeds,
	type CredentialNeed,
} from '#worker/credentials/credential-needs.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { collectPublishedPackageArtifactTargets } from '#worker/package-runtime/package-artifact-targets.ts'
import {
	normalizeArtifactName,
	normalizeEntryPoint,
} from '#worker/package-runtime/published-bundle-artifact-persist.ts'
import { readPublishedPayloadJson } from '#worker/package-runtime/published-payload-kv.ts'
import {
	buildPublishedBundleArtifactKvKey,
	isUsableStoredPublishedBundleArtifact,
	readPublishedSourceManifestSnapshot,
	readPublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { servingCommitForSource } from '#worker/repo/serving-commit.ts'
import { z } from 'zod'

const pinnedDependenciesSchema = z.array(
	z.object({
		sourceId: z.string().min(1),
		publishedCommit: z.string().min(1),
	}),
)

export async function readCredentialNeedsForScan(input: {
	env: Env
	ownerId: string
	sourceId: string
	publishedCommit: string
}) {
	return withDeadline(
		{ label: 'credential_needs.get', timeoutMs: outboundTimeoutMs.kv },
		async () => (await readNeeds(input))?.needs ?? null,
	)
}

export type PruneDependencyVersion = [
	sourceId: string,
	ownerId: string,
	published: string | null,
	serving: string | null,
	held: string | null,
]

export async function readCredentialNeedsForPrune(input: {
	env: Env
	ownerId: string
	sourceId: string
	publishedCommit: string
}) {
	const { env } = input
	const visited = new Map<string, [sourceId: string, commit: string]>()
	const sources = new Map<
		string,
		Awaited<ReturnType<typeof readEntitySourceById>>
	>()
	const dependencyVersions = new Map<string, PruneDependencyVersion>()
	const needs: Array<CredentialNeed> = []
	async function readVersion(
		ownerId: string,
		sourceId: string,
		publishedCommit: string,
		signal: AbortSignal,
	): Promise<string | null> {
		signal.throwIfAborted()
		const key = JSON.stringify([sourceId, publishedCommit])
		if (visited.has(key)) return null
		if (visited.size >= 128)
			return 'Credential dependency scan exceeded the budget of 128 package versions.'
		visited.set(key, [sourceId, publishedCommit])
		const label = `${sourceId}@${publishedCommit}`
		const artifact = { env, sourceId, publishedCommit }
		let declared
		try {
			declared = await withDeadline(
				{
					label: 'credential_needs.prune_version',
					timeoutMs: outboundTimeoutMs.kv,
				},
				() => readNeeds(artifact),
			)
		} catch (error) {
			signal.throwIfAborted()
			reportHandledError('prune-published-credential-mapping-needs', error)
			return `Credential needs or manifest could not be read for ${label}.`
		}
		if (!declared) return `Stored credential needs are missing for ${label}.`
		if (!declared.manifest) return `Published manifest is missing for ${label}.`
		needs.push(...declared.needs)
		const { results: artifacts } = await env.APP_DB.prepare(
			`SELECT artifact_kind, artifact_name, entry_point, dependencies_json
			 FROM published_bundle_artifacts
			 WHERE user_id = ? AND source_id = ? AND published_commit = ?
			 ORDER BY artifact_kind, artifact_name, entry_point`,
		)
			.bind(ownerId, sourceId, publishedCommit)
			.all<{
				artifact_kind: string
				artifact_name: string | null
				entry_point: string
				dependencies_json: string | null
			}>()
		const revision = `${declared.manifest.name} at commit ${publishedCommit} (source ${sourceId})`
		const repair =
			sourceId === input.sourceId
				? 'Republish this package to regenerate its bundle dependency metadata.'
				: 'Republish the package being scanned and any intermediate dependents, starting with the direct dependent, to refresh this pin to a revision with bundle dependency metadata.'
		const pins = new Map<string, Set<string>>()
		function addPins(dependencies: unknown) {
			for (const dep of pinnedDependenciesSchema.parse(dependencies)) {
				const commits = pins.get(dep.sourceId) ?? new Set<string>()
				commits.add(dep.publishedCommit)
				pins.set(dep.sourceId, commits)
			}
		}
		if (artifacts.length > 0 && !sources.has(sourceId)) {
			sources.set(sourceId, await readEntitySourceById(env.APP_DB, sourceId))
		}
		const source = sources.get(sourceId)
		if (
			artifacts.length === 0 ||
			(source && source.published_commit !== publishedCommit)
		) {
			const targets = collectPublishedPackageArtifactTargets(declared.manifest)
			for (const target of targets) {
				const artifactName = normalizeArtifactName(target.artifactName)
				const entryPoint = normalizeEntryPoint(target.entryPoint)
				if (
					artifacts.some(
						(row) =>
							row.artifact_kind === target.kind &&
							row.artifact_name === artifactName &&
							row.entry_point === entryPoint,
					)
				)
					continue
				signal.throwIfAborted()
				const kvKey = buildPublishedBundleArtifactKvKey({
					...artifact,
					kind: target.kind,
					artifactName,
					entryPoint,
				})
				try {
					const retained = await readPublishedPayloadJson<
						Record<string, unknown>
					>(env.BUNDLE_ARTIFACTS_KV, kvKey, 16 * 1024 * 1024)
					if (retained == null)
						return `No published_bundle_artifacts rows with dependencies_json for ${revision}. ${repair}`
					if (
						!isUsableStoredPublishedBundleArtifact(retained) ||
						retained['sourceId'] !== sourceId ||
						retained['publishedCommit'] !== publishedCommit ||
						retained['kind'] !== target.kind ||
						(retained['artifactName'] ?? null) !== artifactName ||
						retained['entryPoint'] !== entryPoint
					)
						return `Retained bundle identity or format is invalid for ${revision}, ${target.kind} entry ${target.entryPoint}. ${repair}`
					addPins(retained['dependencies'])
				} catch (error) {
					signal.throwIfAborted()
					reportHandledError('prune-retained-bundle-dependencies', error)
					return `Retained bundle dependencies could not be read for ${revision}, ${target.kind} entry ${target.entryPoint}. ${repair}`
				}
			}
		}
		for (const artifact of artifacts) {
			try {
				addPins(
					artifact.dependencies_json == null
						? null
						: JSON.parse(artifact.dependencies_json),
				)
			} catch {
				return `Invalid published_bundle_artifacts.dependencies_json for ${revision}, ${artifact.artifact_kind} entry ${artifact.entry_point}. ${repair}`
			}
		}
		for (const id of [...pins.keys()].sort()) {
			signal.throwIfAborted()
			if (!sources.has(id))
				sources.set(id, await readEntitySourceById(env.APP_DB, id))
			const source = sources.get(id)
			if (!source) return `Dependency ${id} of ${label} is missing.`
			dependencyVersions.set(id, [
				source.id,
				source.user_id,
				source.published_commit,
				source.serving_commit ?? null,
				source.held_commit ?? null,
			])
			const commits = pins.get(id)!
			for (const commit of [
				servingCommitForSource(source),
				source.published_commit,
				source.held_commit,
			]) {
				if (commit) commits.add(commit)
			}
			for (const commit of [...commits].sort()) {
				const reason = await readVersion(
					source.user_id,
					source.id,
					commit,
					signal,
				)
				if (reason) return reason
			}
		}
		return null
	}
	let unreadableReason
	try {
		unreadableReason = await withDeadline(
			{
				label: 'credential_needs.prune_closure',
				timeoutMs: outboundTimeoutMs.d1,
			},
			(signal) =>
				readVersion(
					input.ownerId,
					input.sourceId,
					input.publishedCommit,
					signal,
				),
		)
	} catch (error) {
		if (!(error instanceof DeadlineExceededError)) throw error
		reportHandledError('prune-published-credential-mapping-closure', error)
		return {
			unreadableReason: `Credential dependency scan did not complete for ${input.sourceId}@${input.publishedCommit}.`,
		}
	}
	return unreadableReason
		? { unreadableReason }
		: {
				needs,
				dependencyVersions: [...dependencyVersions.keys()]
					.sort()
					.map((key) => dependencyVersions.get(key)!),
				checkedVersions: [...visited.keys()]
					.sort()
					.map((key) => visited.get(key)!),
			}
}

async function readNeeds(input: {
	env: Env
	sourceId: string
	publishedCommit: string
}) {
	const { env, sourceId, publishedCommit } = input
	const artifact = { env, sourceId, publishedCommit }
	const loadManifest = async () => {
		const manifestSnapshot = await readPublishedSourceManifestSnapshot(artifact)
		const manifestContent =
			manifestSnapshot?.manifestContent ??
			getSnapshotFiles(await readPublishedSourceSnapshot(artifact))
				?.manifestContent
		return manifestContent == null
			? null
			: parseAuthoredPackageJson({
					content: manifestContent,
					mode: 'published',
				})
	}
	let manifest: ReturnType<typeof loadManifest> | undefined
	try {
		const result = await readStoredPublishedCredentialNeeds({
			...artifact,
			supplierSemanticsEnabled: true,
			loadManifest: () => (manifest ??= loadManifest()),
		})
		return { ...result, manifest: (await manifest) ?? null }
	} catch (error) {
		if (error instanceof PublishedCredentialNeedsMissingError) return null
		throw error
	}
}

function getSnapshotFiles(
	snapshot: Awaited<ReturnType<typeof readPublishedSourceSnapshot>>,
) {
	if (!snapshot) return null
	return packageSourceFiles({
		source: {
			manifest_path: snapshot.manifestPath,
			source_root: snapshot.sourceRoot,
		},
		files: snapshot.files,
	})
}

export type ScanMappingRow = {
	package_id: string
	need_key: string
	source_id: string | null
	needs_commit: string | null
}

export async function filterTransferMappings<
	Row extends ScanMappingRow,
>(input: {
	env: Env
	ownerId: string
	mappings: Array<Row>
}): Promise<Array<Row>> {
	const packages = new Map(input.mappings.map((row) => [row.package_id, row]))
	const needsByPackage = new Map(
		await mapWithConcurrency([...packages.values()], 8, async (row) => {
			if (!row.source_id || !row.needs_commit)
				return [row.package_id, null] as const
			try {
				const needs = await readCredentialNeedsForScan({
					env: input.env,
					ownerId: input.ownerId,
					sourceId: row.source_id,
					publishedCommit: row.needs_commit,
				})
				return [
					row.package_id,
					needs && new Set(savedCredentialNeeds(needs).map((need) => need.key)),
				] as const
			} catch (error) {
				reportHandledError('package-transfer-credential-use-needs', error)
				return [row.package_id, null] as const
			}
		}),
	)
	return input.mappings.filter(
		(row) => needsByPackage.get(row.package_id)?.has(row.need_key) ?? true,
	)
}
