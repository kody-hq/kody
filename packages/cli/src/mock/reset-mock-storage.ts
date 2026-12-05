import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { findRunningDevServer } from '../dev/dev-registry.js'
import { isProcessAlive } from '../dev/process-reaper.js'
import { loadPackageManifest } from '../package-manifest.js'
import { StructuredCliError } from '../structured-error.js'
import { userCacheDir } from '../workerd-binary.js'
import {
	closePackageSqlDbsForSession,
	mockSessionRoot,
} from './mock-storage.js'

/**
 * `--reset-storage` with `--target mock`, shared by `kody dev`, `execute`,
 * and `search`: deletes the mock session store and, inside a package
 * directory, that package's local Kody state (the dev-state directory with
 * package storage, local D1, and the local account). Every part is recreated
 * on the next start.
 */
export async function resetMockStorage(input: {
	sessionId: string
	env?: NodeJS.ProcessEnv
	cwd?: string
	onStatus?: (message: string) => void
}): Promise<void> {
	const env = input.env ?? process.env
	const packageRoot = await loadPackageManifest(input.cwd).then(
		(manifest) => manifest.root,
		() => null,
	)
	let stateDir: string | null = null
	if (packageRoot) {
		const { localKodyStateDir } = await import('../dev/local-kody.js')
		stateDir = localKodyStateDir(packageRoot, env)
		await claimDevState({ packageRoot, stateDir, env })
	}
	// Close SQLite handles first so the reset leaves no live connection to a
	// deleted file.
	closePackageSqlDbsForSession(input.sessionId)
	const sessionRoot = mockSessionRoot(input.sessionId, env)
	await rm(sessionRoot, { recursive: true, force: true, maxRetries: 5 })
	if (stateDir) {
		// Keep the pid claim until last so no runtime opens the store mid-reset.
		for (const entry of await readdir(stateDir)) {
			if (entry === pidFileName) continue
			await rm(join(stateDir, entry), {
				recursive: true,
				force: true,
				maxRetries: 5,
			})
		}
		await rm(stateDir, { recursive: true, force: true, maxRetries: 5 })
	}
	input.onStatus?.(
		stateDir
			? `Reset mock storage: deleted the mock session store (${sessionRoot}) and this package's local Kody state (${stateDir}), including package storage.`
			: `Reset mock storage: deleted the mock session store (${sessionRoot}).`,
	)
}

/** The local Kody runtime claims its state directory with this pid file. */
const pidFileName = 'runtime.pid'

async function claimDevState(input: {
	packageRoot: string
	stateDir: string
	env: NodeJS.ProcessEnv
}) {
	const running = await findRunningDevServer({
		root: input.packageRoot,
		target: 'mock',
		cacheDir: userCacheDir(input.env),
	})
	if (running) throw devStateInUse(input.stateDir, running.registration.pid)
	await mkdir(input.stateDir, { recursive: true })
	const file = join(input.stateDir, pidFileName)
	for (let attempt = 0; ; attempt++) {
		try {
			await writeFile(file, String(process.pid), { flag: 'wx' })
			return
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt > 0)
				throw error
		}
		const owner = Number.parseInt(
			await readFile(file, 'utf8').catch(() => ''),
			10,
		)
		if (owner > 0 && isProcessAlive(owner))
			throw devStateInUse(input.stateDir, owner)
		await rm(file, { force: true })
	}
}

function devStateInUse(stateDir: string, owner: number) {
	return new StructuredCliError({
		code: 'dev_state_in_use',
		message: `--reset-storage cannot delete this package's local Kody state while process ${owner} is using it: ${stateDir}`,
		fix: `Stop that process (kody dev or a one-shot execute, pid ${owner}), then run the command again with --reset-storage.`,
		target: 'mock',
	})
}
