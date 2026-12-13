import type { ReleaseBump } from './client-release-intent.ts'

export const cliPackageName = '@kodycodes/cli'
export const cliBaselineVersion = '1.26.3'
export const cliBaselineTag = `cli-v${cliBaselineVersion}`

function nextVersion(current: string, bump: ReleaseBump): string {
	const parts = current.split('.').map((part) => Number(part))
	if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) {
		throw new Error(`Invalid CLI version "${current}".`)
	}
	const [major, minor, patch] = parts as [number, number, number]
	switch (bump) {
		case 'major':
			return `${major + 1}.0.0`
		case 'minor':
			return `${major}.${minor + 1}.0`
		case 'patch':
			return `${major}.${minor}.${patch + 1}`
		default: {
			const never: never = bump
			return never
		}
	}
}

/** Choose the largest requested bump, or a patch for a required runtime. */
export function planNpmRelease(input: {
	currentVersion: string
	intents: ReadonlyArray<{ bump: ReleaseBump }>
	requiredByCli?: boolean
}): { version: string } | null {
	const bump =
		(['major', 'minor', 'patch'] as const).find((candidate) =>
			input.intents.some(({ bump }) => bump === candidate),
		) ?? (input.requiredByCli ? 'patch' : undefined)
	return bump ? { version: nextVersion(input.currentVersion, bump) } : null
}

function compareVersions(a: string, b: string): number {
	const left = a.split('.').map(Number)
	const right = b.split('.').map(Number)
	for (let index = 0; index < 3; index++) {
		const diff = (left[index] ?? 0) - (right[index] ?? 0)
		if (diff !== 0) return diff
	}
	return 0
}

export type PublishedCliVersion = {
	name: string
	version: string
	gitHead: string | null
}

export function pickCliReleaseVersion({
	candidate,
	gitHead,
	published,
	isAncestor,
}: {
	candidate: string
	gitHead: string
	published: Array<PublishedCliVersion>
	isAncestor: (commit: string) => boolean
}): { version: string } | { rebaseFrom: string } {
	const conflicts = published.filter(
		(entry) => entry.version === candidate && entry.gitHead !== gitHead,
	)
	if (conflicts.length === 0) return { version: candidate }
	for (const entry of conflicts) {
		if (!entry.gitHead || !isAncestor(entry.gitHead)) {
			throw new Error(
				`${entry.name}@${candidate} is already published from gitHead ${entry.gitHead ?? '(missing)'}, not ${gitHead} or a known ancestor.`,
			)
		}
	}

	const occupied = published.filter(
		(entry) => compareVersions(entry.version, candidate) > 0,
	)
	let resume: string | undefined
	let highest = candidate
	for (const entry of occupied) {
		if (compareVersions(entry.version, highest) > 0) highest = entry.version
		if (
			entry.gitHead === gitHead &&
			(!resume || compareVersions(entry.version, resume) > 0) &&
			occupied.every(
				(other) => other.version !== entry.version || other.gitHead === gitHead,
			)
		) {
			resume = entry.version
		}
	}
	return resume ? { version: resume } : { rebaseFrom: highest }
}

/**
 * Use the npm release's version and gitHead when present. Fall back to the
 * supplied Git tag only if there is no npm release.
 */
export function pickReleaseBase(input: {
	tag: { name: string; version: string }
	published: { version: string; gitHead: string | null } | null
}): { ref: string; version: string } {
	const { tag, published } = input
	if (!published) {
		return { ref: tag.name, version: tag.version }
	}
	if (!published.gitHead) {
		throw new Error(
			`${cliPackageName}@${published.version} is on npm without a gitHead.`,
		)
	}
	return { ref: published.gitHead, version: published.version }
}
