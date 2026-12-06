import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { collectCliBundleInputs } from './cli-bundle-inputs.ts'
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
/** Installed by `kody dev` at the CLI's own version, so both publish together. */
const devRuntimePackageName = '@kodycodes/dev-runtime'
const releasePackages = [devRuntimePackageName, cliPackageName]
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

function commitTouches(sha: string, path: string): boolean {
	const diff = git([
		'diff-tree',
		'--no-commit-id',
		'--name-only',
		'-r',
		sha,
		'--',
		path,
	])
	return diff.length > 0
}

type NpmVersion = { version: string; gitHead: string | null }

function readNpmVersions(name: string, version: string): Array<NpmVersion> {
	const spec = `${name}@${version}`
	const result = spawnSync(
		'npm',
		[
			'view',
			spec,
			'version',
			'gitHead',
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
			? [{ version: entry.version, gitHead: entry.gitHead ?? null }]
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

function commitTouchesPublishedCli(
	sha: string,
	bundleInputs: ReadonlySet<string>,
): boolean {
	const diff = git([
		'diff-tree',
		'--no-commit-id',
		'--name-only',
		'-z',
		'-r',
		sha,
	])
	return diff
		.split('\0')
		.some((path) => cliPathAffectsPublishedPackage(path, bundleInputs))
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
	bundleInputs: ReadonlySet<string>,
): Array<ReleaseCommit> {
	const raw = git(['log', `${from}..HEAD`, '--format=%H%x1f%s%x1f%b%x1e'])
	if (!raw) return []
	const commits: Array<ReleaseCommit> = []
	for (const record of raw.split('\x1e')) {
		const trimmed = record.trim()
		if (!trimmed) continue
		const [sha, subject, body = ''] = trimmed.split('\x1f')
		if (!sha || subject === undefined) continue
		commits.push({
			subject,
			body,
			touchesCli: commitTouchesPublishedCli(sha, bundleInputs),
			touchesClientInputs:
				commitTouches(sha, 'packages/worker/src/open-api') ||
				commitTouches(sha, 'packages/shared') ||
				commitTouches(sha, 'tools/generate-cli-openapi-client.ts'),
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
			env: { ...process.env, KODY_CLI_BUILT_AT: new Date().toISOString() },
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

export async function releaseCliPair({
	version,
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
	version: string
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
	const unpublished = releasePackages.filter((name) => {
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
	await completePhase(
		unpublished.map((name) => run(['run', 'build', '-w', name])),
	)
	await completePhase(
		unpublished.map((name) =>
			run([
				'publish',
				'-w',
				name,
				'--tag',
				'next',
				'--provenance',
				'--access',
				'public',
			]),
		),
	)
	await completePhase(
		releasePackages.map(async (name) => {
			log(
				`${dryRun ? '[dry-run] Wait' : 'Waiting'} for ${name}@${version} metadata and tarball on npm.`,
			)
			if (!dryRun) await waitFor(name, version)
		}),
	)

	log('Phase 2: Promote the runtime, then the CLI, to latest.')
	const maxAttempts = Math.max(1, promoteAttempts)
	for (const name of releasePackages) {
		if (readVersion(name, 'latest')?.version === version) {
			log(`Skipping promotion: ${name}@latest is already ${version}.`)
			continue
		}
		for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
			try {
				await run(['dist-tag', 'add', `${name}@${version}`, 'latest'])
				break
			} catch (error) {
				let promoted = false
				try {
					promoted = readVersion(name, 'latest')?.version === version
				} catch (reconcileError) {
					log(
						`publish_cli_promote_reconcile_failed: could not confirm whether ${name}@latest moved to ${version} (${reconcileError instanceof Error ? reconcileError.message : String(reconcileError)}).`,
					)
				}
				if (promoted) {
					log(
						`Promotion succeeded despite error: ${name}@latest is now ${version}.`,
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
}

async function planReleaseVersion(
	base: { ref: string; version: string },
	head: string,
) {
	// npm is ahead of the Git tag and already points at this commit.
	if (base.ref === head) return base.version
	const inputs = {
		generatedClientChanged: generatedClientChanged(base.ref),
		commits: commitsSince(base.ref, await collectCliBundleInputs()),
	}
	const candidate = planCliRelease({
		...inputs,
		currentVersion: base.version,
	})?.version
	if (!candidate) return

	const choice = pickCliReleaseVersion({
		candidate,
		gitHead: head,
		isAncestor: (commit) => isGitAncestor(commit, head),
		published: releasePackages.flatMap((name) =>
			readNpmVersions(name, `>=${candidate}`).map((entry) => ({
				name,
				...entry,
			})),
		),
	})
	if ('version' in choice) return choice.version

	console.log(
		`Release ${candidate} is occupied by a superseded commit; planning from ${choice.rebaseFrom}.`,
	)
	return planCliRelease({ ...inputs, currentVersion: choice.rebaseFrom })
		?.version
}

async function main() {
	const dryRun =
		process.argv.includes('--dry-run') ||
		(!process.argv.includes('--publish') && process.env.CI !== 'true')
	const head = git(['rev-parse', 'HEAD'])
	const base = pickReleaseBase({
		tag: latestCliTag(dryRun),
		published: readNpmVersion(cliPackageName, 'latest'),
	})
	const version = await planReleaseVersion(base, head)

	if (!version) {
		console.log(`No publishable ${cliPackageName} change since ${base.ref}.`)
		return
	}

	console.log(
		`${dryRun ? '[dry-run] Release' : 'Releasing'} ${cliPackageName} and ${devRuntimePackageName} at ${version} (from ${base.version} at ${base.ref}).`,
	)
	const manifests = [packageJsonPath, devRuntimePackageJsonPath].map(
		(path) => ({ path, source: readFileSync(path, 'utf8') }),
	)
	try {
		if (!dryRun) {
			for (const { path, source } of manifests) {
				const packageJson = JSON.parse(source) as { version: string }
				packageJson.version = version
				writeFileSync(path, `${JSON.stringify(packageJson, null, '\t')}\n`)
			}
		}
		await releaseCliPair({ version, gitHead: head, dryRun })
	} finally {
		if (!dryRun) {
			for (const { path, source } of manifests) writeFileSync(path, source)
		}
	}

	const tag = `cli-v${version}`
	if (dryRun) {
		console.log(`[dry-run] Create and push Git tag ${tag}.`)
		return
	}
	git(['tag', '-a', tag, '-m', `${cliPackageName} ${version}`], true)
	try {
		git(['push', '--no-verify', 'origin', `refs/tags/${tag}`])
	} catch (error) {
		// GITHUB_TOKEN cannot push a tag whose workflow files differ from main.
		console.log(
			`::warning::Published ${cliPackageName}@${version} but could not push ${tag}.`,
		)
		console.warn(error)
	}
}

if (import.meta.main) await main()
