import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { devRuntimeContractTag } from '../packages/cli/src/dev/runtime-contract.ts'
import { bundleDevRuntimeEntry } from '../packages/dev-runtime/scripts/build.ts'
import { collectCliBundleInputs } from './cli-bundle-inputs.ts'
import { hasChangedPackageContents } from './npm-release-content.ts'
import { waitForNpmPackage } from './npm-release-readiness.ts'
import {
	cliBaselineTag,
	cliBaselineVersion,
	cliPackageName,
	cliPathAffectsPublishedPackage,
	pickCliReleaseVersion,
	pickReleaseBase,
	planCliRelease,
	type ReleaseCommit,
} from './cli-release-plan.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const packageJsonPath = resolve(repoRoot, 'packages/cli/package.json')
const devRuntimePackageName = '@kodycodes/dev-runtime'
const devRuntimePackageJsonPath = resolve(
	repoRoot,
	'packages/dev-runtime/package.json',
)
const generatedClientPath = 'packages/cli/src/generated/openapi-routes.ts'
const pureImportMarker = 'packages/cli/src/oauth-browser.ts'

const releaseTagIdentity = {
	GIT_AUTHOR_NAME: 'github-actions[bot]',
	GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
	GIT_COMMITTER_NAME: 'github-actions[bot]',
	GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
}

function git(args: Array<string>, identity = false): string {
	return execFileSync('git', args, {
		cwd: repoRoot,
		encoding: 'utf8',
		env: identity ? { ...process.env, ...releaseTagIdentity } : process.env,
	}).trim()
}

function tagExists(tag: string): boolean {
	try {
		git(['rev-parse', `refs/tags/${tag}`])
		return true
	} catch {
		return false
	}
}

type NpmVersion = {
	version: string
	gitHead: string | null
	dist?: { tarball: string; integrity: string }
}

function readNpmVersions(name: string, version: string): Array<NpmVersion> {
	const spec = `${name}@${version}`
	const result = spawnSync(
		'npm',
		[
			'view',
			spec,
			'version',
			'gitHead',
			'dist',
			'--json',
			'--prefer-online',
			'--loglevel=silent',
		],
		{ cwd: repoRoot, encoding: 'utf8' },
	)
	if (result.error) throw result.error
	type Metadata = {
		version?: string
		gitHead?: string
		dist?: NpmVersion['dist']
		error?: { code: string }
	}
	const raw = result.stdout.trim()
	const metadata = raw ? (JSON.parse(raw) as Metadata | Array<Metadata>) : []
	if (result.status !== 0) {
		const code = Array.isArray(metadata) ? undefined : metadata.error?.code
		if (code === 'E404') return []
		throw new Error(
			`Could not read ${spec} from npm (${code ?? result.signal ?? result.status}).`,
		)
	}
	return (Array.isArray(metadata) ? metadata : [metadata]).flatMap((entry) =>
		entry.version
			? [
					{
						version: entry.version,
						gitHead: entry.gitHead ?? null,
						dist: entry.dist,
					},
				]
			: [],
	)
}

function readNpmVersion(name: string, version: string): NpmVersion | null {
	return readNpmVersions(name, version)[0] ?? null
}

function isGitAncestor(commit: string, head: string): boolean {
	if (!/^[a-f0-9]{40}$/.test(commit)) return false
	return (
		spawnSync('git', ['merge-base', '--is-ancestor', commit, head], {
			cwd: repoRoot,
			stdio: 'ignore',
		}).status === 0
	)
}

function commitPaths(sha: string) {
	const diff = git([
		'diff-tree',
		'--no-commit-id',
		'--name-only',
		'-z',
		'-r',
		sha,
	])
	return diff.split('\0')
}

function generatedClientChanged(from: string): boolean {
	try {
		const diff = git([
			'diff',
			'--name-only',
			from,
			'HEAD',
			'--',
			generatedClientPath,
		])
		return diff.length > 0
	} catch {
		return true
	}
}

function commitsSince(
	from: string,
	isDirect: (path: string) => boolean,
	isIndirect: (path: string) => boolean = () => false,
): Array<ReleaseCommit> {
	const raw = git(['log', `${from}..HEAD`, '--format=%H%x1f%s%x1f%b%x1e'])
	if (!raw) return []
	const commits: Array<ReleaseCommit> = []
	for (const record of raw.split('\x1e')) {
		const trimmed = record.trim()
		if (!trimmed) continue
		const [sha, subject, body = ''] = trimmed.split('\x1f')
		if (!sha || subject === undefined) continue
		const paths = commitPaths(sha)
		commits.push({
			subject,
			body,
			touchesCli: paths.some(isDirect),
			touchesBundleInputs: paths.some(isIndirect),
		})
	}
	return commits
}

function earliestCliCommit(): string {
	const log = git(['log', '--reverse', '--format=%H', '--', 'packages/cli'])
	const sha = log.split('\n')[0]
	if (!sha) throw new Error('packages/cli is not in this history.')
	return sha
}

function commitHasFile(sha: string, path: string): boolean {
	try {
		git(['cat-file', '-e', `${sha}:${path}`])
		return true
	} catch {
		return false
	}
}

function ensureBaselineTag(dryRun: boolean): string {
	if (tagExists(cliBaselineTag)) return cliBaselineTag
	const earliest = earliestCliCommit()
	if (commitHasFile(earliest, pureImportMarker)) {
		throw new Error(
			`Refusing to tag ${earliest} as ${cliBaselineTag}: that commit already contains the OpenAPI client. Merge the subtree commit so ${cliBaselineTag} can point at the imported 1.26.3 tree.`,
		)
	}
	if (dryRun) return earliest
	git(
		[
			'tag',
			'-a',
			cliBaselineTag,
			earliest,
			'-m',
			`${cliPackageName} ${cliBaselineVersion}`,
		],
		true,
	)
	if (process.env.CI === 'true') {
		git(['push', 'origin', `refs/tags/${cliBaselineTag}`])
	}
	return cliBaselineTag
}

function readLatestPublishedVersion(tag: string): string {
	if (tag === cliBaselineTag) return cliBaselineVersion
	const match = /^cli-v(\d+\.\d+\.\d+)$/.exec(tag)
	if (!match?.[1]) throw new Error(`Unexpected CLI tag "${tag}".`)
	return match[1]
}

function latestCliTag(dryRun: boolean) {
	const tags = git(['tag', '--list', 'cli-v*', '--sort=-v:refname'])
	const latest = tags
		.split('\n')
		.find((tag) => /^cli-v\d+\.\d+\.\d+$/.test(tag))
	return latest
		? { name: latest, version: readLatestPublishedVersion(latest) }
		: { name: ensureBaselineTag(dryRun), version: cliBaselineVersion }
}

function runNpm(args: Array<string>): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn('npm', args, {
			cwd: repoRoot,
			stdio: 'inherit',
		})
		child.on('error', reject)
		child.on('close', (code, signal) => {
			if (code === 0) resolve()
			else
				reject(new Error(`npm ${args.join(' ')} failed (${signal ?? code}).`))
		})
	})
}

async function completePhase(work: Array<Promise<void>>) {
	const errors = (await Promise.allSettled(work))
		.filter((result) => result.status === 'rejected')
		.map((result) => result.reason as unknown)
	if (errors.length > 0) {
		throw new AggregateError(errors, errors.map(String).join('\n'))
	}
}

const defaultPromoteAttempts = 3
const defaultPromoteRetryDelayMs = 5_000

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

type Release = { name: string; version: string }

export async function releasePackages({
	releases,
	runtimeContractVersion,
	prebuilt = false,
	gitHead,
	dryRun,
	readVersion = readNpmVersion,
	npm = runNpm,
	waitFor = waitForNpmPackage,
	log = console.log,
	sleep = defaultSleep,
	promoteAttempts = defaultPromoteAttempts,
	promoteRetryDelayMs = defaultPromoteRetryDelayMs,
}: {
	releases: Array<Release>
	runtimeContractVersion?: string
	prebuilt?: boolean
	gitHead: string
	dryRun: boolean
	readVersion?: typeof readNpmVersion
	npm?: typeof runNpm
	waitFor?: typeof waitForNpmPackage
	log?: (message: string) => void
	sleep?: (ms: number) => Promise<void>
	promoteAttempts?: number
	promoteRetryDelayMs?: number
}) {
	const ordered = [...releases].sort(
		(a, b) =>
			Number(a.name === cliPackageName) - Number(b.name === cliPackageName),
	)
	const unpublished = ordered.filter(({ name, version }) => {
		const published = readVersion(name, version)
		if (!published) return true
		if (published.gitHead !== gitHead) {
			throw new Error(
				`${name}@${version} is already published from gitHead ${published.gitHead ?? '(missing)'}, not ${gitHead}.`,
			)
		}
		log(
			`Skipping publish: ${name}@${version} is already published from ${gitHead}.`,
		)
		return false
	})

	async function run(args: Array<string>) {
		if (dryRun) log(`[dry-run] npm ${args.join(' ')}`)
		else await npm(args)
	}

	log('Phase 1: Build and publish missing versions with the next tag.')
	if (!prebuilt) {
		await completePhase(
			unpublished.map(({ name }) => run(['run', 'build', '-w', name])),
		)
	}
	await completePhase(
		unpublished.map(({ name }) =>
			run([
				'publish',
				'-w',
				name,
				'--tag',
				'next',
				'--provenance',
				'--access',
				'public',
				...(prebuilt ? ['--ignore-scripts'] : []),
			]),
		),
	)
	const readiness = [...ordered]
	if (
		runtimeContractVersion &&
		!readiness.some(({ name }) => name === devRuntimePackageName) &&
		readVersion(devRuntimePackageName, devRuntimeContractTag)?.version !==
			runtimeContractVersion
	) {
		readiness.push({
			name: devRuntimePackageName,
			version: runtimeContractVersion,
		})
	}
	await completePhase(
		readiness.map(async ({ name, version }) => {
			log(
				`${dryRun ? '[dry-run] Wait' : 'Waiting'} for ${name}@${version} metadata and tarball on npm.`,
			)
			if (!dryRun) await waitFor(name, version)
		}),
	)

	log('Phase 2: Promote the runtime, then the CLI, to latest.')
	const maxAttempts = Math.max(1, promoteAttempts)
	async function promote({ name, version }: Release, tag: string) {
		if (readVersion(name, tag)?.version === version) {
			log(`Skipping promotion: ${name}@${tag} is already ${version}.`)
			return
		}
		for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
			try {
				await run(['dist-tag', 'add', `${name}@${version}`, tag])
				break
			} catch (error) {
				let promoted = false
				try {
					promoted = readVersion(name, tag)?.version === version
				} catch (reconcileError) {
					log(
						`publish_cli_promote_reconcile_failed: could not confirm whether ${name}@${tag} moved to ${version} (${reconcileError instanceof Error ? reconcileError.message : String(reconcileError)}).`,
					)
				}
				if (promoted) {
					log(
						`Promotion succeeded despite error: ${name}@${tag} is now ${version}.`,
					)
					break
				}
				if (attempt >= maxAttempts) throw error
				log(
					`Promotion attempt ${attempt}/${maxAttempts} for ${name}@${version} failed (${error instanceof Error ? error.message : String(error)}); retrying in ${promoteRetryDelayMs}ms with a fresh npm OIDC exchange.`,
				)
				await sleep(promoteRetryDelayMs)
			}
		}
	}
	if (runtimeContractVersion) {
		await promote(
			{ name: devRuntimePackageName, version: runtimeContractVersion },
			devRuntimeContractTag,
		)
	}
	for (const release of ordered) {
		await promote(release, 'latest')
	}
}

function planReleaseVersion(
	name: string,
	baseVersion: string,
	head: string,
	inputs: Omit<Parameters<typeof planCliRelease>[0], 'currentVersion'>,
) {
	while (true) {
		const candidate = planCliRelease({
			...inputs,
			currentVersion: baseVersion,
		})?.version
		if (!candidate) return
		const choice = pickCliReleaseVersion({
			candidate,
			gitHead: head,
			isAncestor: (commit) => isGitAncestor(commit, head),
			published: readNpmVersions(name, `>=${candidate}`).map((entry) => ({
				name,
				...entry,
			})),
		})
		if ('version' in choice) return choice.version
		console.log(
			`${name}@${candidate} is occupied; planning from ${choice.rebaseFrom}.`,
		)
		baseVersion = choice.rebaseFrom
	}
}

function lockOrBuildInput(path: string) {
	return (
		path === 'package.json' ||
		path === 'package-lock.json' ||
		path.startsWith('patches/') ||
		/^tsconfig.*\.json$/.test(path)
	)
}

export async function collectDevRuntimeEntryInputs() {
	const { metafile } = await bundleDevRuntimeEntry(false)
	return new Set(
		Object.keys(metafile.inputs).filter(
			(path) => !path.startsWith('../') && !path.includes('node_modules/'),
		),
	)
}

export function runtimeInput(path: string, entryInputs: ReadonlySet<string>) {
	return (
		entryInputs.has(path) ||
		lockOrBuildInput(path) ||
		path === 'vite.config.ts' ||
		path === 'tools/local-d1-persist.ts' ||
		path === 'tools/local-dev-migrations.ts' ||
		path === 'tools/write-generated-config.ts' ||
		path === 'tools/build-worker-bundler-modules.ts' ||
		path === 'tools/build-guide-catalog-modules.ts' ||
		path === 'tools/build-publish-builder.mjs' ||
		path === 'tools/node-runtime.ts' ||
		/^tools\/(?:vite-[^/]+|local-[^/]+-dev-config)\.ts$/.test(path) ||
		path.startsWith('docs/guides/') ||
		path.startsWith('tools/ci/') ||
		/^packages\/(?:dev-runtime|worker|shared|platform-worker|runtime-worker|jobs-worker|highlight-worker|mock-servers\/cloudflare)\//.test(
			path,
		)
	)
}

async function decideRelease({
	name,
	baseVersion,
	latest,
	head,
	inputs,
}: {
	name: string
	baseVersion: string
	latest: NpmVersion | null
	head: string
	inputs: Omit<Parameters<typeof planCliRelease>[0], 'currentVersion'>
}) {
	const staged = readNpmVersion(name, 'next')
	if (staged && staged.gitHead === head && staged.version !== latest?.version) {
		console.log(`Resume staged ${name}@${staged.version}.`)
		return { name, version: staged.version }
	}
	const version = planReleaseVersion(name, baseVersion, head, inputs)
	if (!version) {
		console.log(`Skip ${name}: no release inputs changed since ${baseVersion}.`)
		return
	}
	await runNpm(['run', 'build', '-w', name])
	const packDir = mkdtempSync(join(tmpdir(), 'kody-npm-release-'))
	try {
		const packed = JSON.parse(
			execFileSync(
				'npm',
				[
					'pack',
					'-w',
					name,
					'--ignore-scripts',
					'--json',
					'--pack-destination',
					packDir,
				],
				{ cwd: repoRoot, encoding: 'utf8' },
			),
		) as Array<{ filename: string }>
		const filename = packed[0]?.filename
		if (!filename) throw new Error(`npm pack produced no archive for ${name}.`)
		if (latest && !latest.dist?.tarball) {
			throw new Error(
				`Missing registry tarball metadata for ${name}@${latest.version}.`,
			)
		}
		const indirectCliOnly =
			name === cliPackageName &&
			!inputs.generatedClientChanged &&
			!inputs.commits.some(({ touchesCli }) => touchesCli)
		if (
			latest?.dist &&
			!(await hasChangedPackageContents(
				join(packDir, filename),
				latest.dist,
				indirectCliOnly,
			))
		) {
			console.log(`Skip ${name}: packed contents match ${latest.version}.`)
			return
		}
		console.log(
			`Plan ${name}@${version}: packed contents differ from ${latest?.version ?? 'the initial version'}.`,
		)
		return { name, version }
	} finally {
		rmSync(packDir, { recursive: true, force: true })
	}
}

async function main() {
	const dryRun =
		process.argv.includes('--dry-run') ||
		(!process.argv.includes('--publish') && process.env.CI !== 'true')
	const head = git(['rev-parse', 'HEAD'])
	const cliLatest = readNpmVersion(cliPackageName, 'latest')
	const runtimeLatest = readNpmVersion(devRuntimePackageName, 'latest')
	const base = pickReleaseBase({
		tag: latestCliTag(dryRun),
		published: cliLatest,
	})
	const runtimeRef = runtimeLatest?.gitHead ?? base.ref
	if (runtimeLatest && !runtimeLatest.gitHead) {
		throw new Error(
			`${devRuntimePackageName}@${runtimeLatest.version} has no gitHead.`,
		)
	}
	const cliInputs =
		git(['rev-parse', base.ref]) === head
			? new Set<string>()
			: await collectCliBundleInputs()
	const runtimeInputs =
		git(['rev-parse', runtimeRef]) === head
			? new Set<string>()
			: await collectDevRuntimeEntryInputs()
	const [runtime, cli] = await Promise.all([
		decideRelease({
			name: devRuntimePackageName,
			baseVersion: runtimeLatest?.version ?? '0.0.0',
			latest: runtimeLatest,
			head,
			inputs: {
				generatedClientChanged: false,
				commits: commitsSince(
					runtimeRef,
					(path) => path.startsWith('packages/dev-runtime/'),
					(path) => runtimeInput(path, runtimeInputs),
				),
			},
		}),
		decideRelease({
			name: cliPackageName,
			baseVersion: base.version,
			latest: cliLatest,
			head,
			inputs: {
				generatedClientChanged: generatedClientChanged(base.ref),
				commits: commitsSince(
					base.ref,
					(path) => cliPathAffectsPublishedPackage(path),
					(path) =>
						cliInputs.has(path) ||
						lockOrBuildInput(path) ||
						path === 'packages/shared/package.json',
				),
			},
		}),
	])
	const releases = [runtime, cli].filter((release) => release !== undefined)
	const runtimeContractVersion = runtime?.version ?? runtimeLatest?.version
	if (releases.length > 0) {
		if (!runtimeContractVersion)
			throw new Error('Missing a compatible dev-runtime release.')
		const manifests = releases.map(({ name, version }) => {
			const path =
				name === cliPackageName ? packageJsonPath : devRuntimePackageJsonPath
			return { name, version, path, source: readFileSync(path, 'utf8') }
		})
		try {
			if (!dryRun) {
				for (const { name, path, source, version } of manifests) {
					const packageJson = JSON.parse(source)
					packageJson.version = version
					if (name === cliPackageName)
						packageJson.kodyBuiltAt = new Date().toISOString()
					writeFileSync(path, `${JSON.stringify(packageJson, null, '\t')}\n`)
				}
			}
			await releasePackages({
				releases,
				runtimeContractVersion,
				prebuilt: true,
				gitHead: head,
				dryRun,
			})
		} finally {
			if (!dryRun) {
				for (const { path, source } of manifests) writeFileSync(path, source)
			}
		}
	}

	const version =
		cli?.version ??
		(cliLatest?.gitHead === head ? cliLatest.version : undefined)
	if (!version) return
	const tag = `cli-v${version}`
	if (tagExists(tag)) return
	if (dryRun) {
		console.log(`[dry-run] Create and push Git tag ${tag}.`)
		return
	}
	git(['tag', '-a', tag, '-m', `${cliPackageName} ${version}`], true)
	try {
		git(['push', 'origin', `refs/tags/${tag}`])
	} catch (error) {
		// GITHUB_TOKEN cannot push a tag whose workflow files differ from main.
		console.log(
			`::warning::Published ${cliPackageName}@${version} but could not push ${tag}.`,
		)
		console.warn(error)
	}
}

if (import.meta.main) await main()
