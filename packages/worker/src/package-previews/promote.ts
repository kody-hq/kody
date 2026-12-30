import { claimAppGuide } from '#mcp/capabilities/packages/app-guide.ts'
import { z } from 'zod'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { getAppBaseUrl } from '#worker/app-base-url.ts'
import { authorizePackageWrite } from '#worker/authorization/authorize.ts'
import {
	diffCredentialNeeds,
	reviewsCredentialNeedsAtServingHold,
} from '#worker/credentials/credential-needs-approval.ts'
import { loadPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'
import { ApiError, notFound } from '#worker/open-api/errors.ts'
import { getServedPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import {
	capabilityEntriesWithin,
	type CapabilitySetEntry,
} from '#worker/package-capabilities/capability-set.ts'
import { getPackageAppEntryPath } from '#worker/package-registry/manifest.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { buildKodyAppBundle } from '#worker/package-runtime/module-graph-bundle-builders.ts'
import {
	loadPublisherAccess,
	resolvePackageAppProfileNeeds,
} from '#worker/package-runtime/package-app-profile.ts'
import { resolveArtifactSourceBranchTip } from '#worker/repo/artifacts.ts'
import { readEntitySourceById } from '#worker/repo/entity-sources.ts'
import { createKodyIgnoreMatcher } from '#worker/repo/kodyignore.ts'
import {
	fastForwardPackageCodemodBranch,
	stagePackagePreviewCommit,
} from '#worker/repo/published-source-sync.ts'
import { repoSessionRpc } from '#worker/repo/repo-session-rpc.ts'
import type {
	EntitySourceRow,
	RepoExternalPublishResult,
} from '#worker/repo/types.ts'
import { loadPackagePreviewArtifact } from './artifact.ts'
import { previewServerSource } from './dispatch-plan.ts'
import { computeProdPreviewGrantNeeds } from './prod-grant-needs.ts'
import {
	getActivePackagePreview,
	recordPreviewPromotion,
	settlePreviewPromotion,
} from './repo.ts'

export const previewPromoteSchema = z
	.object({
		id: z.string().regex(/^[a-f0-9]{32}$/),
		artifactDigest: z.string().regex(/^[a-f0-9]{64}$/),
	})
	.strict()

export const previewPromotionResultSchema = z.object({
	app_guide: z.string().optional(),
	status: z.enum(['published', 'finish_publishing']),
	commit: z.string(),
})

type PromoteInput = z.infer<typeof previewPromoteSchema>
export type PreviewPromotionRequest = PromoteInput & {
	actorId: string
	orgId: string
	sourceId: string
}
export type PreviewPromotionReply =
	| z.infer<typeof previewPromotionResultSchema>
	| { status: 'refused'; message: string }
type Publication = {
	commit: string
	branch: string
	actorId: string
	orgId: string
	sourceId: string
	beforeFinalize: () => Promise<void>
	resume: boolean
}

const conflict = (message: string) =>
	new ApiError({
		status: 409,
		code: 'conflict',
		message,
	})
const movedMain = () =>
	conflict(
		'Git main moved since this preview was created. Create a new preview to promote.',
	)
const approvalRequired = () =>
	conflict(
		'This internet-visible app needs a new public-app serving approval. Use the normal publish workflow to review and approve its capabilities.',
	)

export async function promotePackagePreview(
	context: { env: Env; request: RequestContext | null },
	input: PromoteInput,
) {
	const row = await getActivePackagePreview({
		db: context.env.APP_DB,
		id: input.id,
		includeFinishing: true,
	})
	if (!row || row.org_id !== context.request?.org.id)
		throw notFound('Preview not found.')
	const actorId = context.request.actor?.userId
	if (
		!actorId ||
		!context.request.membership ||
		context.request.credential.profileId
	)
		throw notFound('Preview not found.')
	await authorizePackageWrite(
		context,
		{ id: row.source_package_id, userId: row.org_id },
		'package:publish',
	)
	const result = await withDeadline(
		{
			label: 'repo_session.promote_package_preview',
			timeoutMs: outboundTimeoutMs.durableObjectLongWork,
		},
		() =>
			repoSessionRpc(context.env, row.source_id).promotePackagePreview({
				...input,
				actorId,
				orgId: row.org_id,
				sourceId: row.source_id,
			}),
	)
	if (result.status === 'refused') throw conflict(result.message)
	return result
}

export async function runPreviewPromotion(
	input: PromoteInput & {
		env: Env
		actorId: string
		orgId: string
		sourceId: string
	},
	publish: (input: Publication) => Promise<RepoExternalPublishResult>,
): Promise<z.infer<typeof previewPromotionResultSchema>> {
	const { env } = input
	const db = env.APP_DB
	const row = await getActivePackagePreview({
		db,
		id: input.id,
		includeFinishing: true,
	})
	if (!row || row.org_id !== input.orgId || row.source_id !== input.sourceId)
		throw notFound('Preview not found.')
	if (row.artifact_digest !== input.artifactDigest)
		throw conflict(
			'The preview revision changed. Review the current revision first.',
		)
	const source = await readEntitySourceById(db, row.source_id)
	const pkg = await getSavedPackageById(db, {
		packageId: row.source_package_id,
		userId: row.org_id,
	})
	if (
		!source ||
		!pkg ||
		source.entity_kind !== 'package' ||
		source.entity_id !== pkg.id ||
		source.user_id !== row.org_id ||
		pkg.sourceId !== source.id
	)
		throw notFound('Preview source not found.')
	const baseCommit = row.promotion_base_commit
	if (!baseCommit)
		throw conflict(
			'This preview has no recorded Git main. Create a new preview to promote.',
		)
	const branch = `kody/preview/${row.id}/${input.artifactDigest}`
	const readMain = () =>
		resolveArtifactSourceBranchTip(env, source.repo_id, 'main')
	const main = await readMain()
	const resume = row.promotion_commit !== null && main === row.promotion_commit
	if (!resume && main !== baseCommit) {
		if (row.promotion_commit)
			await settlePreviewPromotion({
				db,
				id: row.id,
				commit: row.promotion_commit,
				completed: false,
			})
		throw movedMain()
	}
	if (!resume && pkg.lockedAt)
		throw conflict(
			'This package is protected. Use the normal publish workflow.',
		)

	let commit = row.promotion_commit
	let verifyBeforeAdvance: (() => Promise<void>) | undefined
	if (!resume) {
		const loaded = await loadPackagePreviewArtifact({ env, id: row.id })
		if (
			!loaded ||
			loaded.preview.artifactDigest !== input.artifactDigest ||
			loaded.row.source_commit !== row.source_commit
		)
			throw conflict(
				'The exact preview build is not available. Review an active revision before promoting.',
			)
		if (!loaded.exactSourceBytes)
			throw conflict(
				'This preview was sealed without exact source bytes. Rebuild and review the preview before promoting.',
			)
		const ignored = createKodyIgnoreMatcher(loaded.sourceFiles['.kodyignore'])
		const sourceFiles = loaded.sourceFiles
		if (Object.keys(sourceFiles).some((path) => ignored?.(path)))
			throw conflict(
				'Normal publish would omit reviewed files listed in .kodyignore. Rebuild and review the preview before promoting.',
			)
		const manifest = loaded.preview.manifest
		const entryPoint = getPackageAppEntryPath(manifest)
		if (!entryPoint) throw conflict('The preview does not have an app entry.')
		verifyBeforeAdvance = async () => {
			const baseUrl = getAppBaseUrl({ env })
			const current = await buildKodyAppBundle({
				env,
				baseUrl,
				userId: row.org_id,
				rootPackageId: pkg.id,
				rootManifest: manifest,
				...previewServerSource(manifest, sourceFiles, entryPoint),
			})
			const pins = (dependencies: typeof current.dependencies) =>
				JSON.stringify(
					dependencies
						.map(
							({ sourceId, publishedCommit }) =>
								`${sourceId}:${publishedCommit}`,
						)
						.sort(),
				)
			if (
				pins(current.dependencies) !== pins(loaded.preview.bundle.dependencies)
			)
				throw conflict(
					'A preview dependency changed. Rebuild and review the preview before promoting.',
				)
			const latest = await getSavedPackageById(db, {
				packageId: pkg.id,
				userId: row.org_id,
			})
			if (!latest || latest.sourceId !== source.id)
				throw notFound('Preview source not found.')
			if (latest.lockedAt)
				throw conflict(
					'This package is protected. Use the normal publish workflow.',
				)
			if (!latest.isInternetVisible) return
			try {
				const computed = await computeProdPreviewGrantNeeds({
					env,
					orgId: row.org_id,
					packageId: pkg.id,
					packageKodyId: pkg.kodyId,
					sourceId: row.source_id,
					sourceCommit: commit ?? row.source_commit,
					publisherId: input.actorId,
					baseUrl,
					entryPoint,
					manifest,
					sourceFiles,
					dependencies: current.dependencies,
				})
				if (
					await reviewsCredentialNeedsAtServingHold({
						env,
						source,
						savedPackage: latest,
					})
				) {
					const needs = await loadPublishedCredentialNeeds({
						env,
						userId: row.org_id,
						sourceId: source.id,
						source: {
							...source,
							published_commit: source.serving_commit ?? null,
						},
					})
					if (diffCredentialNeeds(needs, computed.credentialNeeds).length)
						throw approvalRequired()
				}
				const approved = await getServedPackageCapabilityApproval(db, {
					packageId: pkg.id,
					ownerUserId: row.org_id,
					sourceId: source.id,
				})
				if (!approved) return
				const publisherAccess = await loadPublisherAccess({
					env,
					orgId: row.org_id,
					publisherId: input.actorId,
				})
				if (!publisherAccess) throw approvalRequired()
				const { grants, missing } = resolvePackageAppProfileNeeds({
					needs: computed.profileNeeds,
					publisherAccess,
				})
				const entries: Array<CapabilitySetEntry> = [
					...computed.capabilitySet.entries,
					...grants.map((grant): CapabilitySetEntry => ({
						kind: 'profile-grant',
						hosts: [],
						via: [pkg.kodyId],
						profileGrant: { ...grant, permissions: [...grant.permissions] },
					})),
				]
				if (computed.review.siteRole)
					entries.push({
						kind: 'profile-grant',
						hosts: [],
						via: [pkg.kodyId],
						profileGrant: {
							resourceType: 'site_role',
							resourceId: computed.review.siteRole,
							permissions: [computed.review.siteRole],
						},
					})
				if (
					missing.length ||
					!capabilityEntriesWithin(
						entries,
						JSON.parse(approved.capabilitySetJson),
					)
				)
					throw approvalRequired()
			} catch (error) {
				if (!(error instanceof ApiError))
					reportHandledError('preview-serving-approval-preflight', error)
				throw approvalRequired()
			}
		}
		commit ??= await stagePackagePreviewCommit({
			env,
			repoId: source.repo_id,
			sourceRoot: source.source_root,
			sourceCommit: row.source_commit,
			baseCommit,
			branch,
			files: sourceFiles,
			exactSourceBytes: loaded.exactSourceBytes,
		})
		if (!commit)
			throw conflict(
				'Could not verify that this preview snapshot is based on the recorded Git main. Update your checkout, push any branch commits, and create a new preview to promote.',
			)
	}
	if (!commit)
		throw new Error('The saved preview promotion candidate is missing.')
	const candidate = commit
	const identity = { db, id: row.id, commit: candidate }
	const settled = async (currentMain: string | null) => {
		const latest = await readEntitySourceById(db, row.source_id)
		return promotionIsServing(currentMain, latest, candidate)
	}
	if (resume && (await settled(main))) {
		await settlePreviewPromotion({ ...identity, completed: true })
		return {
			status: 'published',
			commit: candidate,
			...(await claimAppGuide(db, row.source_package_id)),
		}
	}
	let beforeFinalizeCalled = false
	let candidateRecorded = resume
	const beforeFinalize = async () => {
		const current = await readMain()
		if (resume) {
			if (current !== candidate) throw movedMain()
		} else {
			if (current !== baseCommit) throw movedMain()
			await verifyBeforeAdvance?.()
			if (
				!(await recordPreviewPromotion({
					...identity,
					orgId: row.org_id,
					artifactDigest: input.artifactDigest,
				}))
			)
				throw conflict('The preview revision changed before promotion.')
			candidateRecorded = true
			const result = await fastForwardPackageCodemodBranch({
				env,
				userId: ownerIdFromStored(row.org_id),
				sourceId: row.source_id,
				branch,
				commit: candidate,
				expectedDefaultBranchCommit: baseCommit,
			})
			if (result === 'main_moved') throw movedMain()
		}
		beforeFinalizeCalled = true
	}
	let result: RepoExternalPublishResult
	try {
		result = await publish({
			...input,
			commit: candidate,
			branch,
			beforeFinalize,
			resume,
		})
	} catch (error) {
		const current = await readMain()
		if (current === candidate && candidateRecorded) {
			reportHandledError('preview-promotion-finalization', error)
			return { status: 'finish_publishing', commit: candidate }
		}
		await settlePreviewPromotion({ ...identity, completed: false })
		throw error
	}
	const currentMain = await readMain()
	if (currentMain !== candidate && currentMain !== baseCommit) throw movedMain()
	if (currentMain === candidate && (resume || beforeFinalizeCalled)) {
		if (
			(result.status === 'published' ||
				result.status === 'already_published') &&
			(await settled(currentMain))
		) {
			await settlePreviewPromotion({ ...identity, completed: true })
			return {
				status: 'published',
				commit: candidate,
				...(await claimAppGuide(db, row.source_package_id)),
			}
		}
		return { status: 'finish_publishing', commit: candidate }
	}
	if (result.status === 'checks_failed')
		throw conflict(
			result.failed_checks.map((check) => check.message).join(' ') ||
				'The preview failed publish checks.',
		)
	if (result.status !== 'published' && result.status !== 'already_published')
		throw conflict(result.message)
	throw conflict('Preview publish did not advance Git main.')
}

export function promotionIsServing(
	main: string | null,
	source: Pick<
		EntitySourceRow,
		'published_commit' | 'serving_commit' | 'held_commit'
	> | null,
	commit: string,
) {
	return (
		main === commit &&
		source?.published_commit === commit &&
		source.serving_commit === commit &&
		source.held_commit !== commit
	)
}
