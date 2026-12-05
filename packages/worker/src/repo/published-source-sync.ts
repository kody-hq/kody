import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getErrorMessage } from '@kody-internal/shared/error-message.ts'
import { snapshotStringToBytes } from '#universal/package-file-media.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	hasArtifactsAccess,
	isSnapshotOnlyArtifactsRemote,
	listArtifactServerRefs,
	resolveArtifactSourceRepo,
} from './artifacts.ts'
import {
	runArtifactsGitWithRetry,
	wrapArtifactsGitHttpError,
} from './artifacts-git-retry.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import { getEntitySourceById } from './entity-sources.ts'
import { buildHistoryRepairMerge } from './history-repair-grafts.ts'
import { loadIsomorphicGit } from './isomorphic-git-lazy.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'

const packageCodemodCommitAuthor = {
	name: 'Kody Package Codemod',
	email: 'package-codemod@local.invalid',
}

function canSyncPublishedSource(env: Env) {
	const runtimeEnv = env as Env & {
		APP_DB?: D1Database | undefined
		BUNDLE_ARTIFACTS_KV?: KVNamespace | undefined
	}
	return (
		hasArtifactsAccess(env) &&
		typeof runtimeEnv.APP_DB?.prepare === 'function' &&
		runtimeEnv.BUNDLE_ARTIFACTS_KV != null
	)
}

async function ensureWriteAccess(input: {
	env: Env
	repoId: string
}): Promise<{ remote: string; token: string; defaultBranch: string }> {
	const repo = await withDeadline(
		{ label: 'artifacts.source_repo', timeoutMs: outboundTimeoutMs.artifacts },
		() => resolveArtifactSourceRepo(input.env, input.repoId),
	)
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote) {
		throw new Error('Artifact repo remote URL is unavailable.')
	}
	const token = await withDeadline(
		{ label: 'artifacts.create_token', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.createToken('write', 3600),
	)
	if (typeof token.plaintext !== 'string' || token.plaintext.length === 0) {
		throw new Error('Artifacts createToken result is missing plaintext.')
	}
	return {
		remote: info.remote,
		token: token.plaintext,
		defaultBranch: info.defaultBranch || 'main',
	}
}

async function materializePublishedCommitWorkspace(input: {
	remote: string
	token: string
	publishedCommit: string
}) {
	const auth = buildArtifactsGitAuth({ token: input.token })
	const authenticatedRemote = buildAuthenticatedArtifactsRemote({
		remote: input.remote,
		token: input.token,
	})
	const { git, http } = await loadIsomorphicGit()
	const onAuth = () => auth

	const workspace = await runArtifactsGitWithRetry(async () => {
		const next = createEphemeralGitWorkspace()
		await git.init({
			fs: next.fs,
			dir: next.dir,
		})
		await git.addRemote({
			fs: next.fs,
			dir: next.dir,
			remote: 'origin',
			url: authenticatedRemote,
		})
		try {
			await withDeadline(
				{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
				() =>
					git.fetch({
						fs: next.fs,
						http,
						dir: next.dir,
						remote: 'origin',
						ref: input.publishedCommit,
						depth: 1,
						singleBranch: true,
						tags: false,
						onAuth,
					}),
			)
		} catch (error) {
			throw wrapArtifactsGitHttpError({
				operation: 'git fetch',
				remote: input.remote,
				error,
			})
		}
		try {
			// Point a local branch at the OID before checkout. Some Artifacts
			// fetches leave the commit reachable as an object without a named
			// ref; checkout-by-OID alone then fails looking up `.git/refs`.
			await git.branch({
				fs: next.fs,
				dir: next.dir,
				ref: 'codemod-source-checkout',
				object: input.publishedCommit,
				force: true,
			})
			await git.checkout({
				fs: next.fs,
				dir: next.dir,
				ref: 'codemod-source-checkout',
				force: true,
			})
		} catch (error) {
			throw new Error(
				`Published commit checkout failed for "${input.publishedCommit}": ${getErrorMessage(error)}`,
				{ cause: error },
			)
		}
		return next
	})

	return { git, http, workspace, onAuth, authenticatedRemote }
}

export async function syncWorkspaceFiles(input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	filesystem: ReturnType<typeof createEphemeralGitWorkspace>['filesystem']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	files: Record<string, string>
}) {
	const existing = await input.git.listFiles({
		fs: input.fs,
		dir: input.dir,
	})
	const nextPaths = new Set(Object.keys(input.files))
	for (const relative of existing) {
		if (relative.split('/').includes('.git')) continue
		if (nextPaths.has(relative)) continue
		const absolute = `${input.dir}/${relative}`.replace(/\/+/g, '/')
		await input.filesystem.rm(absolute)
		await input.git.remove({
			fs: input.fs,
			dir: input.dir,
			filepath: relative,
		})
	}
	for (const [relative, content] of Object.entries(input.files)) {
		const absolute = `${input.dir}/${relative}`.replace(/\/+/g, '/')
		const parent = absolute.slice(0, absolute.lastIndexOf('/'))
		if (parent && parent !== input.dir) {
			await input.filesystem.mkdir(parent, { recursive: true })
		}
		await input.filesystem.writeFileBytes(
			absolute,
			snapshotStringToBytes(content, relative),
		)
	}
	await input.git.add({
		fs: input.fs,
		dir: input.dir,
		filepath: '.',
	})
}

export async function writePackageCodemodBranch(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	files: Record<string, string>
	editPaths: ReadonlyArray<string>
	expectedPublishedCommit: string
	branch: string
	commitMessage: string
}): Promise<string> {
	if (!canSyncPublishedSource(input.env)) {
		throw new Error('Package codemod branches require an Artifacts Git remote.')
	}
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.entity_kind !== 'package') {
		throw new Error('Package source was not found for codemod branch writing.')
	}
	if (source.user_id !== input.userId) {
		throw new Error(
			'Package source ownership mismatch for codemod branch writing.',
		)
	}
	if (source.published_commit !== input.expectedPublishedCommit) {
		throw new Error(
			`Published commit moved for source "${source.id}" (expected ${input.expectedPublishedCommit}, found ${source.published_commit ?? 'null'}).`,
		)
	}
	if (
		!input.branch.startsWith('kody/codemod-') &&
		!input.branch.startsWith('kody/revert-')
	) {
		throw new Error(
			'Package codemod branches must use a Kody migration prefix.',
		)
	}
	const access = await ensureWriteAccess({
		env: input.env,
		repoId: source.repo_id,
	})
	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		throw new Error('Package codemod branches require an Artifacts Git remote.')
	}
	const { git, http, workspace, onAuth } =
		await materializePublishedCommitWorkspace({
			remote: access.remote,
			token: access.token,
			publishedCommit: input.expectedPublishedCommit,
		})
	const existing = await git.listFiles({
		fs: workspace.fs,
		dir: workspace.dir,
	})
	for (const path of input.editPaths) {
		if (path.split('/').includes('.git')) continue
		const absolute = `${workspace.dir}/${path}`.replace(/\/+/g, '/')
		const content = input.files[path]
		if (content === undefined) {
			if (existing.includes(path)) {
				await workspace.filesystem.rm(absolute)
				await git.remove({
					fs: workspace.fs,
					dir: workspace.dir,
					filepath: path,
				})
			}
			continue
		}
		const parent = absolute.slice(0, absolute.lastIndexOf('/'))
		if (parent && parent !== workspace.dir) {
			await workspace.filesystem.mkdir(parent, { recursive: true })
		}
		await workspace.filesystem.writeFileBytes(
			absolute,
			snapshotStringToBytes(content, path),
		)
		await git.add({ fs: workspace.fs, dir: workspace.dir, filepath: path })
	}
	const commit = await commitPublishedOnlyTree({
		git,
		fs: workspace.fs,
		dir: workspace.dir,
		message: input.commitMessage,
		parentCommit: input.expectedPublishedCommit,
	})
	await git.branch({
		fs: workspace.fs,
		dir: workspace.dir,
		ref: input.branch,
		object: commit,
		force: true,
	})
	await git.push({
		fs: workspace.fs,
		http,
		dir: workspace.dir,
		remote: 'origin',
		ref: input.branch,
		remoteRef: `refs/heads/${input.branch}`,
		force: true,
		onAuth,
	})
	return commit
}

/**
 * Writes the additive history repair for one package to a Kody migration
 * branch: one merge commit on top of the published commit that reconnects
 * commits a pre-fix codemod cut off (see `collectHistoryRepairGrafts`). The
 * tree is unchanged and no existing commit is rewritten. With `write: false`
 * it only reports the grafts.
 */
export async function writePackageHistoryRepairBranch(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	expectedPublishedCommit: string
	cuts: ReadonlyMap<string, string>
	branch: string
	commitMessage: string
	write: boolean
}): Promise<{ grafts: Array<string>; commit: string | null }> {
	if (!canSyncPublishedSource(input.env)) {
		throw new Error('Package history repair requires an Artifacts Git remote.')
	}
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.entity_kind !== 'package') {
		throw new Error('Package source was not found for history repair.')
	}
	if (source.user_id !== input.userId) {
		throw new Error('Package source ownership mismatch for history repair.')
	}
	if (source.published_commit !== input.expectedPublishedCommit) {
		throw new Error(
			`Published commit moved for source "${source.id}" (expected ${input.expectedPublishedCommit}, found ${source.published_commit ?? 'null'}).`,
		)
	}
	if (!input.branch.startsWith('kody/codemod-')) {
		throw new Error('Package history repair must use a Kody migration branch.')
	}
	const access = await ensureWriteAccess({
		env: input.env,
		repoId: source.repo_id,
	})
	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		throw new Error('Package history repair requires an Artifacts Git remote.')
	}
	const auth = buildArtifactsGitAuth({ token: access.token })
	const onAuth = () => auth
	const { git, http } = await loadIsomorphicGit()
	const workspace = createEphemeralGitWorkspace()
	await git.init({ fs: workspace.fs, dir: workspace.dir })
	await git.addRemote({
		fs: workspace.fs,
		dir: workspace.dir,
		remote: 'origin',
		url: buildAuthenticatedArtifactsRemote({
			remote: access.remote,
			token: access.token,
		}),
	})
	const loadHistory = async (commit: string) => {
		await runArtifactsGitWithRetry(async () => {
			try {
				await withDeadline(
					{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
					() =>
						git.fetch({
							fs: workspace.fs,
							http,
							dir: workspace.dir,
							remote: 'origin',
							ref: commit,
							singleBranch: true,
							tags: false,
							onAuth,
						}),
				)
			} catch (error) {
				throw wrapArtifactsGitHttpError({
					operation: 'git fetch',
					remote: access.remote,
					error,
				})
			}
		})
	}
	const repair = await buildHistoryRepairMerge({
		git,
		fs: workspace.fs,
		dir: workspace.dir,
		tip: input.expectedPublishedCommit,
		cuts: input.cuts,
		loadHistory,
		message: input.commitMessage,
		author: packageCodemodCommitAuthor,
	})
	if (!repair.commit || !input.write) return { ...repair, commit: null }
	await git.branch({
		fs: workspace.fs,
		dir: workspace.dir,
		ref: input.branch,
		object: repair.commit,
		force: true,
	})
	await withDeadline(
		{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.push({
				fs: workspace.fs,
				http,
				dir: workspace.dir,
				remote: 'origin',
				ref: input.branch,
				remoteRef: `refs/heads/${input.branch}`,
				force: true,
				onAuth,
			}),
	)
	return repair
}

export async function fastForwardPackageCodemodBranch(input: {
	env: Env
	userId: OwnerId
	sourceId: string
	branch: string
	commit: string
	expectedDefaultBranchCommit: string
}): Promise<'fast_forwarded' | 'main_moved'> {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.entity_kind !== 'package') {
		throw new Error('Package source was not found for codemod branch publish.')
	}
	if (source.user_id !== input.userId) {
		throw new Error(
			'Package source ownership mismatch for codemod branch publish.',
		)
	}
	const access = await ensureWriteAccess({
		env: input.env,
		repoId: source.repo_id,
	})
	if (isSnapshotOnlyArtifactsRemote(input.env, access.remote)) {
		throw new Error('Package codemod branches require an Artifacts Git remote.')
	}
	const refs = await listArtifactServerRefs({
		remote: access.remote,
		token: access.token,
	})
	const mainRef = `refs/heads/${access.defaultBranch}`
	const currentMain = refs.find((ref) => ref.ref === mainRef)?.oid ?? null
	if (currentMain !== input.expectedDefaultBranchCommit) return 'main_moved'
	const branchRef = `refs/heads/${input.branch}`
	if (refs.find((ref) => ref.ref === branchRef)?.oid !== input.commit) {
		throw new Error('Codemod branch moved before it could be published.')
	}

	const workspace = createEphemeralGitWorkspace()
	const { git, http } = await loadIsomorphicGit()
	const auth = buildArtifactsGitAuth({ token: access.token })
	await git.init({ fs: workspace.fs, dir: workspace.dir })
	await git.addRemote({
		fs: workspace.fs,
		dir: workspace.dir,
		remote: 'origin',
		url: buildAuthenticatedArtifactsRemote({
			remote: access.remote,
			token: access.token,
		}),
	})
	for (const ref of [access.defaultBranch, input.branch]) {
		await withDeadline(
			{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.fetch({
					fs: workspace.fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref,
					singleBranch: true,
					tags: false,
					onAuth: () => auth,
				}),
		)
	}
	await git.branch({
		fs: workspace.fs,
		dir: workspace.dir,
		ref: input.branch,
		object: input.commit,
		force: true,
	})
	if (
		!(await git.isDescendent({
			fs: workspace.fs,
			dir: workspace.dir,
			oid: input.commit,
			ancestor: input.expectedDefaultBranchCommit,
		}))
	) {
		throw new Error('Codemod branch is not based on the published commit.')
	}
	let mainMoved = false
	try {
		await withDeadline(
			{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.push({
					fs: workspace.fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref: input.branch,
					remoteRef: mainRef,
					onPrePush({ remoteRef }) {
						if (remoteRef.oid === input.expectedDefaultBranchCommit) return true
						mainMoved = true
						return false
					},
					onAuth: () => auth,
				}),
		)
	} catch (error) {
		const latestRefs = await listArtifactServerRefs({
			remote: access.remote,
			token: access.token,
			prefix: mainRef,
		})
		const latestMain =
			latestRefs.find((ref) => ref.ref === mainRef)?.oid ?? null
		if (mainMoved || latestMain !== input.expectedDefaultBranchCommit) {
			return 'main_moved'
		}
		throw error
	}
	const latestRefs = await listArtifactServerRefs({
		remote: access.remote,
		token: access.token,
		prefix: mainRef,
	})
	const latestMain = latestRefs.find((ref) => ref.ref === mainRef)?.oid ?? null
	if (latestMain === input.commit) return 'fast_forwarded'
	if (latestMain !== input.expectedDefaultBranchCommit) return 'main_moved'
	throw new Error(
		'Codemod branch fast-forward did not update the default branch.',
	)
}

async function commitPublishedOnlyTree(input: {
	git: Awaited<ReturnType<typeof loadIsomorphicGit>>['git']
	fs: ReturnType<typeof createEphemeralGitWorkspace>['fs']
	dir: string
	message: string
	parentCommit: string
}): Promise<string> {
	const statusEntries = await input.git.statusMatrix({
		fs: input.fs,
		dir: input.dir,
	})
	const hasChanges = statusEntries.some(
		([, headStatus, workdirStatus, stageStatus]) =>
			!(headStatus === 1 && workdirStatus === 1 && stageStatus === 1),
	)
	if (!hasChanges) {
		return input.parentCommit
	}
	return await input.git.commit({
		fs: input.fs,
		dir: input.dir,
		message: input.message,
		author: packageCodemodCommitAuthor,
		committer: packageCodemodCommitAuthor,
	})
}
