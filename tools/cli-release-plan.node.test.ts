import { expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
	desktopSquashMessage,
	desktopSquashReleaseIntent,
} from './ci/desktop-signin-intent.ts'
import {
	clientReleaseIntents,
	featureReleaseIntent,
	isClientShipPath,
} from './client-release-intent.ts'
import {
	cliBaselineVersion,
	cliPackageName,
	pickCliReleaseVersion,
	pickReleaseBase,
	planNpmRelease,
} from './cli-release-plan.ts'
import { decideNpmReleases, releasePackages } from './publish-cli.ts'

test('matches shipped client paths, not backend, generated, docs, test or release tooling', () => {
	expect(isClientShipPath('cli', 'packages/cli/src/cli.ts')).toBe(true)
	expect(
		isClientShipPath('cli', 'packages/cli/publish-builder-fallback/v3.bin'),
	).toBe(true)
	expect(
		isClientShipPath('dev-runtime', 'packages/dev-runtime/src/index.ts'),
	).toBe(true)
	expect(isClientShipPath('desktop', 'packages/desktop/main.cjs')).toBe(true)
	expect(isClientShipPath('desktop', 'packages/desktop/assets/icon.png')).toBe(
		true,
	)
	for (const file of [
		'packages/cli/README.md',
		'packages/cli/skills/login.md',
		'packages/cli/src/cli.node.test.ts',
		'packages/cli/src/generated/openapi-routes.ts',
		'packages/worker/src/publish-offload/builder-workerd-entry.ts',
		'tools/build-publish-builder.mjs',
	]) {
		expect(isClientShipPath('cli', file)).toBe(false)
		expect(isClientShipPath('dev-runtime', file)).toBe(false)
		expect(isClientShipPath('desktop', file)).toBe(false)
	}
	expect(
		isClientShipPath('desktop', 'packages/desktop/scripts/release-plan.cjs'),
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
	phantomConflicts?: Record<string, number>
	occupiedRuntimeVersions?: Array<string>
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
	const phantomConflicts = { ...options?.phantomConflicts }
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
				if (
					name === runtime &&
					options?.occupiedRuntimeVersions?.includes(requested)
				) {
					return { version: requested, gitHead: 'other-commit' }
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
					const name = args[2]!
					const remaining = phantomConflicts[name] ?? 0
					if (remaining > 0) {
						phantomConflicts[name] = remaining - 1
						throw new Error('npm publish failed (1).', {
							cause:
								'npm error code E409\nnpm error 409 Cannot publish over previously staged version',
						})
					}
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
			writeVersion({ name, version }) {
				events.push(`Rewrote manifest ${name}@${version}`)
			},
			async waitFor(name, requested) {
				await Promise.resolve()
				if (name === options?.failReadiness) throw new Error('Not ready')
				events.push(`Ready ${name}@${requested}`)
			},
			log(message) {
				if (options?.dryRun || message.startsWith('::warning::'))
					events.push(message)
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

test('retries phantom-staged versions and promotes the final runtime and CLI versions', async () => {
	const { events, run } = releaseFixture({
		runtimeVersion: '3.81.55',
		phantomConflicts: { [runtime]: 1, [cliPackageName]: 1 },
	})
	await expect(run()).resolves.toEqual([
		{ name: runtime, version: '3.81.56' },
		{ name: cliPackageName, version: '3.71.4' },
	])
	for (const [name, original, next] of [
		[runtime, '3.81.55', '3.81.56'],
		[cliPackageName, version, '3.71.4'],
	]) {
		const command = `npm publish -w ${name} --tag next --provenance --access public`
		expect(
			events.filter(
				(event) =>
					event === command ||
					event.startsWith(`Rewrote manifest ${name}@`) ||
					event === `Published ${name}`,
			),
		).toEqual([
			command,
			`Rewrote manifest ${name}@${next}`,
			command,
			`Published ${name}`,
		])
		expect(events).toContain(
			`::warning::npm reports ${name}@${original} as previously staged (E409). Retrying with ${name}@${next}.`,
		)
	}
	expect(events.slice(-5)).toEqual([
		`Ready ${runtime}@3.81.56`,
		`Ready ${cliPackageName}@3.71.4`,
		`npm dist-tag add ${runtime}@3.81.56 cli-v1`,
		`npm dist-tag add ${runtime}@3.81.56 latest`,
		`npm dist-tag add ${cliPackageName}@3.71.4 latest`,
	])
})

test('skips patches published from another commit after a phantom-staged conflict', async () => {
	const { events, run } = releaseFixture({
		runtimeVersion: '3.81.55',
		phantomConflicts: { [runtime]: 1 },
		occupiedRuntimeVersions: ['3.81.56', '3.81.57', '3.81.58'],
	})
	await expect(run()).resolves.toContainEqual({
		name: runtime,
		version: '3.81.59',
	})
	expect(
		events.filter((event) => event.startsWith('Rewrote manifest ')),
	).toEqual([`Rewrote manifest ${runtime}@3.81.59`])
	expect(
		events.filter((event) => event.startsWith(`npm publish -w ${runtime} `)),
	).toHaveLength(2)
	expect(events.slice(-5)).toEqual([
		`Ready ${runtime}@3.81.59`,
		`Ready ${cliPackageName}@${version}`,
		`npm dist-tag add ${runtime}@3.81.59 cli-v1`,
		`npm dist-tag add ${runtime}@3.81.59 latest`,
		cliPromotion,
	])
})

test('stops after five phantom-staged conflicts without waiting or promoting', async () => {
	const { events, run } = releaseFixture({
		runtimeVersion: '3.81.55',
		phantomConflicts: { [runtime]: 6 },
	})
	await expect(run()).rejects.toThrow(
		`Could not publish ${runtime}@3.81.59 after 5 attempts`,
	)
	expect(
		events.filter((event) => event.startsWith(`npm publish -w ${runtime} `)),
	).toHaveLength(5)
	expect(
		events.filter((event) => event.startsWith('Rewrote manifest ')),
	).toEqual([
		`Rewrote manifest ${runtime}@3.81.56`,
		`Rewrote manifest ${runtime}@3.81.57`,
		`Rewrote manifest ${runtime}@3.81.58`,
		`Rewrote manifest ${runtime}@3.81.59`,
	])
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
	const { events, run } = releaseFixture({
		staged: packages,
		latest: packages,
	})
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

test('a newer commit keeps its bump but plans past the highest published version of either package', () => {
	const inputs = {
		intents: [{ bump: 'minor' as const }],
	}
	const candidate = '3.71.0'
	expect(planNpmRelease({ ...inputs, currentVersion: '3.70.2' })).toEqual({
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
			planNpmRelease({ ...inputs, currentVersion: choice.rebaseFrom }),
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

test('scoped features in the subject or squash body choose the bump', () => {
	expect(
		featureReleaseIntent('cli', { subject: 'feat(cli): add a flag', body: '' }),
	).toBe('minor')
	expect(
		featureReleaseIntent('cli', {
			subject: 'feat: add login',
			body: '* feat(cli, dev-runtime)!: add login',
		}),
	).toBe('major')
	expect(
		featureReleaseIntent('dev-runtime', {
			subject: 'Add login',
			body: 'feat(cli, dev-runtime): add login',
		}),
	).toBe('minor')
	expect(
		featureReleaseIntent('desktop', {
			subject: 'feat(cli): add login',
			body: '',
		}),
	).toBeUndefined()
})

test.each([
	'feat: add login',
	'fix(cli): retry login',
	'docs(cli): document a flag',
	'chore(cli): format help',
	'ci: tweak workflow',
	'refactor(cli): rename a local',
	'test(cli): exercise login',
	'feat(worker): extend bundler',
	'Prefer local CLI execute over hosted MCP',
])('%s does not request a CLI release', (subject) => {
	expect(featureReleaseIntent('cli', { subject, body: '' })).toBeUndefined()
})

function withReleaseRepo(
	run: (fixture: {
		cwd: string
		git: (...args: Array<string>) => string
		commit: (file: string, subject: string, body: string) => string
	}) => void,
) {
	const cwd = mkdtempSync(join(tmpdir(), 'client-release-intent-'))
	const git = (...args: Array<string>) =>
		execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
	const commit = (file: string, subject: string, body: string) => {
		const path = join(cwd, file)
		mkdirSync(dirname(path), { recursive: true })
		writeFileSync(path, subject)
		git('add', file)
		git(
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.com',
			'commit',
			'-qm',
			subject,
			'-m',
			body,
		)
		return git('rev-parse', 'HEAD')
	}
	try {
		git('init', '-q')
		run({ cwd, git, commit })
	} finally {
		rmSync(cwd, { recursive: true, force: true })
	}
}

test('desktop PR intent must survive GitHub squash formatting', () => {
	withReleaseRepo(({ cwd, commit }) => {
		const base = commit('README.md', 'Initial commit', '')
		const head = commit('packages/desktop/main.cjs', 'fix(desktop): retry', '')
		const squash = {
			cwd,
			base,
			head,
			number: 1,
			title: 'fix(desktop): retry',
			coAuthors: ['Test Contributor <test@example.com>'],
		}
		const intent = 'fix(desktop): retry\n\nClient-Release: desktop'
		const later = 'fix(desktop): handle a timeout'
		const githubMessage = [
			'fix(desktop): retry (#1)',
			'',
			'* fix(desktop): handle a timeout',
			'',
			'* fix(desktop): retry',
			'',
			'Client-Release: desktop',
			'',
			'---------',
			'',
			'Co-authored-by: Test Contributor <test@example.com>',
		].join('\n')
		expect(desktopSquashMessage({ ...squash, messages: [later, intent] })).toBe(
			githubMessage,
		)
		expect(desktopSquashReleaseIntent({ ...squash, messages: [intent] })).toBe(
			true,
		)
		expect(
			desktopSquashReleaseIntent({ ...squash, messages: [intent, later] }),
		).toBe(false)
		expect(
			desktopSquashReleaseIntent({ ...squash, messages: [later, intent] }),
		).toBe(true)
		expect(
			desktopSquashReleaseIntent({
				...squash,
				messages: [later, 'feat(desktop): add sign-in retry'],
			}),
		).toBe(true)
	})
})

test('scoped features require client ship paths and only actual trailers opt in a fix', () => {
	withReleaseRepo(({ cwd, commit }) => {
		const base = commit('README.md', 'Initial commit', '')
		const backend = commit(
			'packages/worker/src/backend.ts',
			'feat(cli): backend-only change',
			'Client-Release: dev-runtime',
		)
		commit(
			'packages/cli/src/generated/openapi-routes.ts',
			'feat(cli): regenerate routes',
			'',
		)
		commit(
			'packages/cli/src/cli.ts',
			'fix(cli): retry login',
			'Client-Release: cli\n\nThis text is after the trailer example.',
		)
		const wrongScope = commit(
			'packages/desktop/main.cjs',
			'feat(cli): wrong scope',
			'Client-Release: dev-runtime',
		)
		const fix = commit(
			'packages/cli/src/cli.ts',
			'fix(cli): isolate credentials',
			'Client-Release: cli, desktop',
		)
		const feature = commit(
			'packages/cli/src/cli.ts',
			'feat: add auth',
			'* feat(cli): add auth',
		)
		const desktop = commit(
			'packages/desktop/main.cjs',
			'feat(desktop): add tray command',
			'',
		)
		expect(clientReleaseIntents('cli', base, backend, cwd)).toEqual([])
		const intents = clientReleaseIntents('cli', base, 'HEAD', cwd)
		expect(intents).toEqual([
			{ sha: feature, bump: 'minor' },
			{ sha: fix, bump: 'patch' },
		])
		expect(
			planNpmRelease({ currentVersion: cliBaselineVersion, intents }),
		).toEqual({ version: '1.27.0' })
		expect(clientReleaseIntents('desktop', fix, feature, cwd)).toEqual([])
		expect(clientReleaseIntents('desktop', base, 'HEAD', cwd)).toEqual([
			{ sha: desktop, bump: 'minor' },
			{ sha: fix, bump: 'patch' },
		])
		expect(clientReleaseIntents('dev-runtime', base, 'HEAD', cwd)).toEqual([
			{ sha: wrongScope, bump: 'patch' },
			{ sha: backend, bump: 'patch' },
		])
	})
})

test('the 561ca6f squash message still opts in when GitHub separates the co-authors', () => {
	withReleaseRepo(({ cwd, git, commit }) => {
		const base = commit('README.md', 'Initial commit', '')
		const squash = commit(
			'packages/cli/publish-builder-fallback/v3.bin',
			'fix(cli): preserve entry extensions in the frozen publish builder (#6185)',
			[
				'Client-Release: cli',
				'',
				'Co-authored-by: Test Bot <123+test[bot]@users.noreply.github.com>',
				'Co-authored-by: Test Contributor <test@example.com>',
			].join('\n'),
		)
		expect(
			git(
				'show',
				'-s',
				'--format=%(trailers:key=Client-Release,valueonly)',
				squash,
			),
		).toBe('')
		expect(clientReleaseIntents('cli', base, squash, cwd)).toEqual([
			{ sha: squash, bump: 'patch' },
		])
		expect(clientReleaseIntents('dev-runtime', base, squash, cwd)).toEqual([])
	})
})

test('desktop release recognizes a trailer before GitHub’s dashed co-author block', () => {
	withReleaseRepo(({ cwd, git, commit }) => {
		const base = commit('README.md', 'Initial commit', '')
		const squash = commit(
			'packages/desktop/main.cjs',
			'fix(desktop): retry (#1)',
			[
				'* fix(desktop): handle a timeout',
				'',
				'* fix(desktop): retry',
				'',
				'Client-Release: desktop',
				'',
				'---------',
				'',
				'Co-authored-by: Test Bot <test-bot@example.com>',
				'Co-authored-by: Test Contributor <test@example.com>',
			].join('\n'),
		)
		expect(
			git(
				'show',
				'-s',
				'--format=%(trailers:key=Client-Release,valueonly)',
				squash,
			),
		).toBe('')
		expect(clientReleaseIntents('desktop', base, squash, cwd)).toEqual([
			{ sha: squash, bump: 'patch' },
		])
		expect(clientReleaseIntents('cli', base, squash, cwd)).toEqual([])
	})
})

test.each([
	[
		'not adjacent',
		'Client-Release: cli\n\nThis is only an example.\n\nCo-authored-by: Test <test@example.com>',
	],
	[
		'mixed with prose',
		'This is only an example:\nClient-Release: cli\n\nCo-authored-by: Test <test@example.com>',
	],
	[
		'not followed by a co-author-only block',
		'Client-Release: cli\n\nCo-authored-by: Test <test@example.com>\nSigned-off-by: Test <test@example.com>',
	],
	[
		'followed by a different separator',
		'Client-Release: cli\n\n----------\n\nCo-authored-by: Test <test@example.com>',
	],
	[
		'followed by the separator without a co-author-only block',
		'Client-Release: cli\n\n---------\n\nCo-authored-by: Test <test@example.com>\nSigned-off-by: Test <test@example.com>',
	],
])('ignores apparent squash release intent when %s', (_scenario, body) => {
	withReleaseRepo(({ cwd, commit }) => {
		const base = commit('README.md', 'Initial commit', '')
		const fix = commit('packages/cli/src/cli.ts', 'fix(cli): retry login', body)
		expect(clientReleaseIntents('cli', base, fix, cwd)).toEqual([])
	})
})

test('the same shared-only fix selects a CLI release only with a trailer', () => {
	withReleaseRepo(({ cwd, git, commit }) => {
		const base = commit('README.md', 'Initial commit', '')
		const subject = 'fix: retry local module startup'
		const fix = commit(
			'packages/shared/src/execute-module.ts',
			subject,
			'Client-Release: cli',
		)
		const withoutTrailer = git(
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.com',
			'commit-tree',
			`${fix}^{tree}`,
			'-p',
			base,
			'-m',
			subject,
		)
		expect(clientReleaseIntents('cli', base, withoutTrailer, cwd)).toEqual([])
		const intents = clientReleaseIntents('cli', base, fix, cwd)
		expect(intents).toEqual([{ sha: fix, bump: 'patch' }])
		expect(
			planNpmRelease({ currentVersion: cliBaselineVersion, intents }),
		).toEqual({ version: '1.26.4' })
	})
})

test('an actual CLI release pulls dev-runtime through its own planner', async () => {
	const cli = { name: cliPackageName, version }
	const decideRuntime = async (requiredByCli: boolean) => {
		const plan = planNpmRelease({
			currentVersion: '3.80.4',
			intents: [],
			requiredByCli,
		})
		return plan ? { name: runtime, ...plan } : undefined
	}
	await expect(
		decideNpmReleases(async () => cli, decideRuntime),
	).resolves.toEqual({
		cli,
		runtime: { name: runtime, version: '3.80.5' },
	})
	await expect(
		decideNpmReleases(async () => undefined, decideRuntime),
	).resolves.toEqual({
		cli: undefined,
		runtime: undefined,
	})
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
	).toEqual({ ref: 'abc', version: '3.27.1' })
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
