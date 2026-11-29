import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { readArtifactFileAtCommit } from '#worker/repo/artifact-file.ts'
import { plainRepoPackageShapedNotice } from '#worker/repo/user-repos.ts'

export const isPlainRepoPackageShapedAtCommit = Effect.fn(
	'plain-repo-package-shaped.isPlainRepoPackageShapedAtCommit',
)(function* (input: { env: Env; repoId: string; commit: string | null }) {
	const { commit } = input
	if (!commit) return false
	const bytes = yield* legacy('readArtifactFileAtCommit', () =>
		readArtifactFileAtCommit({
			env: input.env,
			repoId: input.repoId,
			commit,
			filePath: 'package.json',
		}),
	)
	return bytes != null
})

export function buildPlainRepoPackageShapedFields(input: {
	packageShaped: boolean
}) {
	if (!input.packageShaped) {
		return {
			package_shaped: false as const,
			activated: false as const,
			notice: null,
		}
	}
	return {
		package_shaped: true as const,
		activated: false as const,
		notice: plainRepoPackageShapedNotice,
	}
}
