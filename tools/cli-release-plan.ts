export const cliPackageName = '@kodycodes/cli'
export const cliBaselineVersion = '1.26.3'
export const cliBaselineTag = `cli-v${cliBaselineVersion}`

const releasableTypes = new Set(['feat', 'fix', 'perf', 'revert'])

type ReleaseBump = 'major' | 'minor' | 'patch' | 'none'

export type ReleaseCommit = {
	subject: string
	body: string
	touchesCli: boolean
	touchesClientInputs: boolean
}

const conventional =
	/^(?<type>feat|fix|perf|revert|chore|docs|ci|test|build|style|refactor)(?:\([^)]+\))?(?<breaking>!)?:/

function bumpForCommit(commit: ReleaseCommit): ReleaseBump {
	const match = conventional.exec(commit.subject.trim())
	if (!match?.groups?.type) {
		// Squash-merge subjects often copy the PR title and omit feat/fix
		// (#4363). Conventional types still choose the bump; a prose subject
		// that touches packages/cli still publishes a patch.
		return commit.touchesCli ? 'patch' : 'none'
	}
	const breaking =
		match.groups.breaking === '!' ||
		/^BREAKING CHANGE:/m.test(commit.body) ||
		/\nBREAKING CHANGE:/m.test(`\n${commit.body}`)
	if (breaking && releasableTypes.has(match.groups.type)) return 'major'
	if (
		breaking &&
		(match.groups.type === 'feat' || match.groups.type === 'fix')
	) {
		return 'major'
	}
	if (breaking) return 'major'
	// docs / chore / ci / test / build / style / refactor: patch when they
	// touch published CLI paths so help and other CLI-facing source still
	// publishes (#3975). README-only edits do not set touchesCli (#4607).
	// feat stays minor; fix / perf / revert stay patch via releasableTypes.
	if (!releasableTypes.has(match.groups.type)) {
		return commit.touchesCli ? 'patch' : 'none'
	}
	if (match.groups.type === 'feat') return 'minor'
	return 'patch'
}

function rank(bump: ReleaseBump): number {
	switch (bump) {
		case 'none':
			return 0
		case 'patch':
			return 1
		case 'minor':
			return 2
		case 'major':
			return 3
		default: {
			const never: never = bump
			return never
		}
	}
}

function highestBump(bumps: Array<ReleaseBump>): ReleaseBump {
	return bumps.reduce<ReleaseBump>(
		(current, next) => (rank(next) > rank(current) ? next : current),
		'none',
	)
}

function nextVersion(current: string, bump: ReleaseBump): string | null {
	if (bump === 'none') return null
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

/**
 * Paths that should start a CLI release. npm still
 * includes the root README in the tarball, but a README-only docs edit
 * must not patch-bump or publish (#4607).
 */
export function cliPathAffectsPublishedPackage(
	path: string,
	bundleInputs?: ReadonlySet<string>,
): boolean {
	// `kody dev` installs @kodycodes/dev-runtime at the CLI's own version.
	if (path.startsWith('packages/dev-runtime/')) return true
	if (bundleInputs?.has(path)) return true
	return path.startsWith('packages/cli/') && path !== 'packages/cli/README.md'
}

/**
 * Publish when a commit touches the CLI (`feat` → minor; `fix` / `perf` /
 * `revert` → patch; `docs` / `chore` / `ci` / `test` / `build` / `style` /
 * `refactor` → patch per #3975; a subject without a conventional prefix →
 * patch per #4363), or when the generated route table changed (spec/shared
 * input) even if those commits are not `feat`/`fix`. Commits that do not
 * touch published CLI paths (and do not change the generated client) do
 * not publish. Callers set `touchesCli` from `cliPathAffectsPublishedPackage`.
 */
export function planCliRelease(input: {
	currentVersion: string
	generatedClientChanged: boolean
	commits: Array<ReleaseCommit>
}): { version: string } | null {
	const bumps: Array<ReleaseBump> = []
	for (const commit of input.commits) {
		const bump = bumpForCommit(commit)
		if (bump === 'none') continue
		if (commit.touchesCli) bumps.push(bump)
		else if (input.generatedClientChanged && commit.touchesClientInputs) {
			bumps.push(bump)
		}
	}
	let bump = highestBump(bumps)
	if (
		bump === 'none' &&
		input.generatedClientChanged &&
		input.commits.some(
			(commit) => commit.touchesClientInputs || commit.touchesCli,
		)
	) {
		bump = 'patch'
	}
	const version = nextVersion(input.currentVersion, bump)
	return version ? { version } : null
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
 * Where the next release counts from. npm is the record of what shipped: a
 * publish whose tag push failed leaves npm ahead of the tags, so count from
 * the published commit instead of planning a version npm already has.
 */
export function pickReleaseBase(input: {
	tag: { name: string; version: string }
	published: { version: string; gitHead: string | null } | null
}): { ref: string; version: string } {
	const { tag, published } = input
	if (!published || compareVersions(published.version, tag.version) <= 0) {
		return { ref: tag.name, version: tag.version }
	}
	if (!published.gitHead) {
		throw new Error(
			`${cliPackageName}@${published.version} is on npm without a gitHead and ahead of ${tag.name}; push tag cli-v${published.version} at the commit it was published from.`,
		)
	}
	return { ref: published.gitHead, version: published.version }
}
