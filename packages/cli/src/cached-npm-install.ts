/**
 * Install pinned npm packages into the Kody user cache on demand, for tools
 * the CLI only needs on some paths (MSW for `--target mock`, the browser
 * stack for `kody app check`). Nothing is installed into the user project or
 * the global prefix, and nothing becomes a CLI install-time dependency.
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { windowsFileLaunch } from './execution-context/windows-command.js'

/** True when every package in `names` has a `package.json` under `root`. */
export function cachedPackagesInstalled(
	root: string,
	names: ReadonlyArray<string>,
): boolean {
	return names.every((name) =>
		existsSync(join(root, 'node_modules', name, 'package.json')),
	)
}

/**
 * Install `dependencies` into `root` (`root/node_modules/...`) unless they are
 * already there, through {@link installCacheDirOnce}.
 * Throws a plain Error naming the reason; callers wrap it in their own fix.
 */
export async function ensureCachedNpmPackages(input: {
	root: string
	dependencies: Record<string, string>
	env: NodeJS.ProcessEnv
	timeoutMs?: number
	/** Called once when an install is about to start. */
	onInstall?: () => void
	/** Replaces `npm install` into the staging directory. */
	installInto?: (stagingDir: string) => Promise<void>
}): Promise<void> {
	const names = Object.keys(input.dependencies)
	await installCacheDirOnce({
		root: input.root,
		installed: (dir) => cachedPackagesInstalled(dir, names),
		missing: `${names.join(', ')} package.json`,
		onInstall: input.onInstall,
		install: async (staging) => {
			if (input.installInto) {
				await input.installInto(staging)
			} else {
				await npmInstallInto({
					dir: staging,
					dependencies: input.dependencies,
					env: input.env,
					timeoutMs: input.timeoutMs ?? 120_000,
				})
			}
		},
	})
}

/** A lock whose holder never wrote its pid is abandoned after this long. */
const unreadableLockGraceMs = 30_000
/** No install takes this long, so an older lock is abandoned even if its pid was reused. */
const lockMaxAgeMs = 15 * 60_000
const lockPollMs = 100

/**
 * Fill the shared cache directory `root` exactly once across concurrent CLI
 * processes (several `kody dev` starts on a fresh machine). Installers take
 * `root.lock` (an atomic `mkdir` holding the owner pid), re-check `root`, and
 * install into a sibling staging dir that is renamed into place, so readers
 * only ever see a complete `root`, an installed `root` is never replaced, and
 * an interrupted install never leaves a half-filled cache. A lock whose owner
 * process is gone (or that outlived lockMaxAgeMs) is taken over, and an
 * installer that lost its lock that way never swaps `root`.
 */
export async function installCacheDirOnce(input: {
	root: string
	installed: (dir: string) => boolean
	/** What `installed` checks, for the error when an install misses it. */
	missing: string
	install: (stagingDir: string) => Promise<void>
	/** Called once when this process is about to install. */
	onInstall?: () => void
}): Promise<void> {
	if (input.installed(input.root)) return
	const parent = dirname(input.root)
	await mkdir(parent, { recursive: true })
	const lockDir = `${input.root}.lock`
	for (;;) {
		const lock = await acquireCacheDirLock(lockDir)
		try {
			if (input.installed(input.root)) return
			input.onInstall?.()
			const staging = await mkdtemp(
				join(parent, `.${input.root.split(/[\\/]/).at(-1) ?? 'deps'}-`),
			)
			try {
				await input.install(staging)
				if (!input.installed(staging)) {
					throw new Error(`install finished but ${input.missing} was missing`)
				}
				// A peer evicted this lock as abandoned (say the machine slept past
				// lockMaxAgeMs): leave `root` to the peer and wait on its lock.
				if (!(await lock.owned())) continue
				await rm(input.root, { recursive: true, force: true })
				await rename(staging, input.root)
			} finally {
				await rm(staging, { recursive: true, force: true }).catch(() => {})
			}
		} finally {
			await lock.release()
		}
		if (!input.installed(input.root)) {
			throw new Error(`cache move finished but ${input.missing} was missing`)
		}
		return
	}
}

async function acquireCacheDirLock(lockDir: string) {
	const ownerPath = join(lockDir, 'pid')
	const owner = `${process.pid} ${randomUUID()}`
	const owned = () =>
		readFile(ownerPath, 'utf8').then(
			(text) => text === owner,
			() => false,
		)
	for (;;) {
		try {
			await mkdir(lockDir)
			await writeFile(ownerPath, owner)
			return {
				owned,
				release: async () => {
					if (await owned()) await rm(lockDir, { recursive: true, force: true })
				},
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
		}
		if (await cacheDirLockAbandoned(lockDir)) {
			await removeAbandonedLock(lockDir)
			continue
		}
		await new Promise((resolve) => setTimeout(resolve, lockPollMs))
	}
}

/**
 * Only the waiter holding `lockDir.takeover` removes an abandoned lock, and it
 * re-checks under that guard, so a waiter that judged an earlier lock dead
 * never removes the live lock another waiter took after it.
 */
async function removeAbandonedLock(lockDir: string) {
	const guard = `${lockDir}.takeover`
	try {
		await mkdir(guard)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
		if (await lockOlderThan(guard, unreadableLockGraceMs)) {
			await rm(guard, { recursive: true, force: true })
		}
		return
	}
	try {
		if (await cacheDirLockAbandoned(lockDir)) {
			await rm(lockDir, { recursive: true, force: true })
		}
	} finally {
		await rm(guard, { recursive: true, force: true })
	}
}

async function cacheDirLockAbandoned(lockDir: string) {
	if (await lockOlderThan(lockDir, lockMaxAgeMs)) return true
	const pid = Number(
		(await readFile(join(lockDir, 'pid'), 'utf8').catch(() => '')).split(
			' ',
		)[0],
	)
	if (Number.isInteger(pid) && pid > 0) return !processAlive(pid)
	return await lockOlderThan(lockDir, unreadableLockGraceMs)
}

async function lockOlderThan(path: string, ageMs: number) {
	const created = await stat(path).then(
		(info) => info.mtimeMs,
		() => null,
	)
	return created !== null && Date.now() - created > ageMs
}

function processAlive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

async function npmInstallInto(input: {
	dir: string
	dependencies: Record<string, string>
	env: NodeJS.ProcessEnv
	timeoutMs: number
}): Promise<void> {
	await writeFile(
		join(input.dir, 'package.json'),
		`${JSON.stringify(
			{
				name: 'kody-cli-cache',
				private: true,
				dependencies: input.dependencies,
			},
			null,
			2,
		)}\n`,
	)
	const specs = Object.entries(input.dependencies)
		.map(([name, version]) => `${name}@${version}`)
		.join(' ')
	await new Promise<void>((resolve, reject) => {
		const installEnv = npmInstallEnv(input.env)
		const args = [
			'install',
			'--omit=dev',
			'--no-audit',
			'--no-fund',
			'--no-update-notifier',
			'--no-progress',
		]
		// Windows ships npm as npm.cmd, which spawn cannot run without cmd.exe.
		const launch =
			process.platform === 'win32'
				? windowsFileLaunch('npm', args, installEnv)
				: { file: 'npm', argv: args, verbatim: false }
		const child = spawn(launch.file, launch.argv, {
			cwd: input.dir,
			env: installEnv,
			windowsHide: true,
			windowsVerbatimArguments: launch.verbatim,
			// Ignore stdout so a full pipe buffer cannot hang npm; keep stderr
			// for the failure message.
			stdio: ['ignore', 'ignore', 'pipe'],
		})
		let stderr = ''
		child.stderr?.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8')
			if (stderr.length > 64_000) stderr = stderr.slice(-64_000)
		})
		const timer = setTimeout(() => {
			child.kill('SIGTERM')
			reject(
				new Error(
					`npm install ${specs} timed out after ${Math.round(input.timeoutMs / 1000)}s`,
				),
			)
		}, input.timeoutMs)
		child.on('error', (error) => {
			clearTimeout(timer)
			reject(
				new Error(
					`could not spawn npm (${error instanceof Error ? error.message : String(error)})`,
				),
			)
		})
		child.on('close', (code) => {
			clearTimeout(timer)
			if (code === 0) {
				resolve()
				return
			}
			const detail = stderr.trim().split('\n').at(-1) ?? `npm exited ${code}`
			reject(new Error(detail))
		})
	})
}

/**
 * Minimal env for the on-demand install: keep PATH/home/proxy/certs, drop user
 * `npm_config_*` so verbose/json logging cannot flood or change behavior.
 * Registry/cache overrides are re-applied when set (tests / offline mirrors).
 */
export function npmInstallEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const keep = new Set([
		'PATH',
		'HOME',
		'USERPROFILE',
		'TMPDIR',
		'TEMP',
		'TMP',
		'HTTP_PROXY',
		'HTTPS_PROXY',
		'NO_PROXY',
		'ALL_PROXY',
		'NODE_EXTRA_CA_CERTS',
		'SSL_CERT_FILE',
		'SSL_CERT_DIR',
		// Windows: npm.cmd needs cmd.exe, PATHEXT, and its per-user dirs.
		'PATHEXT',
		'SYSTEMROOT',
		'COMSPEC',
		'APPDATA',
		'LOCALAPPDATA',
	])
	const out: NodeJS.ProcessEnv = {}
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) continue
		if (keep.has(key.toUpperCase())) out[key] = value
	}
	if (env.npm_config_registry) out.npm_config_registry = env.npm_config_registry
	if (env.npm_config_cache) out.npm_config_cache = env.npm_config_cache
	if (env.NPM_CONFIG_REGISTRY) out.NPM_CONFIG_REGISTRY = env.NPM_CONFIG_REGISTRY
	if (env.NPM_CONFIG_CACHE) out.NPM_CONFIG_CACHE = env.NPM_CONFIG_CACHE
	return {
		...out,
		CI: 'true',
		npm_config_yes: 'true',
		npm_config_fund: 'false',
		npm_config_audit: 'false',
		npm_config_update_notifier: 'false',
		npm_config_loglevel: 'error',
		// Never install into a user project / global prefix.
		npm_config_global: 'false',
	}
}
