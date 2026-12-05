import { readFile, rm } from 'node:fs/promises'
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
		await assertDevStateIdle({ packageRoot, stateDir, env })
	}
	// Close SQLite handles first so the reset leaves no live connection to a
	// deleted file.
	closePackageSqlDbsForSession(input.sessionId)
	const sessionRoot = mockSessionRoot(input.sessionId, env)
	await rm(sessionRoot, { recursive: true, force: true, maxRetries: 5 })
	if (stateDir) {
		await rm(stateDir, { recursive: true, force: true, maxRetries: 5 })
	}
	input.onStatus?.(
		stateDir
			? `Reset mock storage: deleted the mock session store (${sessionRoot}) and this package's local Kody state (${stateDir}), including package storage.`
			: `Reset mock storage: deleted the mock session store (${sessionRoot}).`,
	)
}

async function assertDevStateIdle(input: {
	packageRoot: string
	stateDir: string
	env: NodeJS.ProcessEnv
}) {
	const running = await findRunningDevServer({
		root: input.packageRoot,
		target: 'mock',
		cacheDir: userCacheDir(input.env),
	})
	// The local Kody runtime claims its state directory with this pid file.
	const owner =
		running?.registration.pid ??
		Number.parseInt(
			await readFile(join(input.stateDir, 'runtime.pid'), 'utf8').catch(
				() => '',
			),
			10,
		)
	if (!running && !(owner > 0 && isProcessAlive(owner))) return
	throw new StructuredCliError({
		code: 'dev_state_in_use',
		message: `--reset-storage cannot delete this package's local Kody state while process ${owner} is using it: ${input.stateDir}`,
		fix: `Stop that process (kody dev or a one-shot execute, pid ${owner}), then run the command again with --reset-storage.`,
		target: 'mock',
	})
}
