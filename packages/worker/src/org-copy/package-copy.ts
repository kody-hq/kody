import {
	packageAppGrantSlugGlob,
	packageAppGrantSlugMatchSql,
} from '#worker/app/package-app-oauth-grants.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { sha256Hex } from '@kody-internal/shared/sha256.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { withAccountWriteLease } from '#worker/account/deletion-state.ts'
import {
	getApiTokenRecord,
	getApiTokenStatus,
} from '#worker/api-tokens/service.ts'
import { appVisitRequest } from '#worker/app-visit/authorize.ts'
import { withoutAccessCacheWrites } from '#worker/authorization/access-compile.ts'
import {
	AuthorizationError,
	authorize,
	authorizePackageCreate,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { assertWithinEntitlement } from '#worker/entitlements/service.ts'
import { jobsData } from '#worker/jobs/jobs-data.ts'
import { orgAuditWriterFromRequest } from '#worker/orgs/org-audit.ts'
import {
	commitOrgAuditOutbox,
	orgAuditOutboxInsertStatement,
	planOrgAuditOutbox,
} from '#worker/orgs/org-audit-outbox.ts'
import { loadLiveOrgBindingForOrg } from '#worker/orgs/repo.ts'
import { heldForApprovalFromSource } from '#worker/package-capabilities/held-for-approval.ts'
import {
	buildPackageSearchProjection,
	parseAuthoredPackageJson,
} from '#worker/package-registry/manifest.ts'
import {
	normalizePackageNameInput,
	PackageNameInputError,
} from '#worker/package-registry/package-name.ts'
import {
	getSavedPackageById,
	insertSavedPackage,
} from '#worker/package-registry/repo.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { deleteUserScopedArtifactRepo } from '#worker/repo/artifact-repo-cleanup.ts'
import {
	deleteEntitySource,
	getEntitySourceByIdForUser,
} from '#worker/repo/entity-sources.ts'
import { loadPublishedEntitySource } from '#worker/repo/published-source.ts'
import { writeIndependentPackageDraft } from '#worker/repo/published-source-sync.ts'
import { ensureEntitySource } from '#worker/repo/source-service.ts'
import type { EntitySourceRow } from '#worker/repo/types.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { buildPackageStorageId } from '#worker/storage-ids.ts'

export const packageCopyFindingCodes = [
	'source_read_denied',
	'target_create_denied',
	'no_published_revision',
	'published_revision_held_for_approval',
	'target_scope_or_name_invalid',
	'name_collision',
	'plan_drifted',
] as const

type Finding = {
	code: (typeof packageCopyFindingCodes)[number]
	message: string
}
type CopyInput = {
	env: Env
	request: RequestContext
	fromOrgId: string
	toOrgId: string
	packageId: string
	targetName?: string
} & ({ mode: 'dry-run' } | { mode: 'apply'; expectedFingerprint: string })

const notice =
	'The copy starts private, unlisted, and non-serving. Nothing is activated. A later publish can create the jobs and triggers declared in the manifest.'
const nextAction =
	'Have a target organization owner review the copied package in Files, then publish it separately with packagePublishExternalPush.'

async function allowed(check: () => Promise<void>) {
	try {
		await check()
		return true
	} catch (error) {
		if (error instanceof AuthorizationError) return false
		throw error
	}
}

async function canActAcrossOrgs(
	input: CopyInput,
	actor: NonNullable<RequestContext['actor']>,
) {
	const { credential } = input.request
	if (credential.kind === 'session') return true
	if (credential.kind !== 'api-token' || !credential.id) return false
	const token = await getApiTokenRecord({
		db: input.env.APP_DB,
		userId: actor.userId,
		tokenId: credential.id,
	})
	return Boolean(
		token?.org_binding === 'user' &&
		token.created_via === 'cli-login' &&
		getApiTokenStatus(token, new Date()) === 'active',
	)
}

function retargetManifest(content: string, name: string, leaf: string) {
	const raw = JSON.parse(content)
	if (raw.name === name) return content
	raw.name = name
	if (typeof raw.kody?.id === 'string') raw.kody.id = leaf
	return JSON.stringify(raw, null, '\t') + '\n'
}

async function skippedPackageResources(input: {
	env: Env
	source: EntitySourceRow
	orgSlug: string
	kodyId: string
	projection: ReturnType<typeof buildPackageSearchProjection>
}) {
	const { env, source, projection } = input
	const db = env.APP_DB
	const [counts, jobs] = await Promise.all([
		db.batch<{ count: number }>([
			db
				.prepare(
					`SELECT COUNT(*) AS count FROM grants WHERE org_id = ? AND resource_type = 'package' AND resource_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(source.user_id, source.entity_id),
			db
				.prepare(
					'SELECT COUNT(*) AS count FROM credential_mappings WHERE org_id = ? AND package_id = ?',
				)
				.bind(source.user_id, source.entity_id),
			db
				.prepare(
					`SELECT COUNT(*) AS count FROM secret_provider_bindings WHERE user_id = ? AND package_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(source.user_id, source.entity_id),
			db
				.prepare(
					`SELECT COUNT(*) AS count FROM package_app_oauth_grants WHERE org_username = ? AND ${packageAppGrantSlugMatchSql} AND revoked_at IS NULL`,
				)
				.bind(
					input.orgSlug,
					input.kodyId,
					packageAppGrantSlugGlob(input.kodyId),
				),
			db
				.prepare(
					"SELECT COUNT(*) AS count FROM enablements WHERE org_id = ? AND package_id = ? AND state <> 'off'",
				)
				.bind(source.user_id, source.entity_id),
			db
				.prepare(
					`SELECT COUNT(*) AS count FROM webhook_endpoints WHERE user_id = ? AND package_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(source.user_id, source.entity_id),
			db
				.prepare(
					`SELECT COUNT(*) AS count FROM user_storage_buckets WHERE user_id = ? AND storage_id = ?${andLiveDeletedAtSql()}`,
				)
				.bind(source.user_id, buildPackageStorageId(source.entity_id)),
		]),
		jobsData(env).listJobsForUser({ userId: source.user_id }),
	])
	const [
		grants = 0,
		mappings = 0,
		providerBindings = 0,
		oauth = 0,
		triggers = 0,
		webhooks = 0,
		storage = 0,
	] = counts.map((result) => result.results[0]?.count ?? 0)
	return {
		grants,
		credential_secret_bindings: mappings + providerBindings,
		oauth_connections: oauth,
		package_storage_kv: {
			registered_buckets: storage,
			notice: 'No package storage or KV data is copied.',
		},
		jobs: {
			records: jobs.filter((job) => job.record.sourceId === source.id).length,
			declared: projection.jobs.map((job) => job.name),
		},
		triggers: {
			enablements: triggers,
			declared_subscriptions: projection.subscriptions.map(
				(item) => item.topic,
			),
		},
		webhooks: {
			endpoints: webhooks,
			declared: projection.webhooks.map((item) => item.name),
		},
	}
}

async function planPackageCopy(
	input: CopyInput,
	actor: NonNullable<RequestContext['actor']>,
) {
	const { env, request } = input
	const db = env.APP_DB
	const [from, to] = await Promise.all([
		loadLiveOrgBindingForOrg(db, actor.userId, input.fromOrgId),
		loadLiveOrgBindingForOrg(db, actor.userId, input.toOrgId),
	])
	const findings: Array<Finding> = []
	const sourceRequest = from && appVisitRequest(request, from)
	const targetRequest = to && appVisitRequest(request, to)
	const pkg = sourceRequest
		? await getSavedPackageById(db, {
				userId: sourceRequest.org.id,
				packageId: input.packageId,
			})
		: null
	const canRead = Boolean(
		sourceRequest &&
		pkg &&
		(await allowed(() =>
			authorize(
				{ env, request: sourceRequest },
				'package:read',
				packageResource(pkg),
			),
		)),
	)
	if (!canRead)
		findings.push({
			code: 'source_read_denied',
			message: 'You need Read access to the selected source package.',
		})
	const canCreate = Boolean(
		targetRequest &&
		to?.org.slug &&
		(await allowed(() =>
			authorizePackageCreate({ env, request: targetRequest }),
		)),
	)
	if (!canCreate)
		findings.push({
			code: 'target_create_denied',
			message:
				'You need permission to create packages in the target organization.',
		})
	const source =
		canRead && pkg
			? await getEntitySourceByIdForUser(db, {
					userId: pkg.userId,
					id: pkg.sourceId,
				})
			: null
	if (canRead && !source?.published_commit)
		findings.push({
			code: 'no_published_revision',
			message:
				'Publish the source package first. Unpublished branch contents are not eligible for copy.',
		})
	if (source && heldForApprovalFromSource(source))
		findings.push({
			code: 'published_revision_held_for_approval',
			message:
				'Approve the published revision of the source package first. The older serving revision will not be copied.',
		})
	const targetScope = to?.org.slug
	let targetName: string | null = null
	let targetLeaf: string | null = null
	let occupiedId: string | null = null
	if (canRead && canCreate && pkg && targetScope && to) {
		try {
			targetLeaf = normalizePackageNameInput({
				value: input.targetName ?? pkg.kodyId,
				ownerScope: targetScope,
				action: 'create',
			})
			targetName = `@${targetScope}/${targetLeaf}`
			const occupied = await db
				.prepare(
					'SELECT id, deleted_at IS NULL AS live FROM saved_packages WHERE user_id = ? AND (name = ? OR kody_id = ?) ORDER BY live DESC, id LIMIT 1',
				)
				.bind(to.org.id, targetName, targetLeaf)
				.first<{ id: string; live: number }>()
			occupiedId = occupied?.id ?? null
			if (occupiedId)
				findings.push({
					code: 'name_collision',
					message: occupied?.live
						? 'A package of this name already exists in the target scope. Choose a different targetName.'
						: 'A deleted package still reserves this name in the target scope. Choose a different targetName.',
				})
		} catch (error) {
			if (!(error instanceof PackageNameInputError)) throw error
			findings.push({
				code: 'target_scope_or_name_invalid',
				message: error.message,
			})
		}
	}
	const draft =
		source?.published_commit &&
		from?.org.slug &&
		pkg &&
		!heldForApprovalFromSource(source)
			? await loadPublishedEntitySource({
					env,
					userId: source.user_id,
					sourceId: source.id,
					source,
					readOnly: true,
				}).then(async ({ files }) => {
					const manifest = files[source.manifest_path]
					if (manifest === undefined)
						throw new McpCallerError(
							'The published snapshot is missing its manifest. Republish the source first.',
						)
					const projection = buildPackageSearchProjection(
						parseAuthoredPackageJson({
							content: manifest,
							manifestPath: source.manifest_path,
							mode: 'published',
						}),
					)
					const skipped = await skippedPackageResources({
						env,
						source,
						projection,
						orgSlug: from.org.slug!,
						kodyId: pkg.kodyId,
					})
					return {
						files,
						projection,
						skipped,
						manifest:
							targetName && targetLeaf
								? retargetManifest(manifest, targetName, targetLeaf)
								: manifest,
					}
				})
			: null
	const plan = {
		from_org_id: input.fromOrgId,
		to_org_id: input.toOrgId,
		source_package_id: input.packageId,
		source_revision: source?.published_commit ?? null,
		target_name: targetName,
		skipped: draft?.skipped ?? null,
		notice,
		next_action: nextAction,
		findings,
	}
	const fingerprint = await sha256Hex(
		JSON.stringify([
			plan,
			actor.userId,
			source?.id ?? null,
			source?.held_commit ?? null,
			occupiedId,
		]),
	)
	return { plan, fingerprint, source, to, draft }
}

export async function runPackageCopy(input: CopyInput) {
	const { env, request } = input
	const actor = request.actor
	if (!actor || !(await canActAcrossOrgs(input, actor))) {
		throw new McpCallerError(
			'Cross-organization package copy requires a signed-in session or a device token from kody login.',
		)
	}
	if (input.fromOrgId === input.toOrgId) {
		throw new McpCallerError('Source and target organizations must differ.')
	}
	const { plan, fingerprint, source, to, draft } =
		await withoutAccessCacheWrites(() => planPackageCopy(input, actor))
	const result = {
		...plan,
		fingerprint,
		created_package_id: null as string | null,
	}
	if (input.mode === 'dry-run')
		return { ...result, outcome: 'planned' as const }
	if (fingerprint !== input.expectedFingerprint)
		plan.findings.push({
			code: 'plan_drifted',
			message: 'The plan changed. Review a new dry run before applying.',
		})
	if (
		plan.findings.length ||
		!draft ||
		!source?.published_commit ||
		!to ||
		!plan.target_name
	) {
		return { ...result, outcome: 'refused' as const }
	}
	const db = env.APP_DB
	const userId = to.org.id
	const { published_commit: publishedCommit } = source
	const { target_name: targetName } = plan
	const audit = orgAuditWriterFromRequest(env, request)
	return await withAccountWriteLease({
		db,
		env,
		ownerId: userId,
		holder: 'adminPackageCopy',
		async write() {
			await assertWithinEntitlement({
				db,
				userId,
				email: null,
				resource: 'saved_packages',
			})
			const newId = crypto.randomUUID()
			const target = await ensureEntitySource({
				db,
				env,
				userId,
				entityId: newId,
				entityKind: 'package',
				manifestPath: source.manifest_path,
				sourceRoot: source.source_root,
				requirePersistence: true,
				requiresExplicitFirstPublish: true,
			})
			try {
				await writeIndependentPackageDraft({
					env,
					sourceRepoId: source.repo_id,
					publishedCommit,
					targetRepoId: target.repo_id,
					manifestPath: source.manifest_path,
					manifest: draft.manifest,
					files: draft.files,
				})
				const details = {
					fromOrgId: input.fromOrgId,
					toOrgId: input.toOrgId,
					sourcePackageId: input.packageId,
					sourceRevision: publishedCommit,
					targetPackageId: newId,
				}
				const audits = [
					planOrgAuditOutbox(audit, {
						orgId: source.user_id,
						action: 'package.copied_out',
						resourceType: 'package',
						resourceId: input.packageId,
						details,
					}),
					planOrgAuditOutbox(audit, {
						orgId: userId,
						action: 'package.copied_in',
						resourceType: 'package',
						resourceId: newId,
						details,
					}),
				]
				await insertSavedPackage(
					db,
					{
						id: newId,
						user_id: userId,
						source_id: target.id,
						name: targetName,
						description: draft.projection.description,
						tags_json: JSON.stringify(draft.projection.tags),
						search_text: draft.projection.searchText,
						has_app: 0,
						has_skills: 0,
						hidden: 0,
						is_private: 1,
					},
					null,
					{
						stamp: false,
						auditStatements: audits.map((entry) =>
							orgAuditOutboxInsertStatement(db, entry),
						),
					},
				)
				for (const entry of audits) await commitOrgAuditOutbox(audit, entry)
			} catch (error) {
				const created = await getSavedPackageById(db, {
					userId,
					packageId: newId,
				})
				if (!created) {
					await deleteUserScopedArtifactRepo({
						env,
						userId,
						repoName: target.repo_id,
					}).catch((cause: unknown) =>
						reportHandledError('remove-failed-package-copy-repo', cause),
					)
					await deleteEntitySource(env, { id: target.id, userId }).catch(
						(cause: unknown) =>
							reportHandledError('remove-failed-package-copy-source', cause),
					)
				}
				throw error
			}
			return {
				...result,
				outcome: 'applied' as const,
				created_package_id: newId,
			}
		},
	})
}
