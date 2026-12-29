import { startStripeMock } from '../e2e/stripe-mock-server.ts'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isRetryableD1LockMessage } from '@kody-internal/shared/d1-retry.ts'
import { startCloudflareMock } from '#worker/test-support/cloudflare-mock-server.ts'
import {
	defaultE2eWebServerPort,
	e2ePersistPathForPort,
	resetDisposableE2ePersist,
} from './check-stale-local-migrations.ts'
import {
	e2eCloudflareMockAccountId,
	writeE2eCloudflareMockState,
} from './e2e-cloudflare-mock-state.ts'
import { startMockArtifactsGitServer } from './mock-artifacts-git-server.ts'
import { isExecutedDirectly } from './node-runtime.ts'
import {
	describeChildExit,
	hasCurrentE2eMigrations,
} from './apply-local-app-migrations.ts'
import {
	signalChildProcessTree,
	spawnChildProcess,
	stopChildProcessTree,
} from './dev-process-utils.ts'
import { workerOriginForPort } from './dev-server.ts'
import {
	createDefaultEnsureDevDeps,
	hasKodyDevListeners,
	type ProcessIdentity,
} from './ensure-dev.ts'

export { defaultE2eWebServerPort }

export function resolveE2eWebServerPort(args: ReadonlyArray<string>) {
	// Vite keeps the last `--port`, in either form.
	let portArg: string | undefined
	for (const [index, arg] of args.entries()) {
		if (arg === '--port') portArg = args[index + 1]
		else if (arg.startsWith('--port=')) portArg = arg.slice('--port='.length)
	}
	return portArg && !portArg.startsWith('-') ? portArg : defaultE2eWebServerPort
}

export function resolveE2eWebServerHealthUrl(
	args: ReadonlyArray<string>,
	host = '127.0.0.1',
) {
	return `http://${host}:${resolveE2eWebServerPort(args)}/health`
}

/**
 * Setup takes minutes before Vite binds its strict port. A server left on the
 * port by an earlier run would answer Playwright's health check meanwhile, so
 * the suite would test that stale server instead of this checkout.
 */
export async function findE2eWebServerPortInUseMessage(
	port: number,
	host = '127.0.0.1',
) {
	const error = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
		const server = createServer()
		server.once('error', resolve)
		server.listen(port, host, () => server.close(() => resolve(null)))
	})
	if (!error) return null
	if (error.code !== 'EADDRINUSE') throw error
	return `Port ${port} is already in use, likely by an e2e web server from an earlier run. Stop it before running e2e, or set PLAYWRIGHT_BASE_URL to reuse a server on purpose.`
}

/**
 * Restart Vite only while the first process has never answered `/health`.
 * After Playwright starts specs, a crash must kill this wrapper so the
 * suite-level dead-server retry can start a fresh run.
 */
function formatUnhealthyOriginDevServerHint() {
	return 'An existing kody `dev:ensure` server is listening but /health is failing. Stop or restart that Vite/workerd process before `pnpm run test:e2e:run`; a crash-looping origin on 3742–3751 collides with the e2e web server (inspector / fetchWorkerExportTypes). A healthy origin can stay up — e2e isolates on port 3847 with its own persist dir and inspector disabled (#3731). Or set PLAYWRIGHT_BASE_URL to reuse a server.'
}

export async function findUnhealthyOriginDevServerMessage(input: {
	ports: ReadonlyArray<number>
	probeHealth: (origin: string) => Promise<boolean>
	listListenerPids: (port: number) => Array<number>
	readProcess: (pid: number) => ProcessIdentity | null
	protectedPids: ReadonlySet<number>
}) {
	for (const port of input.ports) {
		const hasListener = hasKodyDevListeners({
			...input,
			ports: [port],
		})
		if (!hasListener) continue
		if (await input.probeHealth(workerOriginForPort(port))) continue
		return formatUnhealthyOriginDevServerHint()
	}
	return null
}

export function shouldRetryE2eWebServerFirstStart(input: {
	allowRetry: boolean
	shuttingDown: boolean
	servedHealth: boolean
	exitCode: number | null
}) {
	return (
		input.allowRetry &&
		!input.shuttingDown &&
		!input.servedHealth &&
		(input.exitCode ?? 1) !== 0
	)
}

/**
 * The mock's 60s readiness budget can lapse on a busy VM (leftover `workerd
 * serve` processes from earlier validate runs, #3430). Each attempt spawns a
 * fresh wrangler with its own persist dir and token, so one retry does not
 * inherit a wedged first process. `playwright.config.ts` sizes the webServer
 * timeout for both attempts.
 */
export async function startCloudflareMockWithRetry<Mock>(input: {
	start: (token: string) => Promise<Mock>
	createToken: () => string
	log: (message: string) => void
}): Promise<Mock> {
	try {
		return await input.start(input.createToken())
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		input.log(
			`Mock Cloudflare did not start (${message.split('\n')[0]}); retrying once with a fresh process.`,
		)
		return await input.start(input.createToken())
	}
}

export type E2eMigrateRunResult = {
	status: number | null
	output: string
}

/**
 * Playwright's in-job webServer retry can start while the previous workerd
 * still holds `.wrangler/state/e2e` (`SQLITE_BUSY_RECOVERY`). Wipe that
 * disposable persist dir and retry migrate once so the shard does not fail
 * before any spec runs.
 */
export function shouldRetryE2eMigrate(input: {
	allowRetry: boolean
	status: number | null
	output: string
}) {
	return (
		input.allowRetry &&
		(input.status ?? 1) !== 0 &&
		isRetryableD1LockMessage(input.output)
	)
}

export function runE2eMigrateWithLockRetry(input: {
	run: () => E2eMigrateRunResult
	resetPersist: () => void
	log: (message: string) => void
}) {
	const first = input.run()
	if (
		!shouldRetryE2eMigrate({
			allowRetry: true,
			status: first.status,
			output: first.output,
		})
	) {
		return first
	}
	input.log(
		'e2e migrate hit a transient local D1 lock; resetting persist and retrying once.',
	)
	input.resetPersist()
	return input.run()
}

function runSetup(command: string, args: Array<string>) {
	const result = spawnSync(command, args, {
		stdio: 'inherit',
		env: process.env,
	})
	const status = result.status ?? 1
	if (status !== 0) process.exit(status)
}

function runMigrateE2e(persistTo: string): E2eMigrateRunResult {
	if (
		process.env.VALIDATE_NO_CACHE !== 'true' &&
		hasCurrentE2eMigrations(persistTo)
	) {
		console.log('All E2E D1 migrations are applied.')
		return { status: 0, output: '' }
	}
	const result = spawnSync(
		process.execPath,
		['tools/apply-local-app-migrations.ts', '--persist-to', persistTo],
		{
			encoding: 'utf8',
			env: process.env,
			// Captured for SQLITE_BUSY retry detection; migration tables run past 16 MiB.
			maxBuffer: 256 * 1024 * 1024,
		},
	)
	if (result.stdout) process.stdout.write(result.stdout)
	if (result.stderr) process.stderr.write(result.stderr)
	if (result.status !== 0) {
		console.error(describeChildExit('`migrate:e2e`', result))
	}
	return {
		status: result.status,
		output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
	}
}

function runViteBuild(
	env: NodeJS.ProcessEnv,
	onSpawn: (child: ChildProcess) => void,
) {
	return new Promise<void>((done, fail) => {
		const child = spawnChildProcess(
			process.execPath,
			[
				'--env-file=packages/worker/.env',
				'node_modules/vite/bin/vite.js',
				'build',
				'--logLevel',
				'error',
			],
			{ stdio: 'inherit', env },
		)
		onSpawn(child)
		child.once('error', fail)
		child.once('exit', (status, signal) => {
			if (status === 0) return done()
			fail(new Error(describeChildExit('`vite build`', { status, signal })))
		})
	})
}

/** The Cloudflare plugin's one repo-root deploy redirect. */
const rootDeployRedirectPath = join('.wrangler', 'deploy', 'config.json')

/**
 * Specs load a bundle because the unbundled dev server sends every module as
 * its own request on each navigation. `NODE_ENV=development` keeps full
 * hydration messages, `import.meta.env.DEV` tooling and the perf probe.
 */
async function buildE2eBundle(
	env: NodeJS.ProcessEnv,
	outDir: string,
	onSpawn: (child: ChildProcess) => void,
) {
	const startedAt = Date.now()
	await rm(outDir, { recursive: true, force: true })
	await runViteBuild({ ...env, NODE_ENV: 'development' }, onSpawn)
	// The Cloudflare plugin writes one repo-root deploy redirect. Wrangler
	// commands would follow it, and parallel servers would share it, so give
	// this build its own copy (read by the `isPreview` branch of `vite.config.ts`).
	await rm(rootDeployRedirectPath, { force: true })
	const deployDir = join(outDir, '.wrangler', 'deploy')
	await mkdir(deployDir, { recursive: true })
	await writeFile(
		join(deployDir, 'config.json'),
		JSON.stringify({
			configPath: '../../server/wrangler.json',
			auxiliaryWorkers: ['kody_jobs', 'kody_highlight'].map((name) => ({
				configPath: `../../${name}/wrangler.json`,
			})),
		}),
	)
	console.log(`Built the E2E bundle in ${Date.now() - startedAt}ms.`)
}

async function startE2eWebServer() {
	const staleOrigin = await findUnhealthyOriginDevServerMessage(
		createDefaultEnsureDevDeps(),
	)
	if (staleOrigin) {
		throw new Error(staleOrigin)
	}
	const port = resolveE2eWebServerPort(process.argv.slice(2))
	const portInUse = await findE2eWebServerPortInUseMessage(Number(port))
	if (portInUse) {
		throw new Error(portInUse)
	}

	// Pin before prepare/migrate so standalone `e2e:web-server` matches
	// Playwright's webServer.env. migrate:e2e must use wrangler env=test D1
	// names (not production defaults) so Vite's later env=test origin opens
	// the same migrated databases.
	process.env.CLOUDFLARE_ENV = 'test'
	process.env.SENTRY_DSN = ''
	process.env.SENTRY_ENVIRONMENT = 'test'
	// The mock state file and spec helpers derive the persist dir from it.
	process.env.PLAYWRIGHT_PORT = port
	const persistTo = e2ePersistPathForPort(port)

	runSetup(process.execPath, ['tools/prepare-e2e-env.ts'])
	const migrate = runE2eMigrateWithLockRetry({
		run: () => runMigrateE2e(persistTo),
		resetPersist: () => resetDisposableE2ePersist(persistTo),
		log: (message) => console.error(message),
	})
	if ((migrate.status ?? 1) !== 0) {
		process.exitCode = migrate.status ?? 1
		return
	}

	// Git smart HTTP for mock Artifacts remotes (package publish/check pages).
	const gitRoot = await mkdtemp(join(tmpdir(), 'kody-e2e-artifacts-git-'))
	const gitBackend = await startMockArtifactsGitServer({ root: gitRoot })
	async function disposeGitBackend() {
		await gitBackend.close()
		await rm(gitRoot, { recursive: true, force: true })
	}
	const mock = await startCloudflareMockWithRetry({
		start: (token) =>
			startCloudflareMock(token, { gitBackendUrl: gitBackend.origin }),
		createToken: () => `e2e-cloudflare-${randomUUID()}`,
		log: (message) => console.error(message),
	}).catch(async (error) => {
		await disposeGitBackend()
		throw error
	})
	try {
		await writeE2eCloudflareMockState({
			origin: mock.origin,
			token: mock.token,
			accountId: e2eCloudflareMockAccountId,
		})
	} catch (error) {
		await mock[Symbol.asyncDispose]()
		await disposeGitBackend()
		throw error
	}

	const stripe = await startStripeMock().catch(async (error) => {
		await mock[Symbol.asyncDispose]()
		await disposeGitBackend()
		throw error
	})
	const extraArgs = process.argv.slice(2)
	const useDevServer = process.env.KODY_E2E_DEV_SERVER === '1'
	const outDir = resolve('dist', `e2e-${port}`)
	// Isolate from a concurrent healthy `dev:ensure` origin: own persist dir,
	// dedicated e2e flag (disables the Vite Cloudflare inspector), and the
	// Playwright port (default 3847). PLAYWRIGHT_BASE_URL still opts into
	// reuseExistingServer in playwright.config.ts (#3731).
	const viteEnv = {
		...process.env,
		STRIPE_API_BASE_URL: stripe.origin,
		KODY_E2E_STRIPE_TOKEN: stripe.token,
		CLOUDFLARE_API_BASE_URL: mock.origin,
		CLOUDFLARE_API_TOKEN: mock.token,
		CLOUDFLARE_ACCOUNT_ID: e2eCloudflareMockAccountId,
		CLOUDFLARE_API_SOURCE_SNAPSHOTS: 'true',
		WRANGLER_IS_LOCAL_DEV: 'true',
		// Local event injection needs inbox addresses, without changing domains
		// in the separate Worker unit-test fixtures or sending external mail.
		USER_EMAIL_DOMAIN: 'inbox.localhost',
		SYSTEM_EMAIL_DOMAIN: 'localhost',
		WRANGLER_PERSIST_TO: persistTo,
		...(useDevServer ? {} : { KODY_VITE_OUTDIR: outDir }),
		X_LOCAL_EXPLORER: 'false',
		KODY_E2E_WEB_SERVER: '1',
		// Select wrangler env=test (loads .dev.vars.test, not .env) even when
		// this script is started without Playwright's webServer.env.
		CLOUDFLARE_ENV: 'test',
		// Node --env-file does not override existing keys: clear any real DSN
		// inherited from the parent shell before Vite/wrangler start.
		SENTRY_DSN: '',
		SENTRY_ENVIRONMENT: 'test',
	}

	function spawnVite() {
		return spawnChildProcess(
			process.execPath,
			[
				'--env-file=packages/worker/.env',
				'node_modules/vite/bin/vite.js',
				...(useDevServer ? [] : ['preview']),
				'--host',
				'127.0.0.1',
				// Fail on a busy port rather than testing another checkout's server.
				'--strictPort',
				'--port',
				resolveE2eWebServerPort(extraArgs),
				...extraArgs,
			],
			{
				stdio: 'inherit',
				env: viteEnv,
			},
		)
	}

	let shuttingDown = false
	let servedHealth = false
	let building = !useDevServer
	let vite: ChildProcess | undefined
	const healthUrl = resolveE2eWebServerHealthUrl(extraArgs)

	async function shutdown(exitCode: number) {
		if (shuttingDown) return
		shuttingDown = true
		if (vite) await stopChildProcessTree(vite)
		// An interrupted build can leave this behind, and Wrangler would follow it.
		if (building && vite) await rm(rootDeployRedirectPath, { force: true })
		await stripe.close()
		await mock[Symbol.asyncDispose]()
		await disposeGitBackend()
		process.exit(exitCode)
	}

	async function watchFirstStartHealth() {
		while (!shuttingDown && !servedHealth) {
			try {
				const response = await fetch(healthUrl, {
					signal: AbortSignal.timeout(2_000),
				})
				if (response.ok) {
					servedHealth = true
					return
				}
			} catch {
				// Vite has not bound /health yet, or the first process already died.
			}
			await delay(250)
		}
	}

	function watchVite(child: ReturnType<typeof spawnVite>, allowRetry: boolean) {
		vite = child
		child.once('exit', (code) => {
			if (shuttingDown) return
			if (
				shouldRetryE2eWebServerFirstStart({
					allowRetry,
					shuttingDown,
					servedHealth,
					exitCode: code,
				})
			) {
				console.error(
					'Vite e2e webServer exited before /health; retrying once with a fresh process.',
				)
				watchVite(spawnVite(), false)
				void watchFirstStartHealth()
				return
			}
			void shutdown(code ?? 1)
		})
		child.once('error', () => {
			if (shuttingDown) return
			if (
				shouldRetryE2eWebServerFirstStart({
					allowRetry,
					shuttingDown,
					servedHealth,
					exitCode: 1,
				})
			) {
				console.error(
					'Vite e2e webServer failed to spawn before /health; retrying once with a fresh process.',
				)
				watchVite(spawnVite(), false)
				void watchFirstStartHealth()
				return
			}
			void shutdown(1)
		})
	}

	process.once('SIGINT', () => {
		void shutdown(0)
	})
	process.once('SIGTERM', () => {
		void shutdown(0)
	})
	if (!useDevServer) {
		try {
			await buildE2eBundle(viteEnv, outDir, (child) => {
				vite = child
				// A stop signal can land before the build starts, when `shutdown` has
				// no child to stop yet.
				if (shuttingDown) signalChildProcessTree(child, 'SIGKILL')
			})
		} catch (error) {
			if (shuttingDown) return
			console.error(error instanceof Error ? error.message : error)
			await shutdown(1)
		}
		if (shuttingDown) return
		building = false
	}
	watchVite(spawnVite(), true)
	void watchFirstStartHealth()
}

if (isExecutedDirectly(import.meta.url)) {
	void startE2eWebServer().catch((error) => {
		console.error(error instanceof Error ? error.message : error)
		process.exit(1)
	})
}
