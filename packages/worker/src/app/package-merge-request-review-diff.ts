import { buildPublishCommitDiff } from '#app/package-publish-diff.ts'
import { readArtifactTreeAtCommit } from '#worker/repo/artifact-file.ts'
import { readPackageMergeCandidateTree } from '#worker/repo/package-merge-preview.ts'
import { getErrorCauseChain } from '@kody-internal/shared/error-message.ts'

const missingStoredCommitsNote =
	'The stored commits are unavailable, so this page has no diff.'

function isMissingStoredCommit(error: unknown) {
	return getErrorCauseChain(error).some(
		(cause) =>
			cause instanceof Error &&
			(('code' in cause &&
				typeof cause.code === 'string' &&
				['NotFoundError', 'ResolveTreeError'].includes(cause.code)) ||
				/(commit|object).*(not found|missing)|not found.*(commit|object)|404/i.test(
					cause.message,
				)),
	)
}

export async function loadPackageMergeRequestReviewDiff(input: {
	env: Env
	repoId: string | null
	status: 'open' | 'merged' | 'rejected' | 'closed'
	baseCommit: string
	headCommit: string
	mergedCommit: string | null
	publishedCommit: string | null
	currentBaseCommit: string
	branch: string
	requestId: string
	title: string
}) {
	if (input.status !== 'open') {
		const resolvedCommit =
			input.status === 'merged'
				? (input.mergedCommit ?? input.headCommit)
				: input.headCommit
		if (!input.repoId || !input.baseCommit || !resolvedCommit) {
			return {
				diff: { files: [], omittedCount: 0 },
				diffAvailable: false,
				diffUnavailableNote: missingStoredCommitsNote,
			}
		}
		try {
			const [before, after] = await Promise.all([
				readArtifactTreeAtCommit({
					env: input.env,
					repoId: input.repoId,
					commit: input.baseCommit,
				}),
				readArtifactTreeAtCommit({
					env: input.env,
					repoId: input.repoId,
					commit: resolvedCommit,
				}),
			])
			if (!before || !after) {
				return {
					diff: { files: [], omittedCount: 0 },
					diffAvailable: false,
					diffUnavailableNote: missingStoredCommitsNote,
				}
			}
			return {
				diff: await buildPublishCommitDiff(before, after),
				diffAvailable: true,
			}
		} catch (error) {
			if (!isMissingStoredCommit(error)) throw error
			return {
				diff: { files: [], omittedCount: 0 },
				diffAvailable: false,
				diffUnavailableNote: missingStoredCommitsNote,
			}
		}
	}

	let publishedFiles: Record<string, string> | null = input.publishedCommit
		? null
		: {}
	let candidateFiles: Record<string, string> | null = null
	if (input.repoId && input.publishedCommit) {
		publishedFiles = await readArtifactTreeAtCommit({
			env: input.env,
			repoId: input.repoId,
			commit: input.publishedCommit,
		})
	}
	if (input.repoId) {
		candidateFiles = await readPackageMergeCandidateTree({
			env: input.env,
			repoId: input.repoId,
			defaultBranch: 'main',
			baseCommit: input.currentBaseCommit,
			branch: input.branch,
			headCommit: input.headCommit,
			requestId: input.requestId,
			title: input.title,
		})
	}
	const diffAvailable = publishedFiles !== null && candidateFiles !== null
	if (publishedFiles === null || candidateFiles === null) {
		return {
			diff: { files: [], omittedCount: 0 },
			diffAvailable: false,
		}
	}
	return {
		diff: await buildPublishCommitDiff(publishedFiles, candidateFiles),
		diffAvailable,
	}
}
