import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { findPackageAppPusher } from '#worker/package-runtime/package-app-authority.ts'
import { getSavedPackageByIdInAnyOrg } from '#worker/package-registry/repo.ts'
import { isSavedPackageLocked } from '#worker/package-registry/package-publish-lock.ts'
import { getEntitySourceById } from './entity-sources.ts'
import { inspectRemote } from './published-commit-ref-repair.ts'
import { buildArtifactsGitAuth, listArtifactServerRefs } from './artifacts.ts'
import { confirmRemoteRefAtCommit } from './confirm-remote-ref.ts'
import { revokeLongLivedArtifactsWriteTokens } from './artifacts-tokens.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'

function selectPendingBranch(input: {
	mainHead: string
	refs: ReadonlyArray<{ ref: string; oid: string }>
}) {
	const baseBranch = `pending/${input.mainHead.slice(0, 12)}`
	const refsByName = new Map(input.refs.map(({ ref, oid }) => [ref, oid]))
	for (let suffix = 1; ; suffix += 1) {
		const branch = suffix === 1 ? baseBranch : `${baseBranch}-${suffix}`
		const existingCommit = refsByName.get(`refs/heads/${branch}`)
		if (existingCommit === input.mainHead) {
			return { branch, shouldPush: false }
		}
		if (existingCommit === undefined) {
			return { branch, shouldPush: true }
		}
	}
}

export async function findProtectedMainOwnerPersonId(
	db: D1Database,
	ownerUserId: string,
): Promise<string | null> {
	const membership = await db
		.prepare(
			`SELECT user_id FROM org_memberships
			 WHERE org_id = ? AND role = 'owner' AND deleted_at IS NULL
			 ORDER BY user_id LIMIT 1`,
		)
		.bind(ownerUserId)
		.first<{ user_id: string }>()
	if (membership?.user_id) return membership.user_id
	const personal = await db
		.prepare(
			`SELECT stable_user_id FROM users
			 WHERE (stable_user_id = ? OR personal_org_id = ?)
			   AND deleting_at IS NULL${andLiveDeletedAtSql()}
			 ORDER BY stable_user_id LIMIT 1`,
		)
		.bind(ownerUserId, ownerUserId)
		.first<{ stable_user_id: string }>()
	return personal?.stable_user_id ?? null
}

export type ProtectedMainMigrationOutcome = {
	packageId: string
	ownerUserId: string
	sourceId: string
	outcome:
		| 'consistent'
		| 'pending'
		| 'migrated'
		| 'main_moved'
		| 'never_published'
		| 'not_locked'
		| 'failed'
	defaultBranch?: string
	defaultBranchHead?: string | null
	pendingBranch?: string
	pendingCommit?: string
	requestId?: string
	requestUrl?: string
	backupKey?: string
	tokensChecked?: number
	tokensRevoked?: number
	tokensWouldRevoke?: number
	error?: string
}

export type ProtectedMainMergeRequestOpen = (input: {
	ownerUserId: string
	packageId: string
	actorUserId: string
	branch: string
	title: string
	description: string
	baseCommit: string
	headCommit: string
}) => Promise<{ id: string; url: string }>

export async function migrateProtectedMainPackage(input: {
	env: Env
	packageId: string
	dryRun: boolean
	openMergeRequest?: ProtectedMainMergeRequestOpen
}): Promise<ProtectedMainMigrationOutcome> {
	const savedPackage = await getSavedPackageByIdInAnyOrg(
		input.env.APP_DB,
		input.packageId,
	)
	if (!savedPackage) {
		return {
			packageId: input.packageId,
			ownerUserId: '',
			sourceId: '',
			outcome: 'failed',
			error: 'Package not found.',
		}
	}
	const base = {
		packageId: savedPackage.id,
		ownerUserId: savedPackage.userId,
		sourceId: savedPackage.sourceId,
	}
	if (!isSavedPackageLocked(savedPackage.lockedAt)) {
		return { ...base, outcome: 'not_locked' }
	}
	const source = await getEntitySourceById(
		input.env.APP_DB,
		savedPackage.sourceId,
	)
	if (!source || source.entity_kind !== 'package') {
		return { ...base, outcome: 'failed', error: 'Package source not found.' }
	}
	const now = new Date()
	const revokedTokens = await revokeLongLivedArtifactsWriteTokens(
		input.env,
		source.repo_id,
		{ now, dryRun: input.dryRun },
	)
	const tokenDetails = {
		tokensChecked: revokedTokens.checked,
		tokensWouldRevoke: revokedTokens.wouldRevoke,
		...(!input.dryRun ? { tokensRevoked: revokedTokens.revoked } : {}),
	}
	const publishedCommit = source.published_commit?.trim() || null
	if (!publishedCommit) {
		return { ...base, ...tokenDetails, outcome: 'never_published' }
	}
	const inspection = await inspectRemote({
		env: input.env,
		source,
		publishedCommit,
		scope: input.dryRun ? 'read' : 'write',
		keepWorkspace: !input.dryRun,
		requirePublishedCommit: !input.dryRun,
	})
	const detail = {
		defaultBranch: inspection.defaultBranch,
		defaultBranchHead: inspection.defaultBranchHead,
	}
	const mainHead = inspection.defaultBranchHead
	if (!mainHead) {
		return {
			...base,
			...detail,
			...tokenDetails,
			outcome: 'failed',
			error: `Default branch "${inspection.defaultBranch}" has no tip.`,
		}
	}
	if (mainHead === publishedCommit) {
		return { ...base, ...detail, ...tokenDetails, outcome: 'consistent' }
	}
	const shortSha = mainHead.slice(0, 12)
	const { branch: pendingBranch, shouldPush } = selectPendingBranch({
		mainHead,
		refs: inspection.refs,
	})
	if (input.dryRun) {
		return {
			...base,
			...detail,
			...tokenDetails,
			outcome: 'pending',
			pendingBranch,
			pendingCommit: mainHead,
		}
	}
	if (!input.openMergeRequest) {
		throw new Error(
			'Applying a protected-main migration needs a merge-request opener.',
		)
	}
	const kv = input.env.BUNDLE_ARTIFACTS_KV
	if (!kv) throw new Error('BUNDLE_ARTIFACTS_KV binding is required.')
	if (!inspection.workspace || !inspection.gitApi) {
		throw new Error('Protected-main migration needs a fetched workspace.')
	}
	const backupKey = `protected-main-migration:v1:${source.id}:${publishedCommit}:${now.toISOString()}`
	await kv.put(
		backupKey,
		JSON.stringify({
			version: 1,
			createdAt: now.toISOString(),
			source,
			defaultBranch: inspection.defaultBranch,
			defaultBranchHead: mainHead,
			refs: inspection.refs,
		}),
	)
	const { git, http } = inspection.gitApi
	const workspace = inspection.workspace
	const auth = buildArtifactsGitAuth({ token: inspection.token })
	if (shouldPush) {
		await git.branch({
			fs: workspace.fs,
			dir: workspace.dir,
			ref: pendingBranch,
			object: mainHead,
			force: false,
			checkout: true,
		})
		await git.push({
			fs: workspace.fs,
			http,
			dir: workspace.dir,
			remote: 'origin',
			ref: pendingBranch,
			remoteRef: pendingBranch,
			force: false,
			onAuth: () => auth,
		})
	}
	await confirmRemoteRefAtCommit({
		remote: inspection.remote,
		token: inspection.token,
		ref: pendingBranch,
		commit: mainHead,
	})
	const restoreMainIfUnmoved = async (
		refs: Array<{ ref: string; oid: string }>,
	) => {
		const currentMain =
			refs.find(
				(entry) => entry.ref === `refs/heads/${inspection.defaultBranch}`,
			)?.oid ?? null
		const currentSource = await getEntitySourceById(
			input.env.APP_DB,
			savedPackage.sourceId,
		)
		if (
			currentMain !== mainHead ||
			currentSource?.published_commit !== publishedCommit
		) {
			return false
		}
		const restoreBranch = `kody/restore/${shortSha}`
		await git.branch({
			fs: workspace.fs,
			dir: workspace.dir,
			ref: restoreBranch,
			object: publishedCommit,
			force: true,
			checkout: true,
		})
		await git.push({
			fs: workspace.fs,
			http,
			dir: workspace.dir,
			remote: 'origin',
			ref: restoreBranch,
			remoteRef: inspection.defaultBranch,
			force: true,
			onAuth: () => auth,
		})
		await confirmRemoteRefAtCommit({
			remote: inspection.remote,
			token: inspection.token,
			ref: inspection.defaultBranch,
			commit: publishedCommit,
		})
		return true
	}
	const history = await git.log({
		fs: workspace.fs,
		dir: workspace.dir,
		ref: mainHead,
		depth: 5000,
	})
	const subjects: Array<string> = []
	for (const entry of history) {
		if (entry.oid === publishedCommit) break
		const subject = entry.commit.message.split(/\r?\n/u, 1)[0]?.trim()
		if (subject) subjects.push(subject)
	}
	const description = [
		`${subjects.length} commits are waiting on the default branch.`,
		'',
		...subjects.map((subject) => `- ${subject}`),
	].join('\n')
	const pusher = await findPackageAppPusher({
		db: input.env.APP_DB,
		scope: {
			orgId: savedPackage.userId as OwnerId,
			packageId: savedPackage.id,
		},
		commit: mainHead,
	})
	const ownerPersonId = await findProtectedMainOwnerPersonId(
		input.env.APP_DB,
		savedPackage.userId,
	)
	const actorUserId = pusher ?? ownerPersonId
	if (!actorUserId)
		throw new Error('No package owner is available to open the request.')
	let request: { id: string; url: string }
	try {
		request = await input.openMergeRequest({
			ownerUserId: savedPackage.userId,
			packageId: savedPackage.id,
			actorUserId,
			branch: pendingBranch,
			title: 'Changes waiting on main',
			description,
			baseCommit: publishedCommit,
			headCommit: mainHead,
		})
	} catch (error) {
		const currentRefs = await listArtifactServerRefs({
			remote: inspection.remote,
			token: inspection.token,
		})
		await restoreMainIfUnmoved(currentRefs)
		throw error
	}
	const currentRefs = await listArtifactServerRefs({
		remote: inspection.remote,
		token: inspection.token,
	})
	const outcome = (await restoreMainIfUnmoved(currentRefs))
		? 'migrated'
		: 'main_moved'
	if (
		inspection.refs.some((entry) => entry.ref === 'refs/heads/kody-published')
	) {
		await git.push({
			fs: workspace.fs,
			http,
			dir: workspace.dir,
			remote: 'origin',
			ref: 'kody-published',
			delete: true,
			onAuth: () => auth,
		})
	}
	await input.env.APP_DB.prepare(
		`UPDATE package_approval_requests
		 SET status = 'superseded', resolved_at = ?
		 WHERE package_id = ? AND status = 'pending'`,
	)
		.bind(new Date().toISOString(), savedPackage.id)
		.run()
	return {
		...base,
		...detail,
		outcome,
		pendingBranch,
		pendingCommit: mainHead,
		requestId: request.id,
		requestUrl: request.url,
		backupKey,
		tokensChecked: revokedTokens.checked,
		tokensRevoked: revokedTokens.revoked,
		tokensWouldRevoke: revokedTokens.wouldRevoke,
	}
}
