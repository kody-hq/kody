/**
 * `kody dev` on the real Kody workers: install `@kodycodes/dev-runtime` (the
 * version selected by the CLI runtime contract) into the Kody cache, start the local
 * stack, and save the working tree into it on every build. Nothing here
 * talks to hosted Kody.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
	copyFile,
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { windowsFileLaunch } from '../execution-context/windows-command.js'
import { installCacheDirOnce, npmInstallEnv } from '../cached-npm-install.js'
import {
	resolveMockFetchGateway,
	type MockFetchGateway,
} from '../mock/mock-fetch-gateway.js'
import { lexableModuleSource } from '../fetch-body-package-scan.js'
import { listSavedPackageImports } from '../local-package-graph.js'
import {
	listMappedLocalDeps,
	localDepsRelativePath,
} from '../mock-local-deps.js'
import {
	collectPackageCheckFiles,
	type PackageCheckFiles,
} from '../package-check-files.js'
import type { KodyPackageManifest } from '../package-manifest.js'
import { packageGitEnv } from '../package-git-env.js'
import { readPackageVersion } from '../package-info.js'
import { cliApiHeaders } from '../client-telemetry.js'
import { publishRefusalMessage } from '../publish-exit.js'
import { StructuredCliError } from '../structured-error.js'
import { userCacheDir } from '../workerd-binary.js'
import type { LocalKodyUpstream } from '../package-app-dev.js'
import {
	buildPackageAppOpenPath,
	packageAppHostEntryQueryParam,
} from '@kody-internal/shared/public-urls.ts'
import { normalizePackageAppAssetsPath } from '@kody-internal/shared/package-app-assets-declaration.ts'
import { assetBuildScript } from '@kody-internal/shared/publish-assets.ts'
import { localUsernameFor } from './dev-app-origin.js'
import { createLocalKodyLogParser, type DevEvent } from './dev-events.js'
import { localKodyStateDirEnvVar } from './dev-registry.js'
import { devWorkDirPrefix, startProcessReaper } from './process-reaper.js'
import { devRuntimeContractTag } from './runtime-contract.js'

const execFileAsync = promisify(execFile)

function isWasmFilePath(path: string) {
	return path.toLowerCase().endsWith('.wasm')
}

async function runLocalSyncGit(
	dir: string,
	args: Array<string>,
	extraEnv?: Record<string, string>,
) {
	await execFileAsync('git', args, {
		cwd: dir,
		maxBuffer: 64 * 1024 * 1024,
		env: packageGitEnv(extraEnv),
	})
}

const devRuntimePackageName = '@kodycodes/dev-runtime'

export { localKodyStateDirEnvVar }

export function localKodyStateDir(
	root: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const override = env[localKodyStateDirEnvVar]
	if (override) return resolve(override)
	return join(
		userCacheDir(env),
		'dev-state',
		createHash('sha256').update(root).digest('hex').slice(0, 16),
	)
}

/** Structural type of `@kodycodes/dev-runtime` so the CLI never imports it statically. */
export type DevRuntimeModule = {
	startDevRuntime: (input: {
		stateDir: string
		port?: number
		username: string
		packageAppPort?: number
		waitForJobCompletion?: boolean
		simulation?: {
			storageLatencyMs?: number
			coldIsolates?: boolean
			clockOffsetMs?: number
		}
		onSpawn?: (pid: number) => void
		onExit?: (pid: number) => void
		onStatus?: (message: string) => void
		onLog?: (line: {
			source: string
			stream: 'stdout' | 'stderr'
			line: string
		}) => void
	}) => Promise<{
		origin: string
		username: string
		apiToken: string
		sessionCookie: string
		listOutbox: () => Promise<unknown>
		close: () => Promise<void>
	}>
}

export type LocalKody = Awaited<ReturnType<DevRuntimeModule['startDevRuntime']>>

function cachedDevRuntimeRoot(cacheDir: string, version: string) {
	return join(cacheDir, 'deps', 'dev-runtime', version)
}

function installedEntry(root: string): string | null {
	const entry = join(
		root,
		'node_modules',
		'@kodycodes',
		'dev-runtime',
		'dist',
		'index.js',
	)
	return existsSync(entry) ? entry : null
}

/** A monorepo checkout builds the runtime in place (`npm run build -w @kodycodes/dev-runtime`). */
function monorepoEntry(): string | null {
	let dir = dirname(fileURLToPath(import.meta.url))
	for (let depth = 0; depth < 5; depth += 1) {
		const entry = join(dir, 'dev-runtime', 'dist', 'index.js')
		if (existsSync(entry)) return entry
		dir = dirname(dir)
	}
	return null
}

/** The version a checkout build carries until semantic-release stamps it. */
const unreleasedVersion = '0.0.0-semantically-released'

const exactRuntimeVersion = /^\d+\.\d+\.\d+$/

export async function resolveDevRuntimeTag(env: NodeJS.ProcessEnv) {
	const args = [
		'view',
		`${devRuntimePackageName}@${devRuntimeContractTag}`,
		'version',
		'--no-json',
		'--prefer-online',
		'--fetch-retries=0',
		'--fetch-timeout=5000',
	]
	const installEnv = npmInstallEnv(env)
	const launch =
		process.platform === 'win32'
			? windowsFileLaunch('npm', args, installEnv)
			: { file: 'npm', argv: args, verbatim: false }
	const cwd = await mkdtemp(join(tmpdir(), 'kody-dev-runtime-view-'))
	try {
		await writeFile(join(cwd, 'package.json'), '{"private":true}\n')
		const { stdout } = await execFileAsync(launch.file, launch.argv, {
			cwd,
			env: installEnv,
			timeout: 6000,
			windowsHide: true,
			windowsVerbatimArguments: launch.verbatim,
		})
		return stdout.trim()
	} finally {
		await rm(cwd, { recursive: true, force: true })
	}
}

export async function ensureDevRuntime(
	input: {
		env?: NodeJS.ProcessEnv
		version?: string
		onInstall?: (spec: string) => void
		installInto?: (stagingDir: string, spec: string) => Promise<void>
		resolveTag?: typeof resolveDevRuntimeTag
	} = {},
): Promise<string> {
	const env = input.env ?? process.env
	if (env.KODY_DEV_RUNTIME_DIR) {
		const entry = join(resolve(env.KODY_DEV_RUNTIME_DIR), 'dist', 'index.js')
		if (existsSync(entry)) return entry
	}
	if (!input.installInto) {
		const local = monorepoEntry()
		if (local) return local
	}
	const cliVersion = readPackageVersion()
	const contract =
		input.version === undefined &&
		(cliVersion !== unreleasedVersion || input.resolveTag !== undefined)
	const cacheDir = userCacheDir(env)
	const contractFile = cachedDevRuntimeRoot(
		cacheDir,
		`${devRuntimeContractTag}.txt`,
	)
	const previous = contract
		? (await readFile(contractFile, 'utf8').catch(() => '')).trim()
		: ''
	const fallback = exactRuntimeVersion.test(previous)
		? installedEntry(cachedDevRuntimeRoot(cacheDir, previous))
		: null
	let version = input.version ?? (contract ? devRuntimeContractTag : cliVersion)
	let root = cachedDevRuntimeRoot(cacheDir, version)
	let spec = `${devRuntimePackageName}@${version}`
	try {
		if (contract) {
			const resolved = await (input.resolveTag ?? resolveDevRuntimeTag)(env)
			if (!exactRuntimeVersion.test(resolved)) {
				throw new Error(`Invalid version for ${spec}: ${resolved}`)
			}
			version = resolved
			root = cachedDevRuntimeRoot(cacheDir, version)
			spec = `${devRuntimePackageName}@${version}`
		}
		if (!installedEntry(root)) {
			await installCacheDirOnce({
				root,
				installed: (dir) => installedEntry(dir) !== null,
				missing: 'the runtime entry',
				onInstall: () => input.onInstall?.(spec),
				install: async (staging) => {
					if (input.installInto) await input.installInto(staging, spec)
					else await npmInstall(staging, version, env)
				},
			})
		}
	} catch (error) {
		if (fallback) return fallback
		const { npmOutput: output, stderr } = error as {
			npmOutput?: unknown
			stderr?: unknown
		}
		const npmOutput = String(output ?? stderr ?? '')
		const [scope, name] = devRuntimePackageName.slice(1).split('/')
		const runtimeNotFound = new RegExp(
			`(No matching version found for|404 Not Found - GET \\S*|404\\s+'?)\\s*@${scope}(/|%2f)${name}\\b`,
			'i',
		)
		const registry = runtimeNotFound.test(npmOutput)
			? 'missing'
			: /\b(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN)\b/.test(
						npmOutput,
				  )
				? 'unreachable'
				: 'error'
		throw new StructuredCliError({
			code: 'bundle_failed',
			message:
				registry === 'missing'
					? version === unreleasedVersion
						? `${spec} is an unreleased checkout version and is not on npm.`
						: `${spec} is not on npm yet (release still propagating).`
					: `Could not install ${spec} for kody dev (${error instanceof Error ? error.message : String(error)}).`,
			target: 'mock',
			where: root,
			fix:
				registry === 'missing'
					? version === unreleasedVersion
						? `This CLI is built from a checkout, so no matching runtime is published. Build the in-repo runtime (npm run build -w ${devRuntimePackageName}) or set KODY_DEV_RUNTIME_DIR to a directory holding dist/index.js.`
						: 'Retry in a few minutes or pin the previous CLI version.'
					: registry === 'unreachable'
						? `Connect to the network and retry so the CLI can install ${spec} into the Kody cache (${dirname(root)}).`
						: `Check the npm install error above and retry installing ${spec} into the Kody cache (${dirname(root)}).`,
			details: { package: spec, cacheDir: root },
		})
	}
	const entry = installedEntry(root)
	if (!entry) throw new Error(`${spec} is missing from ${root} after install.`)
	if (contract && previous !== version) {
		const staging = await mkdtemp(`${contractFile}-`)
		try {
			const file = join(staging, 'version')
			await writeFile(file, version)
			await rename(file, contractFile)
		} finally {
			await rm(staging, { recursive: true, force: true })
		}
	}
	return entry
}

async function npmInstall(
	stagingDir: string,
	version: string,
	env: NodeJS.ProcessEnv,
) {
	await writeFile(
		join(stagingDir, 'package.json'),
		`${JSON.stringify({ name: 'kody-dev-runtime-cache', private: true, dependencies: { [devRuntimePackageName]: version } }, null, 2)}\n`,
	)
	const args = [
		'install',
		'--omit=dev',
		'--no-audit',
		'--no-fund',
		'--no-update-notifier',
		'--no-progress',
	]
	const installEnv = npmInstallEnv(env)
	const launch =
		process.platform === 'win32'
			? windowsFileLaunch('npm', args, installEnv)
			: { file: 'npm', argv: args, verbatim: false }
	await new Promise<void>((done, fail) => {
		const child = spawn(launch.file, launch.argv, {
			cwd: stagingDir,
			env: installEnv,
			windowsHide: true,
			windowsVerbatimArguments: launch.verbatim,
			stdio: ['ignore', 'ignore', 'pipe'],
		})
		let stderr = ''
		child.stderr?.on('data', (chunk: Buffer) => {
			stderr = (stderr + chunk.toString('utf8')).slice(-64_000)
		})
		const timer = setTimeout(() => {
			child.kill('SIGTERM')
			fail(new Error('npm install timed out after 600s'))
		}, 600_000)
		child.on('error', (error) => {
			clearTimeout(timer)
			fail(error)
		})
		child.on('close', (code) => {
			clearTimeout(timer)
			if (code === 0) done()
			else
				fail(
					Object.assign(
						new Error(stderr.trim().split('\n').at(-1) ?? `npm exited ${code}`),
						{ npmOutput: stderr },
					),
				)
		})
	})
}

export { localUsernameFor }

export async function startLocalKody(input: {
	manifest: KodyPackageManifest
	/** Port package apps are reached on (the `kody dev` proxy port). */
	packageAppPort: number
	waitForJobCompletion?: boolean
	env?: NodeJS.ProcessEnv
	simulation?: Parameters<DevRuntimeModule['startDevRuntime']>[0]['simulation']
	passthroughHosts?: ReadonlyArray<string>
	allowPrivateNetwork?: boolean
	onStatus?: (message: string) => void
	/** Worker `console.error` lines as dev log events (also kept in `runtime.log`). */
	onEvent?: (event: DevEvent) => void
}): Promise<LocalKody> {
	const entry = await ensureDevRuntime({
		env: input.env,
		onInstall: (spec) =>
			input.onStatus?.(
				`Installing ${spec} into the Kody cache (first kody dev only)...`,
			),
	})
	const runtime = (await import(pathToFileURL(entry).href)) as DevRuntimeModule
	// Outside the package root so local state never lands in the saved tree.
	const stateDir = localKodyStateDir(input.manifest.root, input.env)
	await mkdir(stateDir, { recursive: true })
	const log = createWriteStream(join(stateDir, 'runtime.log'), { flags: 'a' })
	input.onStatus?.(
		'Starting local Kody (real workers, local D1 and Durable Objects)...',
	)
	const gateway = await resolveMockFetchGateway({
		target: 'mock',
		packageRoot: input.manifest.root,
		passthroughHosts: input.passthroughHosts,
		allowPrivateNetwork: input.allowPrivateNetwork,
	})
	// Kills the wrangler groups if this process dies before close() runs.
	const reaper =
		process.platform === 'win32'
			? null
			: await startProcessReaper({
					workDir: await mkdtemp(join(tmpdir(), devWorkDirPrefix)),
				})
	let outbound: Awaited<ReturnType<typeof startOutboundGateway>> | null = null
	try {
		outbound = gateway ? await startOutboundGateway(gateway) : null
		const onEvent = input.onEvent
		const errorLogs = onEvent ? createLocalKodyLogParser(onEvent) : null
		const kody = await runtime.startDevRuntime({
			stateDir,
			username: localUsernameFor(input.manifest),
			packageAppPort: input.packageAppPort,
			waitForJobCompletion: input.waitForJobCompletion,
			...(input.simulation ? { simulation: input.simulation } : {}),
			...(outbound ? { outboundUrl: outbound.url } : {}),
			onStatus: input.onStatus,
			onLog: (line) => {
				log.write(`[${line.source}] ${line.line}\n`)
				if (line.source === 'wrangler') errorLogs?.push(line.line)
			},
			onSpawn: (pid) => reaper?.trackGroup(pid),
			onExit: (pid) => reaper?.untrackGroup(pid),
		})
		return {
			...kody,
			close: async () => {
				await kody.close()
				errorLogs?.flush()
				reaper?.close()
				await outbound?.close()
			},
		}
	} catch (error) {
		reaper?.close()
		await outbound?.close()
		throw localKodyStartError(error, input.manifest)
	}
}

function localKodyStartError(error: unknown, manifest: KodyPackageManifest) {
	const inUse = error as {
		code?: unknown
		ownerPid?: unknown
		stateDir?: unknown
	}
	if (inUse?.code !== 'dev_state_in_use') return error
	return new StructuredCliError({
		code: 'dev_state_in_use',
		message: `Local Kody for ${manifest.name} is already open in process ${String(inUse.ownerPid)} (a \`kody dev --target mock\` or another mock execute for this package), and its local state can only be open once.`,
		where: String(inUse.stateDir),
		fix: `Wait for that process to finish starting or exit, then retry: \`kody execute --local --target mock\` attaches to a running \`kody dev --target mock\` once it is listening. Or stop it with \`kill ${String(inUse.ownerPid)}\`.`,
		target: 'mock',
	})
}

/**
 * Package outbound fetch on the local workers lands here and runs through the
 * same `.kody/mocks.ts` gateway as the rest of `--target mock`, so it never
 * reaches a third-party service unless `--passthrough` allows the host.
 */
async function startOutboundGateway(gateway: MockFetchGateway) {
	const server = createServer((req, res) => {
		const chunks: Array<Buffer> = []
		req.on('data', (chunk: Buffer) => chunks.push(chunk))
		req.on('end', () => {
			void (async () => {
				let status = 200
				let body: unknown
				try {
					const request = JSON.parse(Buffer.concat(chunks).toString('utf8'))
					body = await gateway.handle({ request })
				} catch (error) {
					status = 502
					body = {
						error: error instanceof Error ? error.message : String(error),
					}
				}
				res.writeHead(status, { 'content-type': 'application/json' })
				res.end(JSON.stringify(body))
			})()
		})
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const { port } = server.address() as AddressInfo
	return {
		url: `http://127.0.0.1:${port}/`,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections()
				server.close(() => resolve())
			}),
	}
}

/**
 * `name=value` of each cookie local Kody sets for `host`. node:http because
 * fetch cannot send a Host other than the address it connects to.
 */
function readSetCookies(input: { origin: string; host: string; path: string }) {
	return new Promise<Array<string>>((resolve, reject) => {
		const request = httpRequest(
			new URL(input.path, input.origin),
			{ headers: { host: input.host } },
			(response) => {
				response.resume()
				resolve(
					(response.headers['set-cookie'] ?? [])
						.map((cookie) => cookie.split(';')[0]!.trim())
						.filter((pair) => !pair.endsWith('=')),
				)
			},
		)
		request.on('error', reject)
		request.end()
	})
}

/** Saves the working tree into local Kody through the real packageSave route. */
export function createLocalKodyUpstream(input: {
	kody: LocalKody
	manifest: KodyPackageManifest
	/** Leave package jobs on their real schedule (`kody dev --run-jobs`). */
	runJobs?: boolean
	fetchFn?: typeof fetch
	/** A save went through but left something for the person to do. */
	onWarning?: (message: string) => void
}): LocalKodyUpstream {
	const fetchFn = input.fetchFn ?? fetch
	let packageId: string | null = null
	const savedIds = new Map<string, string>()
	const savedHashes = new Map<string, string>()
	let watchPaths: ReadonlyArray<string> = []
	// The same capability proxy `kody execute --local` uses, so each call runs
	// the real capability handler on the local stack.
	const call = async (operation: string, args: unknown): Promise<unknown> => {
		for (let attempt = 0; ; attempt++) {
			const response = await fetchFn(
				`${input.kody.origin}/v1/capability-proxy/call`,
				{
					method: 'POST',
					redirect: 'error',
					headers: {
						authorization: `Bearer ${input.kody.apiToken}`,
						'content-type': 'application/json',
						...cliApiHeaders(),
					},
					body: JSON.stringify({ path: ['kody', operation], args: [args] }),
				},
			)
			const body = (await response.json().catch(() => null)) as {
				result?: unknown
				error?: {
					code?: string
					message?: string
					details?: { code?: unknown }
				}
			} | null
			// Wrangler can lose a poll response while the publish keeps running.
			if (
				operation === 'packageRunResult' &&
				response.status === 500 &&
				!body &&
				attempt < 3
			) {
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
				continue
			}
			if (!response.ok || !body || 'error' in body) {
				throw new StructuredCliError({
					code: 'dev_local_call_failed',
					message: `Local Kody ${operation} failed (HTTP ${response.status}): ${body?.error?.message ?? 'no response body'}`,
					target: 'mock',
					...(typeof body?.error?.details?.code === 'string'
						? { details: { reason: body.error.details.code } }
						: {}),
				})
			}
			return body.result
		}
	}
	const pauseJobs = async () => {
		const listed = (await call('jobList', {})) as {
			jobs?: Array<{ id: string; enabled: boolean }>
		}
		for (const job of listed.jobs ?? []) {
			if (job.enabled) await call('jobUpdate', { id: job.id, enabled: false })
		}
	}
	// Local subscriptions are on by default so `kody dev emit` and package
	// events reach their handlers; enabling them touches nothing outside.
	// Inbound email is the exception: it runs only for a sender someone
	// approves, so until then the app still serves and the save says how.
	const warned = new Set<string>()
	const enableSubscriptions = async (id: string) => {
		for (const topic of Object.keys(input.manifest.subscriptions ?? {})) {
			try {
				await call('enablementEnable', {
					packageId: id,
					triggerKind: 'subscription',
					triggerName: topic,
				})
			} catch (error) {
				if (
					!(error instanceof StructuredCliError) ||
					error.details?.reason !== 'email_approval_required'
				) {
					throw error
				}
				const message = `Subscription "${topic}" stays off in local Kody until you approve a sender; the app still serves. ${error.message.replace(/^[\s\S]*?failed \(HTTP \d+\): /, '')}`
				if (warned.has(message)) continue
				warned.add(message)
				input.onWarning?.(message)
			}
		}
	}
	const save = async (request: {
		name: string
		root: string
		files: Array<{ path: string; content: string }>
		binaryPaths: Array<string>
		packageId: string | undefined
		what: string
	}) => {
		const remote = (await call('packageGetGitRemote', {
			...(request.packageId
				? { package_id: request.packageId }
				: { name: request.name, create: true }),
			scope: 'write',
		})) as {
			package_id?: string
			remote?: string
			git_extra_header?: string
		}
		const targetPackageId = remote.package_id ?? request.packageId
		if (!targetPackageId || !remote.remote || !remote.git_extra_header) {
			throw new Error(
				`Saving ${request.what} into local Kody failed: packageGetGitRemote did not return a remote.`,
			)
		}
		const stageDir = await mkdtemp(join(tmpdir(), 'kody-local-sync-'))
		try {
			for (const file of request.files) {
				const dest = join(stageDir, file.path)
				await mkdir(dirname(dest), { recursive: true })
				await writeFile(dest, file.content, 'utf8')
			}
			for (const binaryPath of request.binaryPaths) {
				const dest = join(stageDir, binaryPath)
				await mkdir(dirname(dest), { recursive: true })
				await copyFile(join(request.root, binaryPath), dest)
			}
			const noLfsFilterArgs = [
				'-c',
				'filter.lfs.clean=',
				'-c',
				'filter.lfs.smudge=',
				'-c',
				'filter.lfs.process=',
				'-c',
				'filter.lfs.required=false',
			]
			const noHooksArgs = [
				'-c',
				`core.hooksPath=${join(stageDir, '.git', 'kody-no-hooks')}`,
			]
			await runLocalSyncGit(stageDir, ['init', '-q', '-b', 'main'])
			// Every file in stageDir was already selected by collectPackageCheckFiles
			// (which includes tracked files matching .gitignore), so force-add all of
			// them and disable LFS clean filters so checked-out .wasm bytes stay raw.
			await runLocalSyncGit(stageDir, [
				...noLfsFilterArgs,
				'add',
				'--force',
				'-A',
			])
			await runLocalSyncGit(stageDir, [
				...noLfsFilterArgs,
				...noHooksArgs,
				'-c',
				'user.name=kody dev',
				'-c',
				'user.email=dev@kody.localhost',
				'-c',
				'commit.gpgsign=false',
				'commit',
				'-q',
				'-m',
				'kody dev sync',
			])
			await runLocalSyncGit(
				stageDir,
				[
					...noHooksArgs,
					'-c',
					'credential.helper=',
					'push',
					'--force',
					'--quiet',
					remote.remote,
					'HEAD:refs/heads/main',
				],
				{
					GIT_TERMINAL_PROMPT: '0',
					GIT_CONFIG_COUNT: '1',
					GIT_CONFIG_KEY_0: 'http.extraHeader',
					GIT_CONFIG_VALUE_0: remote.git_extra_header,
				},
			)
		} finally {
			await rm(stageDir, { recursive: true, force: true })
		}
		let publishResult = (await call('packagePublishExternalPush', {
			package_id: targetPackageId,
			allow_force: true,
			confirm_destructive_overwrite: true,
		})) as Record<string, unknown>
		if (
			publishResult.status === 'dispatched' &&
			typeof publishResult.workflow_id === 'string'
		) {
			const workflowId = publishResult.workflow_id
			for (;;) {
				const run = (await call('packageRunResult', {
					workflow_id: workflowId,
				})) as {
					status?: string | null
					result?: Record<string, unknown> | null
					last_error?: string | null
				}
				// A refused publish ends errored and still stores its full answer;
				// last_error only summarizes it.
				if (run.result) {
					publishResult = run.result
					break
				}
				if (
					run.status === 'errored' ||
					run.status === 'terminated' ||
					run.status === 'cancelled'
				) {
					throw new Error(
						`Saving ${request.what} into local Kody failed: ${run.last_error ?? `publish ${run.status}`}`,
					)
				}
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
			}
		}
		if (
			publishResult.status !== 'published' &&
			publishResult.status !== 'already_published'
		) {
			throw new Error(
				`Saving ${request.what} into local Kody failed: ${publishRefusalMessage(publishResult)}`,
			)
		}
		return targetPackageId
	}
	return {
		origin: input.kody.origin,
		username: input.kody.username,
		appSessionCookie: async ({ rootMounted }) => {
			// The sign-in a browser does: Kody hands its session off to the app's
			// host, which answers with that host's own session cookie.
			const open = new URL(
				buildPackageAppOpenPath({
					username: input.kody.username,
					kodyId: input.manifest.kodyId,
				}),
				input.kody.origin,
			)
			if (rootMounted) open.searchParams.set(packageAppHostEntryQueryParam, '1')
			const handoff = await fetchFn(open, {
				redirect: 'manual',
				headers: { cookie: input.kody.sessionCookie },
			})
			const location = handoff.headers.get('location')
			const target = location ? new URL(location, open) : null
			const cookies = target
				? await readSetCookies({
						origin: input.kody.origin,
						host: target.host,
						path: `${target.pathname}${target.search}`,
					})
				: []
			if (cookies.length === 0) {
				throw new Error(
					`Local Kody did not sign in to the app${target ? ` at ${target.origin}` : ''} (HTTP ${handoff.status}).`,
				)
			}
			return cookies.join('; ')
		},
		listOutbox: () => input.kody.listOutbox(),
		packageId: () => packageId,
		call,
		sync: async () => {
			const trees = new Map<string, PackageCheckFiles>()
			const readTree = async (root: string) => {
				let tree = trees.get(root)
				if (!tree) {
					tree = await collectPackageCheckFiles(root, {
						includeBinaryContents: false,
					})
					trees.set(root, tree)
				}
				return tree
			}
			// The same dep map `kody execute --local` binds from: each mapped dep
			// is saved under its mapped name before anything that imports it.
			const deps = await listMappedLocalDeps({
				selfManifest: input.manifest,
				listImports: async (root) =>
					listTreeImports((await readTree(root)).files),
			})
			const packages = [
				...deps.map((dep) => ({
					name: dep.name,
					root: dep.manifest.root,
					rename: dep.manifest.name !== dep.name,
					assetsDir: dep.manifest.app?.assets ?? null,
				})),
				{
					name: input.manifest.name,
					root: input.manifest.root,
					rename: false,
					assetsDir: input.manifest.app?.assets ?? null,
				},
			]
			// Watched before saving, so fixing a dep that failed to save rebuilds.
			// The root's dep map sits under `.kody/`, which the root watch skips.
			const depFiles = [join(input.manifest.root, localDepsRelativePath)]
			for (const dep of deps) {
				const tree = await readTree(dep.manifest.root)
				depFiles.push(
					...Object.keys(tree.files).map((path) =>
						join(dep.manifest.root, path),
					),
					...Object.keys(tree.binaryFiles)
						.filter(isWasmFilePath)
						.map((path) => join(dep.manifest.root, path)),
				)
			}
			watchPaths = depFiles
			// Checked after watching, so fixing the mapping rebuilds.
			assertDepsInAppScope(input.manifest, deps)
			let changed = false
			for (const pkg of packages) {
				const tree = await readTree(pkg.root)
				const wasmBinaryPaths = Object.keys(tree.binaryFiles)
					.filter(isWasmFilePath)
					.sort()
				const omitAssets = await servesAssetsFromDiskOnly(pkg, tree)
				const files = Object.entries(tree.files).map(([path, content]) => ({
					path,
					content:
						path === 'package.json' && (pkg.rename || omitAssets)
							? prepareLocalPackageJson(content, {
									renameTo: pkg.rename ? pkg.name : null,
									omitAssets,
								})
							: content,
				}))
				const hasher = createHash('sha256').update(JSON.stringify(files))
				for (const wasmPath of wasmBinaryPaths) {
					hasher.update(wasmPath)
					hasher.update(await readFile(join(pkg.root, wasmPath)))
				}
				const hash = hasher.digest('hex')
				// Unchanged deps are not re-saved. Once one changes, everything
				// after it (its dependents) is, so none keeps a stale copy.
				const isRoot = pkg.root === input.manifest.root
				if (!isRoot && !changed && savedHashes.get(pkg.name) === hash) continue
				changed = true
				// Forgotten until the save lands, so a failed package and its
				// dependents all re-save on the next sync.
				savedHashes.delete(pkg.name)
				const what = isRoot
					? 'the working tree'
					: `mapped local dep ${pkg.name} (${pkg.root})`
				const id = await save({
					name: pkg.name,
					root: pkg.root,
					files,
					binaryPaths: wasmBinaryPaths,
					packageId: savedIds.get(pkg.name),
					what,
				}).catch((error: unknown) => {
					throw withUnmappedDepTip(error, input.manifest)
				})
				savedIds.set(pkg.name, id)
				savedHashes.set(pkg.name, hash)
			}
			packageId = savedIds.get(input.manifest.name) ?? packageId
			// Saving re-syncs package jobs onto the real local scheduler. They only
			// fire on schedule with --run-jobs; otherwise `kody dev job` runs them.
			if (!input.runJobs) await pauseJobs()
			if (packageId) await enableSubscriptions(packageId)
		},
		watchPaths: () => watchPaths,
	}
}

/**
 * Local Kody starts with an empty org, so an import of a package in the app's
 * own scope is missing unless the app maps a local checkout of it.
 */
function withUnmappedDepTip(error: unknown, manifest: KodyPackageManifest) {
	if (!(error instanceof Error)) return error
	const missing = /Saved package "(@[^"/]+\/[^"]+)" was not found/.exec(
		error.message,
	)?.[1]
	const scope = localUsernameFor(manifest)
	if (!missing || missing.slice(1).split('/')[0]?.toLowerCase() !== scope) {
		return error
	}
	return new Error(
		`${error.message}\nTip: kody dev saves into an empty local @${scope}, so ${missing} is there only if this package maps it. Map it in .kody/deps.json (or package.json#kody.localDeps) to a local checkout of ${missing}, then save again.`,
		{ cause: error },
	)
}

/**
 * Local Kody saves into the app's own account, and like hosted Kody that only
 * accepts packages in its scope, so a mapped dep from another scope stops the
 * sync before anything is saved.
 */
function assertDepsInAppScope(
	manifest: KodyPackageManifest,
	deps: ReadonlyArray<{ name: string; manifest: KodyPackageManifest }>,
) {
	const scope = localUsernameFor(manifest)
	const foreign = deps.filter((dep) => localUsernameFor(dep) !== scope)
	if (foreign.length === 0) return
	const lines = foreign.map((dep) => {
		const leaf = dep.name.split('/').at(-1)
		return `- ${dep.name} (mapped to ${dep.manifest.root}): fork it into @${scope}, for example as @${scope}/${leaf}, then import and map that copy.`
	})
	throw new Error(
		[
			`Mapped local deps must be in the app's own scope (@${scope}). Local Kody can only save deps in the app's scope, like hosted Kody, where imports resolve only within the caller's org.`,
			...lines,
		].join('\n'),
	)
}

const sourceModulePattern = /\.[cm]?[jt]sx?$/

/** `kody:@` specifiers the source modules in a package tree import. */
async function listTreeImports(files: Record<string, string>) {
	const found = new Set<string>()
	for (const [path, source] of Object.entries(files)) {
		if (!sourceModulePattern.test(path) || /\.d\.[cm]?ts$/.test(path)) continue
		const code = await lexableModuleSource(path, source).catch(() => null)
		if (code === null) continue
		for (const specifier of await listSavedPackageImports(code)) {
			found.add(specifier)
		}
	}
	return [...found]
}

/**
 * Adjusts the copy of `package.json` saved to local Kody over loopback Git:
 * renames mapped deps to the name importers use (with matching `kody.id`), and
 * omits `kody.app.assets` for binary-only or generated files served directly
 * from disk by `kody dev`.
 */
function prepareLocalPackageJson(
	content: string,
	options: { renameTo: string | null; omitAssets: boolean },
) {
	try {
		const pkg = JSON.parse(content) as Record<string, unknown>
		const next: Record<string, unknown> = { ...pkg }
		let kody =
			pkg.kody && typeof pkg.kody === 'object'
				? { ...(pkg.kody as Record<string, unknown>) }
				: null
		if (options.renameTo) {
			next.name = options.renameTo
			if (kody && 'id' in kody) {
				kody.id = options.renameTo.split('/').at(-1)
			}
		}
		if (options.omitAssets && kody?.app && typeof kody.app === 'object') {
			const { assets: _omitted, ...restApp } = kody.app as Record<
				string,
				unknown
			>
			kody = { ...kody, app: restApp }
			// The publish-only script needs its asset declaration. The dev
			// server already has the built files and runs its own prebuild.
			if (
				pkg.scripts &&
				typeof pkg.scripts === 'object' &&
				Object.hasOwn(pkg.scripts, assetBuildScript)
			) {
				const { [assetBuildScript]: _build, ...scripts } =
					pkg.scripts as Record<string, unknown>
				next.scripts = scripts
			}
		}
		if (kody) next.kody = kody
		return `${JSON.stringify(next, null, '\t')}\n`
	} catch {
		return content
	}
}

async function servesAssetsFromDiskOnly(
	pkg: { root: string; assetsDir: string | null },
	tree: PackageCheckFiles,
) {
	if (!pkg.assetsDir) return false
	const normalized = normalizePackageAppAssetsPath(pkg.assetsDir)
	const underAssets = (path: string) => path.startsWith(`${normalized}/`)
	if (!normalized || Object.keys(tree.files).some(underAssets)) return false
	if (Object.keys(tree.binaryFiles).some(underAssets)) return true
	const { validateDevAssets } = await import('../publish-assets.js')
	await validateDevAssets(pkg.root, normalized)
	return true
}

/** Default added latency for a bare `--simulate-latency`, in ms. */
export const defaultSimulatedStorageLatencyMs = 25

/** Parses `--simulate-latency [--latency-ms <n>]`, `--cold` and `--clock`. */
export function parseDevSimulation(input: {
	simulateLatency?: string | boolean
	latencyMs?: string | boolean
	cold?: string | boolean
	clock?: string | boolean
	now?: number
}) {
	const simulation: {
		storageLatencyMs?: number
		coldIsolates?: boolean
		clockOffsetMs?: number
	} = {}
	if (input.simulateLatency === true || typeof input.latencyMs === 'string') {
		const raw =
			typeof input.latencyMs === 'string' ? input.latencyMs.trim() : ''
		const ms = raw === '' ? defaultSimulatedStorageLatencyMs : Number(raw)
		if (!Number.isSafeInteger(ms) || ms < 0) {
			throw new StructuredCliError({
				code: 'invalid_flag',
				message: `--latency-ms expects whole milliseconds, got ${JSON.stringify(raw)}.`,
				target: 'mock',
			})
		}
		if (ms > 0) simulation.storageLatencyMs = ms
	}
	if (input.cold === true) simulation.coldIsolates = true
	if (typeof input.clock === 'string' && input.clock.trim() !== '') {
		const raw = input.clock.trim()
		const offset = /^[+-]?\d+$/.test(raw)
			? Number(raw)
			: Date.parse(raw) - (input.now ?? Date.now())
		if (!Number.isSafeInteger(offset)) {
			throw new StructuredCliError({
				code: 'invalid_flag',
				message: `--clock expects an ISO date or an offset in ms, got ${JSON.stringify(raw)}.`,
				target: 'mock',
			})
		}
		if (offset !== 0) simulation.clockOffsetMs = offset
	}
	return Object.keys(simulation).length > 0 ? simulation : undefined
}
