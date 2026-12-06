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
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { listPublishedBundleArtifactsBySourceId } from '#worker/repo/published-bundle-artifacts-repo.ts'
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
		() => readNeeds(input),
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
	return withDeadline(
		{ label: 'credential_needs.get', timeoutMs: outboundTimeoutMs.kv },
		async () => {
			const { env } = input
			const visited = new Set<string>()
			const dependencyVersions = new Map<string, PruneDependencyVersion>()
			const needs: Awaited<ReturnType<typeof loadPublishedCredentialNeeds>> = []
			async function readVersion(
				ownerId: string,
				sourceId: string,
				publishedCommit: string,
			): Promise<boolean> {
				const key = JSON.stringify([sourceId, publishedCommit])
				if (visited.has(key)) return true
				visited.add(key)
				const declared = await readNeeds({
					env,
					sourceId,
					publishedCommit,
					authoritativeOnly: true,
				})
				if (!declared) return false
				needs.push(...declared)
				const artifacts = (
					await listPublishedBundleArtifactsBySourceId(
						env.APP_DB,
						ownerId,
						sourceId,
					)
				).filter((row) => row.publishedCommit === publishedCommit)
				if (artifacts.length === 0) return false
				for (const artifact of artifacts) {
					const dependencies = pinnedDependenciesSchema.parse(
						JSON.parse(artifact.dependenciesJson),
					)
					for (const dep of dependencies) {
						const source = await readEntitySourceById(env.APP_DB, dep.sourceId)
						if (!source) return false
						const version: PruneDependencyVersion = [
							source.id,
							source.user_id,
							source.published_commit,
							source.serving_commit ?? null,
							source.held_commit ?? null,
						]
						dependencyVersions.set(JSON.stringify(version), version)
						for (const commit of new Set([
							dep.publishedCommit,
							servingCommitForSource(source),
							source.published_commit,
							source.held_commit,
						])) {
							if (
								commit &&
								!(await readVersion(source.user_id, source.id, commit))
							)
								return false
						}
					}
				}
				return true
			}
			return (await readVersion(
				input.ownerId,
				input.sourceId,
				input.publishedCommit,
			))
				? {
						needs,
						dependencyVersions: [...dependencyVersions.keys()]
							.sort()
							.map((key) => dependencyVersions.get(key)!),
					}
				: null
		},
	)
}

async function readNeeds(input: {
	env: Env
	ownerId?: string
	sourceId: string
	publishedCommit: string
	authoritativeOnly?: boolean
}): Promise<Awaited<ReturnType<typeof loadPublishedCredentialNeeds>> | null> {
	const { env, ownerId, sourceId, publishedCommit } = input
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
		if (manifestContent == null) return input.authoritativeOnly ? null : stored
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

	if (input.authoritativeOnly || ownerId === undefined) return null
	const snapshot = getSnapshotFiles(await readPublishedSourceSnapshot(artifact))
	if (!snapshot) return null
	const { files, manifestContent } = snapshot
	if (manifestContent === null)
		throw new Error('Published source snapshot has no package manifest.')
	const { needs } = await computeCredentialNeedsClosure({
		env,
		userId: ownerId,
		manifest: parseAuthoredPackageJson({
			content: manifestContent,
			mode: 'published',
		}),
		files,
		visiting: new Set([sourceId]),
		supplierSemanticsEnabled: true,
		readOnly: true,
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
