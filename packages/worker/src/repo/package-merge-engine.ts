import { McpCallerError } from '#worker/errors/caller-error.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { diffCredentialNeedsForPublish } from '#worker/credentials/credential-needs-approval.ts'
import { notePackageAppPublishRequester } from '#worker/package-runtime/package-app-authority.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { resolvePackageMergeRequest } from '#worker/package-capabilities/merge-requests-repo.ts'
import { publishedPublishChecksAreCurrent } from '#worker/package-runtime/published-runtime-artifacts.ts'
import type { EntitySourceRow, RepoExternalPublishResult } from './types.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	listArtifactServerRefs,
	resolveArtifactSourceRepo,
} from './artifacts.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import {
	loadIsomorphicGit,
	type IsomorphicGit,
} from '#worker/isomorphic-git-load.ts'
import { createPackageMergeCandidate } from './package-merge-git.ts'
import { checkSourceRepoCommitAncestry } from './commit-ancestry.ts'
import type { PackageMergeRequestResult } from './package-merge-result.ts'
import { getEntitySourceById } from './entity-sources.ts'
import { isRepoSessionRebaseStoppedMessage } from './repo-session-caller-error.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

type RawGitPushInput = Parameters<IsomorphicGit['git']['push']>[0]

export type PackageMergeEngineInput = {
	sessionId: string
	requestId: string
	packageId: string
	ownerUserId: string
	sourceId: string
	branch: string
	title: string
	defaultBranch: string
	expectedHeadCommit: string
	expectedBaseCommit: string
	mergerUserId: string
	mergerName: string
	mergerEmail: string
	via: 'website' | 'agent'
	protectedMainMerge: boolean
	credentialNeedsApproved: boolean
	requestUrl: string
}

class PackageMergeMainMovedError extends Error {
	readonly currentBaseCommit: string | null

	constructor(currentBaseCommit: string | null) {
		super('The package default branch moved during merge publishing.')
		this.currentBaseCommit = currentBaseCommit
	}
}

/** Error reported when a merge candidate could not be published. */
class PackageMergePublishFailedError extends Error {
	constructor(reason: string) {
		super(
			`Merge did not publish: ${reason} Nothing was merged; main and the merge request are unchanged.`,
		)
		this.name = 'PackageMergePublishFailedError'
	}
}

export async function deletePackageSourceBranch(input: {
	env: Env
	sourceId: string
	ownerUserId: string
	branch: string
	expectedOid?: string
}): Promise<{ keptNewerCommits: boolean }> {
	const source = await getEntitySourceById(input.env.APP_DB, input.sourceId)
	if (!source || source.user_id !== input.ownerUserId) {
		throw new McpCallerError('Package merge source was not found.')
	}
	const repo = await withDeadline(
		{
			label: 'artifacts.source_repo',
			timeoutMs: outboundTimeoutMs.artifacts,
		},
		() => resolveArtifactSourceRepo(input.env, source.repo_id),
	)
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote) throw new Error('Package Git remote is unavailable.')
	const token = (
		await withDeadline(
			{
				label: 'artifacts.create_token',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => repo.createToken('write', 3600),
		)
	).plaintext
	const workspace = createEphemeralGitWorkspace()
	const fs = workspace.fs as RawGitPushInput['fs']
	const { git, http } = await loadIsomorphicGit()
	const auth = buildArtifactsGitAuth({ token })
	const remoteRef = `refs/heads/${input.branch}`
	const refs = await listArtifactServerRefs({
		remote: info.remote,
		token,
		prefix: remoteRef,
	})
	const existing = refs.find((entry) => entry.ref === remoteRef)
	if (!existing) return { keptNewerCommits: false }
	if (input.expectedOid && existing.oid !== input.expectedOid) {
		return { keptNewerCommits: true }
	}
	let deletionSkipped = false
	let keptNewerCommits = false
	await withDeadline(
		{ label: 'git.clone', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.clone({
				fs,
				http,
				dir: workspace.dir,
				url: buildAuthenticatedArtifactsRemote({ remote: info.remote, token }),
				ref: info.defaultBranch || 'main',
				singleBranch: true,
				noCheckout: true,
				onAuth() {
					return auth
				},
			}),
	)
	try {
		await withDeadline(
			{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.push({
					fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref: info.defaultBranch || 'main',
					remoteRef,
					delete: true,
					...(input.expectedOid
						? {
								onPrePush({ remoteRef: liveRef }) {
									if (liveRef.oid === input.expectedOid) return true
									deletionSkipped = true
									keptNewerCommits = liveRef.oid !== '0'.repeat(40)
									return false
								},
							}
						: {}),
					onAuth() {
						return auth
					},
				}),
		)
	} catch (error) {
		if (!deletionSkipped) throw error
	}
	return { keptNewerCommits }
}

type Publish = (input: {
	commit: string
	branch: string
	beforeFinalize: () => Promise<void>
}) => Promise<RepoExternalPublishResult>

async function refOid(input: { remote: string; token: string; ref: string }) {
	const refs = await listArtifactServerRefs({
		remote: input.remote,
		token: input.token,
		prefix: input.ref,
	})
	return refs.find((entry) => entry.ref === input.ref)?.oid ?? null
}

/** Stage, validate, and publish a package merge candidate against the reviewed refs. */
export async function runPackageMergeEngine(input: {
	env: Env
	request: PackageMergeEngineInput
	publish: Publish
}): Promise<PackageMergeRequestResult> {
	const request = input.request
	const source = await getEntitySourceById(input.env.APP_DB, request.sourceId)
	if (
		!source ||
		source.entity_kind !== 'package' ||
		source.entity_id !== request.packageId ||
		source.user_id !== request.ownerUserId
	) {
		throw new McpCallerError('Package merge source was not found.')
	}
	const savedPackage = await getSavedPackageById(input.env.APP_DB, {
		userId: request.ownerUserId as OwnerId,
		packageId: request.packageId,
	})
	if (!savedPackage)
		throw new McpCallerError('Package merge request was not found.')
	const repo = await withDeadline(
		{
			label: 'artifacts.source_repo',
			timeoutMs: outboundTimeoutMs.artifacts,
		},
		() => resolveArtifactSourceRepo(input.env, source.repo_id),
	)
	const info = await withDeadline(
		{ label: 'artifacts.info', timeoutMs: outboundTimeoutMs.artifacts },
		() => repo.info(),
	)
	if (!info?.remote) throw new Error('Package Git remote is unavailable.')
	const token = (
		await withDeadline(
			{
				label: 'artifacts.create_token',
				timeoutMs: outboundTimeoutMs.artifacts,
			},
			() => repo.createToken('write', 3600),
		)
	).plaintext
	const defaultBranch = info.defaultBranch || request.defaultBranch
	const hiddenBranch = `kody/merge/${request.requestId}`
	const mainRef = `refs/heads/${defaultBranch}`
	const topicRef = `refs/heads/${request.branch}`
	const hiddenRef = `refs/heads/${hiddenBranch}`
	let currentBaseCommit = await refOid({
		remote: info.remote,
		token,
		ref: mainRef,
	})
	let candidateCommit = await refOid({
		remote: info.remote,
		token,
		ref: hiddenRef,
	})
	if (
		savedPackage.lockedAt &&
		source.published_commit !== null &&
		currentBaseCommit !== source.published_commit &&
		currentBaseCommit !== candidateCommit
	) {
		return {
			status: 'main_not_published',
			current_base_commit: currentBaseCommit,
			published_commit: source.published_commit ?? null,
		}
	}
	if (savedPackage.lockedAt && request.via === 'agent') {
		return { status: 'owner_must_merge', request_url: request.requestUrl }
	}
	let currentBranchCommit = await refOid({
		remote: info.remote,
		token,
		ref: topicRef,
	})

	// Reconcile when a prior merge attempt already landed the requested commit
	// on the default branch and sealed publication, so retries do not republish
	// or time out again. When matching a hidden candidate commit, verify that
	// the landed commit actually contains request.expectedHeadCommit so a
	// refreshed merge for a newer topic head rebuilds instead of reconciling
	// old work, while a retry with the refreshed base still reconciles.
	const headMatchesBase =
		currentBaseCommit !== null &&
		currentBaseCommit === request.expectedHeadCommit
	const candidateContainsHead =
		currentBaseCommit !== null &&
		currentBaseCommit === candidateCommit &&
		(headMatchesBase ||
			(
				await checkSourceRepoCommitAncestry({
					env: input.env,
					repoId: source.repo_id,
					ancestor: request.expectedHeadCommit,
					descendant: currentBaseCommit,
				})
			).isAncestor === true)
	if (
		currentBaseCommit !== null &&
		source.published_commit === currentBaseCommit &&
		(headMatchesBase || candidateContainsHead) &&
		(await publishedPublishChecksAreCurrent({
			env: input.env,
			sourceId: source.id,
			publishedCommit: currentBaseCommit,
			publishedAttempt: source.published_attempt ?? 0,
		}))
	) {
		const requestResolved = await resolvePackageMergeRequest(input.env.APP_DB, {
			id: request.requestId,
			packageId: request.packageId,
			ownerUserId: request.ownerUserId,
			status: 'merged',
			resolvedByUserId: request.mergerUserId,
			mergedCommit: currentBaseCommit,
			...(request.expectedBaseCommit !== currentBaseCommit
				? { baseCommit: request.expectedBaseCommit }
				: {}),
		})
		if (!requestResolved) {
			throw new Error(
				'Merge request could not be resolved after publishing; its topic branch was kept.',
			)
		}
		let branchKeptNewerCommits =
			currentBranchCommit !== null &&
			currentBranchCommit !== request.expectedHeadCommit
		if (currentBranchCommit === request.expectedHeadCommit) {
			try {
				const cleanup = await deletePackageSourceBranch({
					env: input.env,
					sourceId: request.sourceId,
					ownerUserId: request.ownerUserId,
					branch: request.branch,
					expectedOid: request.expectedHeadCommit,
				})
				branchKeptNewerCommits = cleanup.keptNewerCommits
			} catch (error) {
				reportHandledError('merge-request-branch-cleanup', error)
				try {
					const liveBranchCommit = await refOid({
						remote: info.remote,
						token,
						ref: topicRef,
					})
					if (
						liveBranchCommit &&
						liveBranchCommit !== request.expectedHeadCommit
					) {
						branchKeptNewerCommits = true
					}
				} catch (lookupError) {
					reportHandledError('merge-request-branch-cleanup', lookupError)
				}
			}
		}
		if (candidateCommit) {
			try {
				await deletePackageSourceBranch({
					env: input.env,
					sourceId: request.sourceId,
					ownerUserId: request.ownerUserId,
					branch: hiddenBranch,
				})
			} catch (error) {
				reportHandledError('merge-request-candidate-cleanup', error)
			}
		}
		return {
			status: 'merged',
			merged_commit: currentBaseCommit,
			published_commit: currentBaseCommit,
			...(branchKeptNewerCommits
				? { branch_kept_newer_commits: true as const }
				: {}),
		}
	}

	if (
		!candidateCommit &&
		(currentBaseCommit !== request.expectedBaseCommit ||
			currentBranchCommit !== request.expectedHeadCommit)
	) {
		return {
			status: 'stale',
			current_branch_commit: currentBranchCommit,
			current_base_commit: currentBaseCommit,
		}
	}
	if (
		candidateCommit &&
		currentBaseCommit === request.expectedBaseCommit &&
		currentBranchCommit !== request.expectedHeadCommit
	) {
		return {
			status: 'stale',
			current_branch_commit: currentBranchCommit,
			current_base_commit: currentBaseCommit,
		}
	}
	if (
		candidateCommit &&
		currentBaseCommit !== request.expectedBaseCommit &&
		(currentBaseCommit !== candidateCommit || !candidateContainsHead)
	) {
		return {
			status: 'stale',
			current_branch_commit: currentBranchCommit,
			current_base_commit: currentBaseCommit,
		}
	}
	if (!candidateCommit && !currentBaseCommit) {
		return {
			status: 'stale',
			current_branch_commit: currentBranchCommit,
			current_base_commit: null,
		}
	}
	if (candidateCommit && currentBaseCommit === request.expectedBaseCommit) {
		await deletePackageSourceBranch({
			env: input.env,
			sourceId: request.sourceId,
			ownerUserId: request.ownerUserId,
			branch: hiddenBranch,
		})
		candidateCommit = null
	}

	const workspace = createEphemeralGitWorkspace()
	const fs = workspace.fs as RawGitPushInput['fs']
	const { git, http } = await loadIsomorphicGit()
	const auth = buildArtifactsGitAuth({ token })
	const remoteUrl = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token,
	})
	await withDeadline(
		{ label: 'git.clone', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.clone({
				fs,
				http,
				dir: workspace.dir,
				url: remoteUrl,
				ref: defaultBranch,
				singleBranch: true,
				noCheckout: true,
				onAuth() {
					return auth
				},
			}),
	)

	if (candidateCommit) {
		await withDeadline(
			{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.fetch({
					fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref: hiddenBranch,
					onAuth() {
						return auth
					},
				}),
		)
	} else {
		await withDeadline(
			{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.fetch({
					fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref: request.branch,
					onAuth() {
						return auth
					},
				}),
		)
		const latestBaseCommit = await refOid({
			remote: info.remote,
			token,
			ref: mainRef,
		})
		currentBranchCommit = await refOid({
			remote: info.remote,
			token,
			ref: topicRef,
		})
		currentBaseCommit = latestBaseCommit
		if (
			currentBaseCommit !== request.expectedBaseCommit ||
			currentBranchCommit !== request.expectedHeadCommit
		) {
			return {
				status: 'stale',
				current_branch_commit: currentBranchCommit,
				current_base_commit: currentBaseCommit,
			}
		}
		try {
			const candidate = await createPackageMergeCandidate({
				git,
				fs,
				dir: workspace.dir,
				defaultBranch,
				baseCommit: request.expectedBaseCommit,
				branch: request.branch,
				headCommit: request.expectedHeadCommit,
				requestId: request.requestId,
				title: request.title,
				author: {
					name: request.mergerName,
					email: request.mergerEmail,
				},
			})
			candidateCommit = candidate.commit
		} catch (error) {
			if (
				error instanceof Error &&
				isRepoSessionRebaseStoppedMessage(error.message)
			) {
				return { status: 'conflict' }
			}
			throw error
		}
		await withDeadline(
			{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
			() =>
				git.push({
					fs,
					http,
					dir: workspace.dir,
					remote: 'origin',
					ref: hiddenBranch,
					onAuth() {
						return auth
					},
				}),
		)
		const confirmedCandidate = await refOid({
			remote: info.remote,
			token,
			ref: hiddenRef,
		})
		if (confirmedCandidate !== candidateCommit) {
			throw new Error('Package merge candidate ref was not confirmed.')
		}
	}

	if (!candidateCommit) throw new Error('Package merge candidate is missing.')
	await git.writeRef({
		fs,
		dir: workspace.dir,
		ref: `refs/heads/${hiddenBranch}`,
		value: candidateCommit,
		force: true,
	})
	if (currentBranchCommit) {
		await git.writeRef({
			fs,
			dir: workspace.dir,
			ref: topicRef,
			value: currentBranchCommit,
			force: true,
		})
	}
	const files: Record<string, string> = {}
	for (const filepath of await git.listFiles({
		fs,
		dir: workspace.dir,
		ref: candidateCommit,
	})) {
		const { blob } = await git.readBlob({
			fs,
			dir: workspace.dir,
			oid: candidateCommit,
			filepath,
		})
		files[filepath] = new TextDecoder().decode(blob)
	}
	const credentialChanges = await diffCredentialNeedsForPublish({
		env: input.env,
		source: source as EntitySourceRow,
		pendingCommit: candidateCommit,
		files,
	})
	if (credentialChanges && request.via === 'agent') {
		return { status: 'owner_must_merge', request_url: request.requestUrl }
	}
	if (
		credentialChanges &&
		request.via === 'website' &&
		!request.credentialNeedsApproved
	) {
		return {
			status: 'credential_needs_approval',
			changes: credentialChanges,
		}
	}

	await notePackageAppPublishRequester({
		db: input.env.APP_DB,
		scope: {
			packageId: request.packageId,
			orgId: request.ownerUserId as OwnerId,
		},
		personId: request.mergerUserId,
		commit: candidateCommit,
	})
	const beforeFinalize = async () => {
		currentBaseCommit = await refOid({
			remote: info.remote,
			token,
			ref: mainRef,
		})
		if (currentBaseCommit === candidateCommit) return
		if (currentBaseCommit !== request.expectedBaseCommit) {
			throw new PackageMergeMainMovedError(currentBaseCommit)
		}
		try {
			await withDeadline(
				{ label: 'git.push', timeoutMs: outboundTimeoutMs.git },
				() =>
					git.push({
						fs,
						http,
						dir: workspace.dir,
						remote: 'origin',
						ref: hiddenBranch,
						remoteRef: defaultBranch,
						onAuth() {
							return auth
						},
					}),
			)
		} catch (error) {
			currentBaseCommit = await refOid({
				remote: info.remote,
				token,
				ref: mainRef,
			})
			if (currentBaseCommit === candidateCommit) return
			if (currentBaseCommit !== request.expectedBaseCommit) {
				throw new PackageMergeMainMovedError(currentBaseCommit)
			}
			throw error
		}
		currentBaseCommit = await refOid({
			remote: info.remote,
			token,
			ref: mainRef,
		})
		if (currentBaseCommit !== candidateCommit) {
			throw new PackageMergeMainMovedError(currentBaseCommit)
		}
	}

	// Keep the candidate once main holds it: a locked retry recovers from it.
	const discardCandidate = async () => {
		try {
			const mainCommit = await refOid({
				remote: info.remote,
				token,
				ref: mainRef,
			})
			if (mainCommit === candidateCommit) return
			await deletePackageSourceBranch({
				env: input.env,
				sourceId: request.sourceId,
				ownerUserId: request.ownerUserId,
				branch: hiddenBranch,
			})
		} catch (error) {
			reportHandledError('merge-request-candidate-cleanup', error)
		}
	}

	let publishResult: RepoExternalPublishResult
	try {
		publishResult = await input.publish({
			commit: candidateCommit,
			branch: hiddenBranch,
			beforeFinalize,
		})
	} catch (error) {
		currentBaseCommit = await refOid({
			remote: info.remote,
			token,
			ref: mainRef,
		})
		if (currentBaseCommit === candidateCommit) {
			return { status: 'finish_publishing', merged_commit: candidateCommit }
		}
		if (error instanceof PackageMergeMainMovedError) {
			return { status: 'main_moved', current_base_commit: currentBaseCommit }
		}
		reportHandledError('merge-request-publish', error)
		await discardCandidate()
		throw new PackageMergePublishFailedError(publishFailureReason(error))
	}
	if (publishResult.status === 'checks_failed') {
		await discardCandidate()
		return {
			status: 'checks_failed',
			checks: {
				run_id: publishResult.run_id,
				failed_checks: publishResult.failed_checks.map((check) => ({
					kind: check.kind,
					message: check.message,
				})),
				manifest_name: publishResult.manifest?.name ?? null,
			},
		}
	}
	if (
		publishResult.status !== 'published' &&
		publishResult.status !== 'already_published'
	) {
		if (publishResult.status === 'not_fast_forward') {
			currentBaseCommit = await refOid({
				remote: info.remote,
				token,
				ref: mainRef,
			})
			return { status: 'main_moved', current_base_commit: currentBaseCommit }
		}
		await discardCandidate()
		if (publishResult.status === 'approval_required') {
			return {
				status: 'credential_needs_approval',
				changes: publishResult.approval.changes,
			}
		}
		throw new PackageMergePublishFailedError(
			publishFailureReason(publishResult.message),
		)
	}

	const requestResolved = await resolvePackageMergeRequest(input.env.APP_DB, {
		id: request.requestId,
		packageId: request.packageId,
		ownerUserId: request.ownerUserId,
		status: 'merged',
		resolvedByUserId: request.mergerUserId,
		mergedCommit: candidateCommit,
		...(request.expectedBaseCommit !== candidateCommit
			? { baseCommit: request.expectedBaseCommit }
			: {}),
	})
	if (!requestResolved) {
		throw new Error(
			'Merge request could not be resolved after publishing; its topic branch was kept.',
		)
	}

	let branchKeptNewerCommits = false
	let branchDeletionSkipped = false
	try {
		await git.push({
			fs,
			http,
			dir: workspace.dir,
			remote: 'origin',
			ref: request.branch,
			remoteRef: topicRef,
			delete: true,
			onPrePush({ remoteRef }) {
				if (remoteRef.oid === request.expectedHeadCommit) return true
				branchDeletionSkipped = true
				branchKeptNewerCommits = remoteRef.oid !== '0'.repeat(40)
				return false
			},
			onAuth() {
				return auth
			},
		})
	} catch (error) {
		reportHandledError('merge-request-branch-cleanup', error)
		if (!branchDeletionSkipped) {
			try {
				const currentBranchCommit = await refOid({
					remote: info.remote,
					token,
					ref: topicRef,
				})
				if (
					currentBranchCommit &&
					currentBranchCommit !== request.expectedHeadCommit
				) {
					branchKeptNewerCommits = true
				}
			} catch (lookupError) {
				reportHandledError('merge-request-branch-cleanup', lookupError)
			}
		}
	}
	await git.push({
		fs,
		http,
		dir: workspace.dir,
		remote: 'origin',
		ref: hiddenBranch,
		delete: true,
		onAuth() {
			return auth
		},
	})
	return {
		status: 'merged',
		merged_commit: candidateCommit,
		published_commit: publishResult.published_commit ?? candidateCommit,
		...(branchKeptNewerCommits
			? { branch_kept_newer_commits: true as const }
			: {}),
	}
}

function publishFailureReason(error: unknown) {
	// TypeErrors (like URL parse failures) are internal faults, not reasons.
	if (error instanceof TypeError) return 'an internal error stopped publishing.'
	const message = (
		error instanceof Error ? error.message : String(error ?? '')
	).trim()
	if (!message) return 'publishing failed.'
	return /[.!?]$/.test(message) ? message : `${message}.`
}
