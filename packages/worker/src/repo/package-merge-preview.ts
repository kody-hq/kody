import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import { bytesToSnapshotString } from '#universal/package-file-media.ts'
import {
	buildArtifactsGitAuth,
	buildAuthenticatedArtifactsRemote,
	resolveArtifactSourceRepo,
} from './artifacts.ts'
import { createEphemeralGitWorkspace } from './ephemeral-git-workspace.ts'
import {
	loadIsomorphicGit,
	type IsomorphicGit,
} from '#worker/isomorphic-git-load.ts'
import { createPackageMergeCandidate } from './package-merge-git.ts'
import { isRepoSessionRebaseStoppedMessage } from './repo-session-caller-error.ts'

type RawGitPushInput = Parameters<IsomorphicGit['git']['push']>[0]

export async function readPackageMergeCandidateTree(input: {
	env: Env
	repoId: string
	defaultBranch: string
	baseCommit: string
	branch: string
	headCommit: string
	requestId: string
	title: string
}): Promise<Record<string, string> | null> {
	const repo = await withDeadline(
		{
			label: 'artifacts.source_repo',
			timeoutMs: outboundTimeoutMs.artifacts,
		},
		() => resolveArtifactSourceRepo(input.env, input.repoId),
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
			() => repo.createToken('read', 300),
		)
	).plaintext
	const remoteUrl = buildAuthenticatedArtifactsRemote({
		remote: info.remote,
		token,
	})
	const auth = buildArtifactsGitAuth({ token })
	const { git, http } = await loadIsomorphicGit()
	const workspace = createEphemeralGitWorkspace()
	const fs = workspace.fs as RawGitPushInput['fs']
	const dir = workspace.dir
	await withDeadline(
		{ label: 'git.clone', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.clone({
				fs,
				http,
				dir,
				url: remoteUrl,
				ref: info.defaultBranch || input.defaultBranch,
				singleBranch: true,
				noCheckout: true,
				onAuth() {
					return auth
				},
			}),
	)
	await withDeadline(
		{ label: 'git.fetch', timeoutMs: outboundTimeoutMs.git },
		() =>
			git.fetch({
				fs,
				http,
				dir,
				remote: 'origin',
				ref: input.branch,
				onAuth() {
					return auth
				},
			}),
	)

	let candidateCommit: string
	try {
		const candidate = await createPackageMergeCandidate({
			git,
			fs,
			dir,
			defaultBranch: info.defaultBranch || input.defaultBranch,
			baseCommit: input.baseCommit,
			branch: input.branch,
			headCommit: input.headCommit,
			requestId: input.requestId,
			title: input.title,
			author: { name: 'Kody Review', email: 'package-review@local.invalid' },
		})
		candidateCommit = candidate.commit
	} catch (error) {
		if (
			error instanceof Error &&
			isRepoSessionRebaseStoppedMessage(error.message)
		) {
			return null
		}
		throw error
	}

	const files: Record<string, string> = {}
	for (const filepath of await git.listFiles({
		fs,
		dir,
		ref: candidateCommit,
	})) {
		const { blob } = await git.readBlob({
			fs,
			dir,
			oid: candidateCommit,
			filepath,
		})
		files[filepath] = bytesToSnapshotString(blob, filepath)
	}
	return files
}
