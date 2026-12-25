import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { devRuntimeContractTag } from '../packages/cli/src/dev/runtime-contract.ts'
import {
	clientReleaseIntents,
	type ReleaseClient,
} from './client-release-intent.ts'
import { hasChangedPackageContents } from './npm-release-content.ts'
import { waitForNpmPackage } from './npm-release-readiness.ts'
import {
	cliBaselineTag,
	cliBaselineVersion,
	cliPackageName,
	pickCliReleaseVersion,
	pickReleaseBase,
	planNpmRelease,
} from './cli-release-plan.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const packageJsonPath = resolve(repoRoot, 'packages/cli/package.json')
const devRuntimePackageName = '@kodycodes/dev-runtime'
const devRuntimePackageJsonPath = resolve(
	repoRoot,
	'packages/dev-runtime/package.json',
)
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
	const { args, cwd } = npmWorkspaceInvocation([
		'view',
		spec,
		'version',
		'gitHead',
		'dist',
		'--json',
		'--prefer-online',
		'--loglevel=silent',
	])
	const result = spawnSync('npm', args, { cwd, encoding: 'utf8' })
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

/**
 * The repo uses pnpm workspaces and enforces `devEngines.packageManager = pnpm`
 * at the root, so npm 11 has no `-w` and rejects any command run at the repo
 * root (`EBADDEVENGINES`). Package-scoped commands (`-w <name>`) run in that
 * package's directory, and registry-only commands (`view`, `dist-tag`) run from
 * `tmpdir()`.
 */
function workspaceDir(name: string) {
	const config = parseYaml(
		readFileSync(join(repoRoot, 'pnpm-workspace.yaml'), 'utf8'),
	) as { packages?: Array<string> }
	for (const dir of config.packages ?? []) {
		if (dir.includes('*')) continue
		try {
			const manifest = JSON.parse(
				readFileSync(join(repoRoot, dir, 'package.json'), 'utf8'),
			) as { name?: string }
			if (manifest.name === name) return join(repoRoot, dir)
		} catch {}
	}
	throw new Error(`No workspace package named ${name}.`)
}

export function npmWorkspaceInvocation(args: Array<string>) {
	const flag = args.indexOf('-w')
	if (flag === -1) return { args, cwd: tmpdir() }
	const name = args[flag + 1]
	if (!name) throw new Error(`npm ${args.join(' ')} names no workspace.`)
	return {
		args: [...args.slice(0, flag), ...args.slice(flag + 2)],
		cwd: workspaceDir(name),
	}
}

function runNpm(input: Array<string>): Promise<void> {
	const { args, cwd } = npmWorkspaceInvocation(input)
	return new Promise((resolve, reject) => {
		const capture = args[0] === 'publish'
		const child = spawn('npm', args, {
			cwd,
			stdio: capture ? ['inherit', 'pipe', 'pipe'] : 'inherit',
		})
		let stdout = ''
		let stderr = ''
		child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
			stdout += chunk
			process.stdout.write(chunk)
		})
		child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
			stderr += chunk
			process.stderr.write(chunk)
		})
		child.on('error', reject)
		child.on('close', (code, signal) => {
			if (code === 0) resolve()
			else
				reject(
					new Error(
						`npm ${args.join(' ')} failed (${signal ?? code}).`,
						capture ? { cause: `${stdout}\n${stderr}` } : undefined,
					),
				)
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
const publishAttempts = 5

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

type Release = { name: string; version: string }

function releaseManifestPath(name: string) {
	return name === cliPackageName ? packageJsonPath : devRuntimePackageJsonPath
}

function writePackageVersion({ name, version }: Release) {
	const path = releaseManifestPath(name)
	const packageJson = JSON.parse(readFileSync(path, 'utf8'))
	packageJson.version = version
	writeFileSync(path, `${JSON.stringify(packageJson, null, '\t')}\n`)
}

export async function releasePackages({
	releases,
	runtimeContractVersion,
	prebuilt = false,
	gitHead,
	dryRun,
	readVersion = readNpmVersion,
	npm = runNpm,
	writeVersion = writePackageVersion,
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
	writeVersion?: typeof writePackageVersion
	waitFor?: typeof waitForNpmPackage
	log?: (message: string) => void
	sleep?: (ms: number) => Promise<void>
	promoteAttempts?: number
	promoteRetryDelayMs?: number
}) {
	const ordered = releases
		.map((release) => ({ ...release }))
		.sort(
			(a, b) =>
				Number(a.name === cliPackageName) - Number(b.name === cliPackageName),
		)
	function needsPublish({ name, version }: Release) {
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
	}
	const unpublished = ordered.filter(needsPublish)

	async function run(args: Array<string>) {
		if (dryRun) log(`[dry-run] npm ${args.join(' ')}`)
		else await npm(args)
	}

	async function publish(release: Release) {
		const { name } = release
		function bumpVersion(attempt: number, reason: string, cause?: unknown) {
			const { version } = release
			if (attempt === publishAttempts) {
				throw new Error(
					`Could not publish ${name}@${version} after ${publishAttempts} attempts: npm reports it as ${reason}.`,
					{ cause },
				)
			}
			const next = planNpmRelease({
				currentVersion: version,
				intents: [{ bump: 'patch' }],
			})!.version
			log(
				`::warning::npm reports ${name}@${version} as ${reason}. Retrying with ${name}@${next}.`,
			)
			release.version = next
		}
		for (let attempt = 1; attempt <= publishAttempts; attempt += 1) {
			if (attempt > 1) {
				const published = readVersion(name, release.version)
				if (published) {
					if (published.gitHead === gitHead) {
						log(
							`Skipping publish: ${name}@${release.version} is already published from ${gitHead}.`,
						)
						return
					}
					bumpVersion(
						attempt,
						`already published from gitHead ${published.gitHead ?? '(missing)'}`,
					)
					continue
				}
				writeVersion(release)
			}
			try {
				await run([
					'publish',
					'-w',
					name,
					'--tag',
					'next',
					'--provenance',
					'--access',
					'public',
					...(prebuilt ? ['--ignore-scripts'] : []),
				])
				return
			} catch (error) {
				const output = error instanceof Error ? error.cause : undefined
				if (
					typeof output !== 'string' ||
					!/\bE409\b/.test(output) ||
					!output.includes('Cannot publish over previously staged version')
				)
					throw error
				bumpVersion(attempt, 'previously staged (E409)', error)
			}
		}
	}

	log('Phase 1: Build and publish missing versions with the next tag.')
	if (!prebuilt) {
		await completePhase(
			unpublished.map(({ name }) => run(['run', 'build', '-w', name])),
		)
	}
	await completePhase(unpublished.map(publish))
	if (runtimeContractVersion) {
		runtimeContractVersion =
			ordered.find(({ name }) => name === devRuntimePackageName)?.version ??
			runtimeContractVersion
	}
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
	return ordered
}

function planReleaseVersion(
	name: string,
	baseVersion: string,
	head: string,
	inputs: Omit<Parameters<typeof planNpmRelease>[0], 'currentVersion'>,
) {
	while (true) {
		const candidate = planNpmRelease({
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

async function decideRelease({
	client,
	name,
	baseRef,
	baseVersion,
	latest,
	head,
	requiredByCli,
}: {
	client: Exclude<ReleaseClient, 'desktop'>
	name: string
	baseRef: string
	baseVersion: string
	latest: NpmVersion | null
	head: string
	requiredByCli?: boolean
}) {
	const staged = readNpmVersion(name, 'next')
	if (staged && staged.gitHead === head && staged.version !== latest?.version) {
		console.log(`Resume staged ${name}@${staged.version}.`)
		return { name, version: staged.version }
	}
	const version = planReleaseVersion(name, baseVersion, head, {
		intents: clientReleaseIntents(client, baseRef, head, repoRoot),
		requiredByCli: requiredByCli ?? false,
	})
	if (!version) {
		console.log(`Skip ${name}: no client release intent since ${baseVersion}.`)
		return
	}
	await runNpm(['run', 'build', '-w', name])
	const packDir = mkdtempSync(join(tmpdir(), 'kody-npm-release-'))
	try {
		const packed = JSON.parse(
			execFileSync(
				'npm',
				['pack', '--ignore-scripts', '--json', '--pack-destination', packDir],
				{ cwd: workspaceDir(name), encoding: 'utf8' },
			),
		) as Array<{ filename: string }>
		const filename = packed[0]?.filename
		if (!filename) throw new Error(`npm pack produced no archive for ${name}.`)
		if (latest && !latest.dist?.tarball) {
			throw new Error(
				`Missing registry tarball metadata for ${name}@${latest.version}.`,
			)
		}
		if (
			latest?.dist &&
			!(await hasChangedPackageContents(join(packDir, filename), latest.dist))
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

export async function decideNpmReleases(
	decideCli: () => Promise<Release | undefined>,
	decideRuntime: (requiredByCli: boolean) => Promise<Release | undefined>,
) {
	const cli = await decideCli()
	const runtime = await decideRuntime(cli !== undefined)
	return { cli, runtime }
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
	const { cli, runtime } = await decideNpmReleases(
		() =>
			decideRelease({
				client: 'cli',
				name: cliPackageName,
				baseRef: base.ref,
				baseVersion: base.version,
				latest: cliLatest,
				head,
			}),
		(requiredByCli) =>
			decideRelease({
				client: 'dev-runtime',
				name: devRuntimePackageName,
				baseRef: runtimeRef,
				baseVersion: runtimeLatest?.version ?? '0.0.0',
				latest: runtimeLatest,
				head,
				requiredByCli,
			}),
	)
	const releases = [runtime, cli].filter((release) => release !== undefined)
	const runtimeContractVersion = runtime?.version ?? runtimeLatest?.version
	let cliVersion: string | undefined
	if (releases.length > 0) {
		if (!runtimeContractVersion)
			throw new Error('Missing a compatible dev-runtime release.')
		const manifests = releases.map(({ name, version }) => {
			const path = releaseManifestPath(name)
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
			const published = await releasePackages({
				releases,
				runtimeContractVersion,
				prebuilt: true,
				gitHead: head,
				dryRun,
			})
			cliVersion = published.find(
				({ name }) => name === cliPackageName,
			)?.version
		} finally {
			if (!dryRun) {
				for (const { path, source } of manifests) writeFileSync(path, source)
			}
		}
	}

	const version =
		cliVersion ?? (cliLatest?.gitHead === head ? cliLatest.version : undefined)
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
