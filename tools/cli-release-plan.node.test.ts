import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { collectCliBundleInputs } from './cli-bundle-inputs.ts'
import {
	cliBaselineVersion,
	cliPackageName,
	cliPathAffectsPublishedPackage,
	pickCliReleaseVersion,
	pickReleaseBase,
	planCliRelease,
	type ReleaseCommit,
} from './cli-release-plan.ts'
import {
	collectDevRuntimeEntryInputs,
	releasePackages,
	runtimeInput,
} from './publish-cli.ts'

test('the runtime planner and workflow include the shipped entry graph and build helpers', async () => {
	const inputs = await collectDevRuntimeEntryInputs()
	const workflow = readFileSync(
		new URL('../.github/workflows/publish-cli.yml', import.meta.url),
		'utf8',
	)
	const globs = [...workflow.matchAll(/^ {6}- '([^']+)'$/gm)].map(
		([, glob]) => glob!,
	)
	for (const path of [
		'tools/seed-sql.ts',
		'tools/mock-artifacts-git-server.ts',
		'tools/preview-seed-flag-allowlist.ts',
	]) {
		expect(inputs.has(path)).toBe(true)
		expect(runtimeInput(path, inputs)).toBe(true)
	}
	for (const path of [
		'tools/local-dev-migrations.ts',
		'tools/write-generated-config.ts',
		'tools/build-publish-builder.mjs',
	]) {
		expect(runtimeInput(path, inputs)).toBe(true)
		expect(globs).toContain(path)
	}
	expect(
		[...inputs].filter(
			(path) => !globs.some((glob) => posix.matchesGlob(path, glob)),
		),
	).toEqual([])
})

test('the release workflow watches shipped CLI inputs but the live publish builder cannot request a CLI release', async () => {
	const workflow = readFileSync(
		new URL('../.github/workflows/publish-cli.yml', import.meta.url),
		'utf8',
	)
	const globs = [...workflow.matchAll(/^ {6}- '([^']+)'$/gm)].map(
		([, glob]) => glob!,
	)
	const inputs = await collectCliBundleInputs()
	const schema = 'packages/worker/src/package-registry/types.ts'
	const builderEntry =
		'packages/worker/src/publish-offload/builder-workerd-entry.ts'
	const frozenBuilder = 'packages/cli/publish-builder-fallback/v3.bin'
	expect(inputs.has(schema)).toBe(false)
	expect(inputs.has(builderEntry)).toBe(false)
	expect(inputs.has('packages/worker/package.json')).toBe(false)
	expect(
		[...inputs].filter(
			(path) => !globs.some((glob) => posix.matchesGlob(path, glob)),
		),
	).toEqual([])
	expect(cliPathAffectsPublishedPackage(builderEntry, inputs)).toBe(false)
	expect(cliPathAffectsPublishedPackage(schema, inputs)).toBe(false)
	expect(cliPathAffectsPublishedPackage(frozenBuilder, inputs)).toBe(true)
	expect(globs.some((glob) => posix.matchesGlob(frozenBuilder, glob))).toBe(
		true,
	)
	expect(
		cliPathAffectsPublishedPackage(
			'packages/worker/src/index.node.test.ts',
			inputs,
		),
	).toBe(false)
})

const runtime = '@kodycodes/dev-runtime'
const version = '3.71.3'
const gitHead = 'release-commit'
const runtimePromotion = `npm dist-tag add ${runtime}@${version} latest`
const cliPromotion = `npm dist-tag add ${cliPackageName}@${version} latest`

function releaseFixture(options?: {
	staged?: Array<string>
	latest?: Array<string>
	failPublish?: string
	failReadiness?: string
	failPromotion?: string
	failPromotionTimes?: number
	/** The failing promotion call (1-based) that moves `latest` before it rejects. */
	failingPromotionMovesLatestOn?: number
	wrongHead?: string
	dryRun?: boolean
	runtimeVersion?: string
	cliOnly?: boolean
}) {
	const events: Array<string> = []
	let promotionFailuresRemaining =
		options?.failPromotionTimes ?? Number.POSITIVE_INFINITY
	let promotionFailures = 0
	const latest = new Set(options?.latest)
	const run = () =>
		releasePackages({
			releases: [
				...(options?.cliOnly
					? []
					: [{ name: runtime, version: options?.runtimeVersion ?? version }]),
				{ name: cliPackageName, version },
			],
			...(options?.runtimeVersion
				? { runtimeContractVersion: options.runtimeVersion }
				: {}),
			gitHead,
			dryRun: options?.dryRun ?? false,
			async sleep() {},
			readVersion(name, requested) {
				if (requested === 'latest' && latest.has(name)) {
					return { version, gitHead }
				}
				if (requested === version && options?.staged?.includes(name)) {
					return {
						version,
						gitHead: name === options.wrongHead ? 'other-commit' : gitHead,
					}
				}
				return null
			},
			async npm(args) {
				const command = `npm ${args.join(' ')}`
				events.push(command)
				if (args[0] === 'publish') {
					await Promise.resolve()
					if (args[2] === options?.failPublish) {
						throw new Error(`Publish failed: ${args[2]}`)
					}
					events.push(`Published ${args[2]}`)
				}
				if (
					args[0] === 'dist-tag' &&
					command === options?.failPromotion &&
					promotionFailuresRemaining > 0
				) {
					promotionFailuresRemaining -= 1
					promotionFailures += 1
					if (promotionFailures === options?.failingPromotionMovesLatestOn) {
						latest.add(args[2]!.slice(0, args[2]!.lastIndexOf('@')))
					}
					throw new Error('Promotion failed')
				}
			},
			async waitFor(name, requested) {
				await Promise.resolve()
				if (name === options?.failReadiness) throw new Error('Not ready')
				events.push(`Ready ${name}@${requested}`)
			},
			log(message) {
				if (options?.dryRun) events.push(message)
			},
		})
	return { events, run }
}

test('builds both packages, publishes to next in parallel, and waits to promote even without latest', async () => {
	const { events, run } = releaseFixture()
	await run()
	expect(events).toEqual([
		`npm run build -w ${runtime}`,
		`npm run build -w ${cliPackageName}`,
		`npm publish -w ${runtime} --tag next --provenance --access public`,
		`npm publish -w ${cliPackageName} --tag next --provenance --access public`,
		`Published ${runtime}`,
		`Published ${cliPackageName}`,
		`Ready ${runtime}@${version}`,
		`Ready ${cliPackageName}@${version}`,
		runtimePromotion,
		cliPromotion,
	])
})

test('a publish failure waits for the other publish to settle and does not promote', async () => {
	const { events, run } = releaseFixture({ failPublish: runtime })
	await expect(run()).rejects.toThrow(`Publish failed: ${runtime}`)
	expect(events).toContain(`Published ${cliPackageName}`)
	expect(events.some((event) => /^(Ready|npm dist-tag)/.test(event))).toBe(
		false,
	)
})

test('publishes independent versions and promotes the ready runtime contract first', async () => {
	const runtimeVersion = '3.99.0'
	const { events, run } = releaseFixture({ runtimeVersion })
	await run()
	expect(events.slice(-5)).toEqual([
		`Ready ${runtime}@${runtimeVersion}`,
		`Ready ${cliPackageName}@${version}`,
		`npm dist-tag add ${runtime}@${runtimeVersion} cli-v1`,
		`npm dist-tag add ${runtime}@${runtimeVersion} latest`,
		cliPromotion,
	])
})

test('a failed runtime contract promotion leaves both latest tags unchanged', async () => {
	const runtimeVersion = '3.99.0'
	const failPromotion = `npm dist-tag add ${runtime}@${runtimeVersion} cli-v1`
	const { events, run } = releaseFixture({ runtimeVersion, failPromotion })
	await expect(run()).rejects.toThrow('Promotion failed')
	expect(events.filter((event) => event.startsWith('npm dist-tag'))).toEqual([
		failPromotion,
		failPromotion,
		failPromotion,
	])
})

test('a CLI-only release can reuse an already published compatible runtime', async () => {
	const runtimeVersion = '3.99.0'
	const { events, run } = releaseFixture({ runtimeVersion, cliOnly: true })
	await run()
	expect(
		events.some((event) => event.startsWith(`npm publish -w ${runtime}`)),
	).toBe(false)
	expect(events.slice(-3)).toEqual([
		`Ready ${runtime}@${runtimeVersion}`,
		`npm dist-tag add ${runtime}@${runtimeVersion} cli-v1`,
		cliPromotion,
	])
})

test('a readiness failure does not promote either version', async () => {
	const { events, run } = releaseFixture({ failReadiness: cliPackageName })
	await expect(run()).rejects.toThrow('Not ready')
	expect(events.some((event) => event.startsWith('npm dist-tag'))).toBe(false)
})

test('resumes staged versions without building or publishing again', async () => {
	const { events, run } = releaseFixture({ staged: [runtime, cliPackageName] })
	await run()
	expect(events).toEqual([
		`Ready ${runtime}@${version}`,
		`Ready ${cliPackageName}@${version}`,
		runtimePromotion,
		cliPromotion,
	])
})

test('retries a transient promotion failure before succeeding', async () => {
	const { events, run } = releaseFixture({
		staged: [runtime, cliPackageName],
		failPromotion: runtimePromotion,
		failPromotionTimes: 1,
	})
	await run()
	expect(events.filter((event) => event.startsWith('npm '))).toEqual([
		runtimePromotion,
		runtimePromotion,
		cliPromotion,
	])
})

test('continues to the CLI when the final runtime promotion moves latest and then rejects', async () => {
	const { events, run } = releaseFixture({
		staged: [runtime, cliPackageName],
		failPromotion: runtimePromotion,
		failingPromotionMovesLatestOn: 3,
	})
	await run()
	expect(events.filter((event) => event.startsWith('npm '))).toEqual([
		runtimePromotion,
		runtimePromotion,
		runtimePromotion,
		cliPromotion,
	])
})

test('resumes after a promotion failure without moving runtime latest again', async () => {
	const staged = [runtime, cliPackageName]
	const first = releaseFixture({ staged, failPromotion: cliPromotion })
	await expect(first.run()).rejects.toThrow('Promotion failed')
	expect(first.events.filter((event) => event.startsWith('npm '))).toEqual([
		runtimePromotion,
		cliPromotion,
		cliPromotion,
		cliPromotion,
	])
	const rerun = releaseFixture({ staged, latest: [runtime] })
	await rerun.run()
	expect(rerun.events.filter((event) => event.startsWith('npm '))).toEqual([
		cliPromotion,
	])
})

test('does not write to npm when both latest tags already point at the version', async () => {
	const packages = [runtime, cliPackageName]
	const { events, run } = releaseFixture({ staged: packages, latest: packages })
	await run()
	expect(events.some((event) => event.startsWith('npm '))).toBe(false)
})

test('rejects a staged version from a different commit before writing to npm', async () => {
	const { events, run } = releaseFixture({
		staged: [cliPackageName],
		wrongHead: cliPackageName,
	})
	await expect(run()).rejects.toThrow(
		`${cliPackageName}@${version} is already published from gitHead other-commit, not ${gitHead}`,
	)
	expect(events).toEqual([])
})

test('dry run prints the npm write commands without executing them', async () => {
	const { events, run } = releaseFixture({ dryRun: true })
	await run()
	expect(events.filter((event) => event.startsWith('[dry-run] npm '))).toEqual([
		`[dry-run] npm run build -w ${runtime}`,
		`[dry-run] npm run build -w ${cliPackageName}`,
		`[dry-run] npm publish -w ${runtime} --tag next --provenance --access public`,
		`[dry-run] npm publish -w ${cliPackageName} --tag next --provenance --access public`,
		`[dry-run] ${runtimePromotion}`,
		`[dry-run] ${cliPromotion}`,
	])
	expect(events.some((event) => /^(Ready|npm )/.test(event))).toBe(false)
})

function commit(
	partial: Partial<ReleaseCommit> & { subject: string },
): ReleaseCommit {
	return {
		body: '',
		touchesCli: false,
		...partial,
	}
}

test('a newer commit keeps its bump but plans past the highest published version of either package', () => {
	const inputs = {
		generatedClientChanged: false,
		commits: [commit({ subject: 'feat(cli): improve help', touchesCli: true })],
	}
	const candidate = '3.71.0'
	expect(planCliRelease({ ...inputs, currentVersion: '3.70.2' })).toEqual({
		version: candidate,
	})
	const olderHead = 'superseded-commit'
	const choice = pickCliReleaseVersion({
		candidate,
		gitHead,
		isAncestor: (head) => head === olderHead,
		published: [
			{ name: runtime, version: '3.71.0', gitHead: olderHead },
			{ name: cliPackageName, version: '3.72.1', gitHead: olderHead },
		],
	})
	expect(choice).toEqual({ rebaseFrom: '3.72.1' })
	if ('rebaseFrom' in choice) {
		expect(
			planCliRelease({ ...inputs, currentVersion: choice.rebaseFrom }),
		).toEqual({
			version: '3.73.0',
		})
	}
})

test('a rerun resumes a version staged after replanning around an ancestor', () => {
	expect(
		pickCliReleaseVersion({
			candidate: version,
			gitHead,
			isAncestor: (head) => head === 'superseded-commit',
			published: [
				{ name: runtime, version, gitHead: 'superseded-commit' },
				{ name: cliPackageName, version: '3.71.4', gitHead },
			],
		}),
	).toEqual({ version: '3.71.4' })
})

test('resumes the planned version when already staged from the same commit', () => {
	expect(
		pickCliReleaseVersion({
			candidate: version,
			gitHead,
			isAncestor: () => false,
			published: [{ name: runtime, version, gitHead }],
		}),
	).toEqual({ version })
})

test('does not skip a collision from a commit that is not an ancestor', () => {
	expect(() =>
		pickCliReleaseVersion({
			candidate: version,
			gitHead,
			isAncestor: () => false,
			published: [{ name: runtime, version, gitHead: 'unrelated-commit' }],
		}),
	).toThrow(
		`${runtime}@${version} is already published from gitHead unrelated-commit`,
	)
})

test('fix and feat on the CLI bump patch and minor from 1.26.3', () => {
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [commit({ subject: 'fix(cli): retry login', touchesCli: true })],
		}),
	).toEqual({ version: '1.26.4' })
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({ subject: 'feat(cli): device token login', touchesCli: true }),
			],
		}),
	).toEqual({ version: '1.27.0' })
})

test('shared spec commits publish only when the generated client changes', () => {
	const commits = [
		commit({
			subject: 'feat(api): add a field',
		}),
	]
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits,
		}),
	).toBeNull()
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: true,
			commits,
		}),
	).toEqual({ version: '1.26.4' })
})

test('a worker feat can request a content comparison but never a CLI minor', () => {
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({
					subject: 'feat(worker): extend bundler',
					touchesBundleInputs: true,
				}),
			],
		}),
	).toEqual({ version: '1.26.4' })
})

test('the unpublished CLI README is not a publish-affecting path', () => {
	expect(cliPathAffectsPublishedPackage('packages/cli/README.md')).toBe(false)
	expect(cliPathAffectsPublishedPackage('packages/cli/src/cli.ts')).toBe(true)
	expect(cliPathAffectsPublishedPackage('packages/cli/skills/login.md')).toBe(
		true,
	)
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [commit({ subject: 'docs(cli): readme', touchesCli: false })],
		}),
	).toBeNull()
})

test('docs and other non-fix/feat types patch-bump when they touch the CLI', () => {
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({ subject: 'docs(cli): document a flag', touchesCli: true }),
			],
		}),
	).toEqual({ version: '1.26.4' })
	expect(
		planCliRelease({
			currentVersion: '1.27.7',
			generatedClientChanged: false,
			commits: [
				commit({ subject: 'chore(cli): format help', touchesCli: true }),
			],
		}),
	).toEqual({ version: '1.27.8' })
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({ subject: 'ci: tweak workflow', touchesCli: true }),
				commit({ subject: 'refactor(cli): rename a local', touchesCli: true }),
			],
		}),
	).toEqual({ version: '1.26.4' })
})

test('prose squash titles that touch the CLI still patch-bump', () => {
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({
					subject: 'Prefer local CLI execute over hosted MCP',
					touchesCli: true,
				}),
			],
		}),
	).toEqual({ version: '1.26.4' })
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({ subject: 'Prefer local CLI execute over hosted MCP' }),
			],
		}),
	).toBeNull()
})

test('unrelated commits and non-fix/feat types that skip the CLI do not publish', () => {
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({ subject: 'feat(worker): unrelated' }),
				commit({ subject: 'docs: guide only' }),
				commit({ subject: 'chore: format' }),
			],
		}),
	).toBeNull()
})

test('a generated-client change without a releasable commit is a patch', () => {
	expect(
		planCliRelease({
			currentVersion: '1.27.0',
			generatedClientChanged: true,
			commits: [
				commit({
					subject: 'refactor(api): rename a local',
				}),
			],
		}),
	).toEqual({ version: '1.27.1' })
})

test('breaking feat on the CLI is major', () => {
	expect(
		planCliRelease({
			currentVersion: cliBaselineVersion,
			generatedClientChanged: false,
			commits: [
				commit({
					subject: 'feat(cli)!: drop a flag',
					touchesCli: true,
				}),
			],
		}),
	).toEqual({ version: '2.0.0' })
})

test('release base counts from npm when a publish left npm ahead of the tags', () => {
	const tag = { name: 'cli-v3.27.1', version: '3.27.1' }
	expect(pickReleaseBase({ tag, published: null })).toEqual({
		ref: 'cli-v3.27.1',
		version: '3.27.1',
	})
	expect(
		pickReleaseBase({
			tag,
			published: { version: '3.27.1', gitHead: 'abc' },
		}),
	).toEqual({ ref: 'cli-v3.27.1', version: '3.27.1' })
	expect(
		pickReleaseBase({
			tag,
			published: { version: '3.27.2', gitHead: 'abc' },
		}),
	).toEqual({ ref: 'abc', version: '3.27.2' })
	expect(
		pickReleaseBase({
			tag: { name: 'cli-v3.9.0', version: '3.9.0' },
			published: { version: '3.10.0', gitHead: 'def' },
		}),
	).toEqual({ ref: 'def', version: '3.10.0' })
	expect(() =>
		pickReleaseBase({ tag, published: { version: '3.27.2', gitHead: null } }),
	).toThrow('without a gitHead')
})
