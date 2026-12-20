import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { getCommunityListingByOwnerAndPackage } from '#worker/community/repo.ts'
import { scanPackageCredentials } from '#worker/credentials/credential-inventory-scan.ts'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import {
	findPlaceholderMatches,
	scannableModuleFilePattern,
} from '#worker/credentials/module-placeholder-scan.ts'
import { getServedPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import { listSavedPackagesPage } from '#worker/package-registry/repo.ts'
import { loadPackageSourceRowForUser } from '#worker/package-registry/source.ts'
import { collectPublishedPackageArtifactTargets } from '#worker/package-runtime/package-artifact-targets.ts'
import { loadPublishedBundleArtifactByIdentity } from '#worker/package-runtime/published-bundle-artifacts.ts'
import { loadPublishedSourceSnapshot } from '#worker/package-runtime/published-runtime-artifacts.ts'
import { toPinnedSourceView } from '#worker/repo/serving-commit.ts'
import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const countsSchema = z.object({
	executable: z.int().nonnegative(),
	inert: z.int().nonnegative(),
	unparsedModules: z.int().nonnegative(),
	unscannedArtifacts: z.int().nonnegative(),
})

const revisionSchema = z.object({
	commitSha: z.string().nullable(),
	source: countsSchema,
	artifacts: countsSchema,
})

function emptyCounts(): z.infer<typeof countsSchema> {
	return { executable: 0, inert: 0, unparsedModules: 0, unscannedArtifacts: 0 }
}

async function readForAudit<T>(read: () => Promise<T>) {
	try {
		return { ok: true as const, value: await read() }
	} catch {
		return { ok: false as const }
	}
}

async function scanFiles(files: Record<string, string>) {
	const scan = await scanPackageCredentials({
		files,
		slots: undefined,
		classifyPlaceholderUse: true,
	})
	return {
		...emptyCounts(),
		...scan.placeholderUse,
		unparsedModules: scan.unparsedModules,
	}
}

async function scanArtifact(modules: WorkerLoaderModules) {
	const files: Record<string, string> = Object.create(null)
	const dataCounts = emptyCounts()
	let unscanned = false
	for (const [name, module] of Object.entries(modules)) {
		const path = name.replace(/^\.\//, '')
		if (
			typeof module === 'string' ||
			module.js !== undefined ||
			module.cjs !== undefined
		) {
			if (
				scannableModuleFilePattern.test(path) &&
				!Object.hasOwn(files, path)
			) {
				files[path] =
					typeof module === 'string' ? module : (module.js ?? module.cjs!)
			} else {
				unscanned = true
			}
		} else if (module.text !== undefined || module.json !== undefined) {
			const text = module.text ?? JSON.stringify(module.json)
			const executable = findPlaceholderMatches(text).length
			dataCounts.executable += executable
			dataCounts.inert += findPlaceholderMatches(text, true).length - executable
		} else {
			unscanned = true
		}
	}
	// In a published bundle, even test-named modules are runtime modules.
	files['package.json'] = JSON.stringify({
		exports: Object.fromEntries(
			Object.keys(files).map((path, index) => [
				`./module-${index}`,
				`./${path}`,
			]),
		),
	})
	const counts = await scanFiles(files)
	mergeCounts(counts, dataCounts)
	counts.unscannedArtifacts = unscanned || !Object.keys(modules).length ? 1 : 0
	return counts
}

function mergeCounts(
	into: z.infer<typeof countsSchema>,
	from: z.infer<typeof countsSchema>,
) {
	into.executable += from.executable
	into.inert += from.inert
	into.unparsedModules += from.unparsedModules
	into.unscannedArtifacts += from.unscannedArtifacts
}

async function auditPackage(
	env: Env,
	pkg: Awaited<ReturnType<typeof listSavedPackagesPage>>[number],
) {
	const revisions: Array<z.infer<typeof revisionSchema>> = []
	const source = await readForAudit(async () => {
		const row = await loadPackageSourceRowForUser({
			env,
			userId: pkg.userId,
			sourceId: pkg.sourceId,
		})
		const [listing, approval] = await Promise.all([
			getCommunityListingByOwnerAndPackage(env.APP_DB, {
				ownerUserId: pkg.userId,
				packageId: pkg.id,
			}),
			pkg.hasApp && pkg.isInternetVisible
				? getServedPackageCapabilityApproval(env.APP_DB, {
						ownerUserId: pkg.userId,
						packageId: pkg.id,
						sourceId: row.id,
					})
				: null,
		])
		return {
			row,
			pins: [
				listing?.status === 'active' ? listing.pinnedCommit : null,
				approval?.publishedCommit,
			],
		}
	})
	if (!source.ok) {
		revisions.push({
			commitSha: null,
			source: { ...emptyCounts(), unscannedArtifacts: 1 },
			artifacts: emptyCounts(),
		})
		return revisions
	}
	const { row, pins } = source.value
	for (const commitSha of new Set([
		row.serving_commit,
		row.published_commit,
		...pins,
	])) {
		if (!commitSha) continue
		const revision = {
			commitSha,
			source: emptyCounts(),
			artifacts: emptyCounts(),
		}
		revisions.push(revision)
		const scan = await readForAudit(async () => {
			const pinned = toPinnedSourceView(row, commitSha)
			const snapshot = await loadPublishedSourceSnapshot({
				env,
				userId: pkg.userId,
				source: pinned,
			})
			if (!snapshot || snapshot.recoveredFromArtifacts) return null
			const { files, manifestContent } = packageSourceFiles({
				source: pinned,
				files: snapshot.files,
			})
			if (manifestContent === null)
				throw new Error('Missing published manifest')
			const targets = collectPublishedPackageArtifactTargets(
				parseAuthoredPackageJson({
					content: manifestContent,
					mode: 'published',
				}),
			)
			revision.source = await scanFiles(files)
			return targets
		})
		if (!scan.ok || !scan.value) {
			revision.source.unscannedArtifacts += 1
			revision.artifacts.unscannedArtifacts += 1
			continue
		}
		for (const target of scan.value) {
			const result = await readForAudit(async () => {
				const loaded = await loadPublishedBundleArtifactByIdentity({
					env,
					userId: pkg.userId,
					sourceId: row.id,
					kind: target.kind,
					artifactName: target.artifactName,
					entryPoint: target.entryPoint,
					commit: commitSha,
				})
				return loaded?.artifact
					? await scanArtifact(loaded.artifact.modules)
					: null
			})
			if (result.ok && result.value)
				mergeCounts(revision.artifacts, result.value)
			else revision.artifacts.unscannedArtifacts += 1
		}
	}
	return revisions
}

export const adminLegacyPlaceholderFleetAuditCapability =
	defineDomainCapability(capabilityDomainNames.admin, {
		...adminCapabilityAccess,
		name: 'adminLegacyPlaceholderFleetAudit',
		contextRuns: 'deny',
		description:
			'Scan a page of live saved packages at their serving and published revisions, including expected runtime bundles. Counts executable uses, inert text and coverage gaps. A page is not clean if any scan fails.',
		keywords: ['admin', 'credentials', 'legacy', 'fleet', 'audit'],
		inputSchema: z.object({
			cursor: z.string().min(1).optional(),
			limit: z.int().min(1).max(10).default(1),
		}),
		outputSchema: z.object({
			packages: z.array(
				z.object({
					packageId: z.string(),
					revisions: z.array(revisionSchema),
				}),
			),
			nextCursor: z.string().nullable(),
			complete: z.boolean(),
			clean: z.boolean(),
		}),
		async handler(args, ctx) {
			await resolveActingAdminPerson(ctx)
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminLegacyPlaceholderFleetAudit',
				async () => {
					const rows = await listSavedPackagesPage(ctx.env.APP_DB, {
						afterId: args.cursor ?? null,
						limit: args.limit + 1,
					})
					const page = rows.slice(0, args.limit)
					const packages = []
					const totals = emptyCounts()
					for (const pkg of page) {
						const revisions = await auditPackage(ctx.env, pkg)
						for (const { source, artifacts } of revisions) {
							mergeCounts(totals, source)
							mergeCounts(totals, artifacts)
						}
						packages.push({ packageId: pkg.id, revisions })
					}
					const complete =
						totals.unparsedModules === 0 && totals.unscannedArtifacts === 0
					return {
						packages,
						nextCursor: rows.length > page.length ? page.at(-1)!.id : null,
						complete,
						clean: complete && totals.executable === 0,
					}
				},
			)
		},
	})
