import { listSecrets } from '#worker/secrets/service.ts'
import { listOrgReachableCredentials } from '#worker/credentials/credential-candidates.ts'
import { loadAllCredentialMappingsForPackage } from '#worker/credentials/credential-mappings.ts'
import { packageSourceFiles } from '#worker/credentials/credential-needs-closure.ts'
import { isPackageCredentialSuppliersEnabled } from '#worker/credentials/credential-suppliers-flag.ts'
import type { OrgTransferPlan } from '#worker/org-transfer/plan.ts'
import { computePackageCapabilitySet } from '#worker/package-capabilities/compute-package-capability-set.ts'
import { parseAuthoredPackageJson } from '#worker/package-registry/manifest.ts'
import {
	loadPackageAppProfileGrantNeeds,
	loadPackageAppProfileSiteRoleNeed,
} from '#worker/package-runtime/package-app-profile.ts'
import { getStagedJson } from '#worker/repo/chunked-kv-staging.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { readStagedCheckBundle } from '#worker/repo/staged-check-bundle.ts'
import {
	fingerprintTransferRelease,
	type TransferStage,
} from './stage-release.ts'
import { requireStagedTransferCredentialNeeds } from './staged-credential-needs.ts'

export async function reviewStagedTransferCapabilities(input: {
	env: Env
	baseUrl: string
	plan: OrgTransferPlan
	stage: TransferStage
	mappingsMoved: ReadonlyArray<{
		id: string
		package: string
		need: string
		target: string
	}>
}) {
	const { env, plan, stage } = input
	const [source, files] = await Promise.all([
		readEntitySourceById(env.APP_DB, stage.sourceId),
		getStagedJson<Record<string, string>>({
			kv: env.BUNDLE_ARTIFACTS_KV,
			key: stage.filesKey,
		}),
	])
	if (
		!source ||
		!files ||
		source.user_id !== plan.from.id ||
		source.repo_id !== stage.repoId ||
		source.published_commit !== stage.expectedHead ||
		(stage.requireServingHead &&
			(source.serving_commit ?? source.published_commit) !==
				stage.expectedHead) ||
		(await fingerprintTransferRelease(
			stage.expectedHead,
			files,
			stage.bundles,
		)) !== stage.contentHash
	) {
		throw new Error(
			'The staged package source is missing or no longer current.',
		)
	}
	const packageFiles = packageSourceFiles({ source, files })
	if (!packageFiles.manifestContent)
		throw new Error('The staged manifest is missing.')
	const manifest = parseAuthoredPackageJson({
		content: packageFiles.manifestContent,
		expectedPackageScope: plan.to.slug,
	})
	const movedCredentials = new Set(
		[
			...plan.moves.secret_entries,
			...plan.moves.user_integrations,
			...plan.moves.mcp_server_settings,
		].map((row) => String(row['id'])),
	)
	const authority = plan.moves.package_app_authority.find(
		(row) => row['package_id'] === stage.packageId,
	)
	const profileInput = {
		db: env.APP_DB,
		orgId: plan.from.id,
		packageId: stage.packageId,
		commit: stage.expectedHead,
	}
	const app = Boolean(manifest.kody.app?.entry)
	const [grants, siteRole, needs, bundle] = await Promise.all([
		authority ? loadPackageAppProfileGrantNeeds(profileInput) : null,
		authority ? loadPackageAppProfileSiteRoleNeed(profileInput) : null,
		app
			? null
			: requireStagedTransferCredentialNeeds({
					env,
					...stage,
					supplierSemanticsEnabled: await isPackageCredentialSuppliersEnabled({
						db: env.APP_DB,
						orgId: plan.to.id,
					}),
				}),
		(async () => {
			const entry = stage.bundles.find(
				({ target }) => target.kind === (app ? 'app' : 'module'),
			)
			if (!entry) return null
			const bundle = await readStagedCheckBundle({
				kv: env.BUNDLE_ARTIFACTS_KV,
				...entry,
			})
			if (!bundle)
				throw new Error('The staged runtime bundle is missing or changed.')
			return bundle
		})(),
	])
	return await computePackageCapabilitySet({
		env,
		ownerUserId: plan.to.id,
		requestUrl: input.baseUrl,
		packageId: stage.packageId,
		packageKodyId: manifest.kody.id,
		sourceId: stage.sourceId,
		publishedCommit: stage.commit,
		sourceFiles: packageFiles.files,
		rootManifest: manifest,
		...(needs ? { rootCredentialNeeds: needs } : {}),
		transferProjection: {
			async loadCredentials(packageId) {
				const [target, source] = await Promise.all([
					listOrgReachableCredentials({
						db: env.APP_DB,
						orgId: plan.to.id,
						packageId,
					}),
					listOrgReachableCredentials({
						db: env.APP_DB,
						orgId: plan.from.id,
						packageId,
					}),
				])
				return [
					...target,
					...source.filter(
						(credential) =>
							credential.scope === 'org' && movedCredentials.has(credential.id),
					),
				]
			},
			async loadSecrets(args) {
				const [target, source] = await Promise.all([
					listSecrets(args),
					listSecrets({ ...args, userId: plan.from.id }),
				])
				return [
					...target,
					...source.filter((secret) =>
						movedCredentials.has(secret.credentialId),
					),
				]
			},
			async loadMappings(args) {
				const target = await loadAllCredentialMappingsForPackage(args)
				const moved = input.mappingsMoved.filter(
					(row) => row.package === manifest.name,
				)
				if (args.packageId !== stage.packageId || moved.length === 0)
					return target
				const source = await loadAllCredentialMappingsForPackage({
					...args,
					orgId: plan.from.id,
				})
				return [
					...target,
					...source.filter(
						(row) =>
							moved.some((mapping) => mapping.need === row.needKey) &&
							row.credentialIds.every((id) => movedCredentials.has(id)),
					),
				]
			},
			profileGrants:
				grants?.map((grant) =>
					grant.resourceType === 'org' && grant.resourceId === plan.from.id
						? { ...grant, resourceId: plan.to.id }
						: grant,
				) ?? null,
			siteRole,
			...(bundle ? { dependencies: bundle.dependencies } : {}),
		},
	})
}
