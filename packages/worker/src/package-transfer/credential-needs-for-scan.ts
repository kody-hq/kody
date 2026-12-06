import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { mapWithConcurrency } from '#worker/concurrency.ts'
import {
	computeCredentialNeedsClosure,
	type loadPublishedCredentialNeeds,
	packageSourceFiles,
} from '#worker/credentials/credential-needs-closure.ts'
import {
	implicitWebhookCredentialNeeds,
	readStoredCredentialNeeds,
	savedCredentialNeeds,
} from '#worker/credentials/credential-needs.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	readPublishedCredentialNeeds,
	readPublishedSourceManifestSnapshot,
	readPublishedSourceSnapshot,
} from '#worker/package-runtime/published-runtime-artifacts.ts'
import { getEntitySourceById } from '#worker/repo/entity-sources.ts'

export async function readCredentialNeedsForScan(input: {
	env: Env
	ownerId: string
	sourceId: string
	publishedCommit: string
	requireManifest?: boolean
}) {
	return withDeadline(
		{ label: 'credential_needs.get', timeoutMs: outboundTimeoutMs.kv },
		() => readNeeds(input),
	)
}

async function readNeeds(input: {
	env: Env
	ownerId: string
	sourceId: string
	publishedCommit: string
	requireManifest?: boolean
	visiting?: ReadonlySet<string>
}): Promise<Awaited<ReturnType<typeof loadPublishedCredentialNeeds>> | null> {
	const { env, ownerId, sourceId, publishedCommit } = input
	if (input.visiting?.has(sourceId)) return []
	const artifact = { env, sourceId, publishedCommit }
	const stored = readStoredCredentialNeeds(
		await readPublishedCredentialNeeds(artifact),
		{ supplierSemanticsEnabled: true },
	)
	if (stored) {
		const manifestSnapshot = await readPublishedSourceManifestSnapshot(artifact)
		const manifestContent =
			manifestSnapshot?.manifestContent ??
			getSnapshotFiles(await readPublishedSourceSnapshot(artifact))
				?.manifestContent
		if (manifestContent == null) return input.requireManifest ? null : stored
		const manifest = parseAuthoredPackageJson({
			content: manifestContent,
			mode: 'published',
		})
		const byKey = new Map(stored.map((need) => [need.key, need]))
		for (const need of implicitWebhookCredentialNeeds(manifest)) {
			if (!byKey.has(need.key) || byKey.get(need.key)?.from)
				byKey.set(need.key, need)
		}
		return [...byKey.values()].sort((left, right) =>
			left.key.localeCompare(right.key),
		)
	}

	const snapshot = getSnapshotFiles(await readPublishedSourceSnapshot(artifact))
	if (!snapshot) return null
	const { files, manifestContent } = snapshot
	if (manifestContent === null)
		throw new Error('Published source snapshot has no package manifest.')
	const visiting = new Set([...(input.visiting ?? []), sourceId])
	const { needs } = await computeCredentialNeedsClosure({
		env,
		userId: ownerId,
		manifest: parseAuthoredPackageJson({
			content: manifestContent,
			mode: 'published',
		}),
		files,
		visiting,
		supplierSemanticsEnabled: true,
		async readDependencyNeeds({ env, userId, sourceId, source, visiting }) {
			if (visiting?.has(sourceId)) return []
			if (!source?.published_commit || source.user_id !== userId)
				throw new Error('Published dependency is unavailable.')
			const needs = await readNeeds({
				env,
				ownerId: userId,
				sourceId,
				publishedCommit: source.published_commit,
				requireManifest: input.requireManifest,
				visiting,
			})
			if (!needs)
				throw new Error(
					'Published dependency credential needs are unavailable.',
				)
			return needs
		},
		async readUnresolvedDependencyNeeds(packageName) {
			const { results } = await env.APP_DB.prepare(
				`SELECT DISTINCT dependency.value ->> '$.sourceId' AS source_id,
					dependency.value ->> '$.publishedCommit' AS published_commit
				 FROM published_bundle_artifacts artifact,
					json_each(CASE WHEN json_valid(artifact.dependencies_json)
						THEN artifact.dependencies_json ELSE '[]' END) dependency
				 WHERE artifact.user_id = ?1 AND artifact.source_id = ?2
				   AND artifact.published_commit = ?3 AND dependency.type = 'object'
				   AND json_type(dependency.value, '$.transitive') IS NOT 'true'
				   AND dependency.value ->> '$.packageName' = ?4
				   AND json_type(dependency.value, '$.sourceId') = 'text'
				   AND json_type(dependency.value, '$.publishedCommit') = 'text'
				 LIMIT 2`,
			)
				.bind(ownerId, sourceId, publishedCommit, packageName)
				.all<{ source_id: string; published_commit: string }>()
			const [pin] = results
			if (!pin || results.length !== 1)
				throw new Error('Published dependency could not be resolved.')
			const source = await getEntitySourceById(env.APP_DB, pin.source_id)
			if (source?.user_id !== ownerId)
				throw new Error('Published dependency is unavailable.')
			const needs = await readNeeds({
				...input,
				sourceId: pin.source_id,
				publishedCommit: pin.published_commit,
				visiting,
			})
			if (!needs)
				throw new Error(
					'Published dependency credential needs are unavailable.',
				)
			return needs
		},
	})
	return needs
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
