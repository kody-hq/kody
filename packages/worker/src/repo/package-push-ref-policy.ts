export type PackagePushRefRefusal = {
	reason: string
	guidance: string
}

const protectedDefaultBranchGuidance =
	'`main` is protected on this package. Push to a branch instead, for example: git push origin HEAD:agent/<short-description>'

export function decidePackagePushRef(input: {
	ref: string
	defaultBranch: string
	mainProtected: boolean
}): PackagePushRefRefusal | null {
	if (!input.ref.startsWith('refs/heads/')) {
		return { reason: 'only branches can be pushed', guidance: '' }
	}
	const branch = input.ref.slice('refs/heads/'.length)
	if (branch.startsWith('kody/')) {
		return { reason: 'kody/ is reserved for Kody', guidance: '' }
	}
	if (branch.startsWith('sessions/')) {
		return { reason: 'sessions/ is reserved for Kody', guidance: '' }
	}
	if (branch === 'kody-published') {
		return { reason: 'kody-published is reserved for Kody', guidance: '' }
	}
	if (branch === 'kody-source-repair') {
		return { reason: 'kody-source-repair is reserved for Kody', guidance: '' }
	}
	if (input.mainProtected && branch === input.defaultBranch) {
		return {
			reason: 'main is protected',
			guidance: protectedDefaultBranchGuidance,
		}
	}
	return null
}
