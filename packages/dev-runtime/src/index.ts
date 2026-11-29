/**
 * Start the real Kody workers locally for `kody dev`. Everything runs in
 * local workerd through Wrangler: D1, Durable Objects (StorageRunner,
 * realtime, MCP, meters), KV, R2, queues, workflows and worker loaders.
 * System boundaries are local mocks: the mock Cloudflare worker answers the
 * Cloudflare REST API (Artifacts, email sending), a local git server backs
 * Artifacts repos, and every key the worker needs is generated per state dir.
 * Nothing here reaches hosted Kody or reads a real secret.
 */
import * as Clock from 'effect/Clock'
import * as Duration from 'effect/Duration'
import * as Effect from 'effect/Effect'
import * as Result from 'effect/Result'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import {
	existsSync,
	linkSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import { orgPermissions } from '@kody-internal/shared/org-permissions.ts'
import { startMockArtifactsGitServer } from '../../../tools/mock-artifacts-git-server.ts'
import {
	buildSeedUserSql,
	seedStableUserIdFromEmail,
} from '../../../tools/seed-sql.ts'
import { localWorkerNames } from './local-config.ts'

export { localWorkerNames }

export const mockCloudflareAccountId = 'cf_account_mock_123'

export type DevRuntimeLogLine = {
	source: 'wrangler' | 'mock-cloudflare'
	stream: 'stdout' | 'stderr'
	line: string
}

export type StartDevRuntimeInput = {
	/** Where local D1, Durable Object and git state persists. */
	stateDir: string
	/** Local origin port. A free port is picked when omitted. */
	port?: number
	/** Username of the seeded local account (the package scope). */
	username: string
	/** Built runtime directory (defaults to this package's `dist`). */
	distDir?: string
	onLog?: (line: DevRuntimeLogLine) => void
	/** Max wait for the origin `/health`. */
	readyTimeoutMs?: number
	/** Opt-in simulations; approximations, not exact Cloudflare timing. */
	simulation?: DevRuntimeSimulation
	/**
	 * Where package outbound fetch goes instead of the internet: the CLI's
	 * `.kody/mocks.ts` gateway.
	 */
	outboundUrl?: string
	/**
	 * Port package apps are reached on. Each app is then served at the root of
	 * its own origin, `http://{leaf}--{handle}.localhost:<port>`, the local
	 * form of the hosted `{leaf}--{handle}` app host. Without it apps are
	 * served inline on the origin at `/@{handle}/packages/{leaf}`.
	 */
	packageAppPort?: number
	/** Each wrangler process-group leader, so the host can kill it if it dies first. */
	onSpawn?: (pid: number) => void
	onExit?: (pid: number) => void
}

export type DevRuntimeSimulation = {
	/** Added before every package storage call. */
	storageLatencyMs?: number
	/** A fresh package app isolate for every request. */
	coldIsolates?: boolean
	/** Shift `Date` inside package app isolates by this many ms. */
	clockOffsetMs?: number
}

export function simulationVars(simulation: DevRuntimeSimulation | undefined) {
	const vars: Record<string, string> = {}
	if (simulation?.storageLatencyMs) {
		vars.KODY_DEV_STORAGE_LATENCY_MS = String(simulation.storageLatencyMs)
	}
	if (simulation?.coldIsolates) vars.KODY_DEV_COLD_ISOLATES = 'true'
	if (simulation?.clockOffsetMs) {
		vars.KODY_DEV_CLOCK_OFFSET_MS = String(simulation.clockOffsetMs)
	}
	return vars
}

export type DevRuntime = {
	origin: string
	username: string
	email: string
	/** Local-only API token for the seeded account. */
	apiToken: string
	/** `Cookie` header for the seeded account's browser session. */
	sessionCookie: string
	/** Mock Cloudflare worker origin (email outbox, Artifacts). */
	mockCloudflareOrigin: string
	mockCloudflareToken: string
	listOutbox: () => Effect.Effect<unknown, unknown>
	close: () => Effect.Effect<void, unknown>
}

type LocalState = {
	username: string
	email: string
	password: string
	apiToken: string | null
	mockCloudflareToken: string
	cookieSecret: string
	secretStoreKey: string
	oidcPrivateKeyPem: string
	/**
	 * Stable per state dir: saved rows (Artifacts remotes, app URLs) embed
	 * these origins, so a restart must come back on the same ports.
	 */
	ports?: { origin: number; mockCloudflare: number; git: number }
}

const here = dirname(fileURLToPath(import.meta.url))

function defaultDistDir() {
	// Bundled: dist/index.js. Source (tests): src/index.ts.
	return here.endsWith('src') ? resolve(here, '../dist') : here
}

function randomToken(bytes = 32) {
	return randomBytes(bytes).toString('base64url')
}

function readOrCreateState(stateDir: string, username: string): LocalState {
	const path = join(stateDir, 'local-state.json')
	if (existsSync(path)) {
		const state = JSON.parse(readFileSync(path, 'utf8')) as LocalState
		if (state.username === username) return state
	}
	const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
	const state: LocalState = {
		username,
		email: `${username}@kody.localhost`,
		password: randomToken(18),
		apiToken: null,
		mockCloudflareToken: `mock-cloudflare-${randomToken(12)}`,
		cookieSecret: randomToken(36),
		secretStoreKey: randomToken(36),
		oidcPrivateKeyPem: privateKey
			.export({ type: 'pkcs8', format: 'pem' })
			.toString(),
	}
	writeLocalState(stateDir, state)
	return state
}

function writeLocalState(stateDir: string, state: LocalState) {
	writeFileSync(
		join(stateDir, 'local-state.json'),
		`${JSON.stringify(state, null, '\t')}\n`,
		{ mode: 0o600 },
	)
}

const handedOutPorts = new Set<number>()

function listenOnce(port: number, host: string) {
	return Effect.callback<number, NodeJS.ErrnoException>((resume) => {
		const server = createServer()
		const onError = (error: NodeJS.ErrnoException) => resume(Effect.fail(error))
		server.once('error', onError)
		server.listen(port, host, () => {
			const address = server.address()
			const bound = typeof address === 'object' && address ? address.port : 0
			server.close(() => resume(Effect.succeed(bound)))
		})
		return Effect.sync(() => {
			server.close()
		})
	})
}

function attempt<A>(operation: () => A) {
	return Effect.try({ try: operation, catch: (error) => error })
}

const portClaimDir = join(
	tmpdir(),
	`kody-dev-runtime-ports-${process.getuid?.() ?? 'shared'}`,
)

function isLiveProcess(pid: number) {
	const result = Result.try({
		try: () => process.kill(pid, 0),
		catch: (error) => error,
	})
	return (
		Result.isSuccess(result) ||
		(result.failure as NodeJS.ErrnoException).code === 'EPERM'
	)
}

/** Write this pid to `target` atomically: create (`link`) or replace (`rename`). */
const publishClaim = Effect.fn('devRuntime.publishClaim')(function* (
	target: string,
	replace: boolean,
) {
	const temp = `${target}.${process.pid}.tmp`
	yield* attempt(() => writeFileSync(temp, String(process.pid)))
	if (replace) {
		yield* attempt(() => renameSync(temp, target))
	} else {
		yield* attempt(() => linkSync(temp, target)).pipe(
			Effect.ensuring(Effect.sync(() => unlinkSync(temp))),
		)
	}
})

function claimOwnerIsLive(file: string) {
	const owner = Number.parseInt(readFileSync(file, 'utf8'), 10)
	return owner === process.pid || (owner > 0 && isLiveProcess(owner))
}

/**
 * Claim `port` for this process across every local runtime. A free port is
 * released until Wrangler binds it, so a runtime starting in another process
 * (parallel test files, two `kody dev`s) could otherwise bind it first and
 * answer this origin's `/health`. A claim of an exited process is taken over
 * under a `.lock` directory, rechecking the owner inside it.
 */
const claimPort = Effect.fn('devRuntime.claimPort')(function* (port: number) {
	yield* attempt(() => mkdirSync(portClaimDir, { recursive: true }))
	const file = join(portClaimDir, String(port))
	const published = yield* Effect.result(publishClaim(file, false))
	if (Result.isSuccess(published)) return true
	if ((published.failure as NodeJS.ErrnoException).code !== 'EEXIST') {
		return yield* Effect.fail(published.failure)
	}
	if (yield* attempt(() => claimOwnerIsLive(file))) return false
	const lock = `${file}.lock`
	const locked = yield* Effect.result(attempt(() => mkdirSync(lock)))
	if (Result.isFailure(locked)) {
		if ((locked.failure as NodeJS.ErrnoException).code === 'EEXIST')
			return false
		return yield* Effect.fail(locked.failure)
	}
	return yield* Effect.gen(function* () {
		if (yield* attempt(() => claimOwnerIsLive(file))) return false
		yield* publishClaim(file, true)
		return true
	}).pipe(Effect.ensuring(Effect.sync(() => rmdirSync(lock))))
})

/**
 * A port free on both loopbacks and not already handed out to any live local
 * runtime. `localhost` can resolve to `::1` first, so a port that is only free
 * on 127.0.0.1 can be answered by a different server (#5267).
 */
export const getFreePort = Effect.fn('devRuntime.getFreePort')(function* () {
	for (let attempt = 0; attempt < 20; attempt++) {
		const port = yield* listenOnce(0, '127.0.0.1')
		if (handedOutPorts.has(port)) continue
		const ipv6 = yield* Effect.result(listenOnce(port, '::1'))
		if (Result.isFailure(ipv6)) {
			switch (ipv6.failure.code) {
				// Windows reports EACCES for excluded or exclusively bound ports.
				case 'EADDRINUSE':
				case 'EACCES':
					continue
				// Hosts without an IPv6 loopback reject ::1 with these codes.
				case 'EADDRNOTAVAIL':
				case 'EAFNOSUPPORT':
					break
				default:
					return yield* Effect.fail(ipv6.failure)
			}
		}
		if (handedOutPorts.has(port) || !(yield* claimPort(port))) continue
		handedOutPorts.add(port)
		return port
	}
	return yield* Effect.fail(
		new Error(
			'Could not find a local port free on both 127.0.0.1 and ::1 after 20 tries.',
		),
	)
})

function wranglerBin() {
	const require = createRequire(import.meta.url)
	const packageJsonPath = require.resolve('wrangler/package.json')
	const { bin } = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
		bin: string | Record<string, string>
	}
	const relativeBin = typeof bin === 'string' ? bin : bin.wrangler!
	return join(dirname(packageJsonPath), relativeBin)
}

/**
 * Per-state configs: absolute module paths into the built runtime plus the
 * vars of this local instance. Generated keys are random, local-only values.
 */
export function writeStateConfigs(input: {
	distDir: string
	configDir: string
	vars: Record<string, string>
	mockCloudflareVars: Record<string, string>
}) {
	const configs: Record<string, string> = {}
	for (const worker of [...localWorkerNames, 'mock-cloudflare'] as const) {
		const builtDir = join(input.distDir, 'workers', worker)
		const config = JSON.parse(
			readFileSync(join(builtDir, 'wrangler.json'), 'utf8'),
		) as Record<string, unknown>
		config.main = join(builtDir, String(config.main))
		config.base_dir = builtDir
		const assets = config.assets as Record<string, unknown> | undefined
		if (assets?.directory) {
			config.assets = {
				...assets,
				directory: resolve(builtDir, String(assets.directory)),
			}
		}
		if (Array.isArray(config.d1_databases)) {
			config.d1_databases = config.d1_databases.map(
				(db: Record<string, unknown>) =>
					db.migrations_dir
						? {
								...db,
								migrations_dir: resolve(builtDir, String(db.migrations_dir)),
							}
						: db,
			)
		}
		config.vars = {
			...(config.vars as Record<string, unknown> | undefined),
			...(worker === 'mock-cloudflare' ? input.mockCloudflareVars : input.vars),
		}
		const dir = join(input.configDir, worker)
		mkdirSync(dir, { recursive: true })
		const path = join(dir, 'wrangler.json')
		writeFileSync(path, `${JSON.stringify(config, null, '\t')}\n`)
		configs[worker] = path
	}
	return configs as Record<
		(typeof localWorkerNames)[number] | 'mock-cloudflare',
		string
	>
}

function spawnWrangler(input: {
	args: Array<string>
	cwd: string
	source: DevRuntimeLogLine['source']
	onLog?: StartDevRuntimeInput['onLog']
	onSpawn?: StartDevRuntimeInput['onSpawn']
	onExit?: StartDevRuntimeInput['onExit']
}): ChildProcess {
	const child = spawn(process.execPath, [wranglerBin(), ...input.args], {
		cwd: input.cwd,
		env: {
			...process.env,
			CI: 'true',
			WRANGLER_SEND_METRICS: 'false',
			// Never let a developer's Cloudflare login leak into local runs.
			CLOUDFLARE_API_TOKEN: '',
			CLOUDFLARE_ACCOUNT_ID: '',
		},
		stdio: ['ignore', 'pipe', 'pipe'],
		// Own process group so teardown reaches wrangler's workerd and helpers.
		detached: process.platform !== 'win32',
	})
	for (const stream of ['stdout', 'stderr'] as const) {
		let buffer = ''
		child[stream]?.on('data', (chunk: Buffer) => {
			buffer += chunk.toString('utf8')
			let index = buffer.indexOf('\n')
			while (index !== -1) {
				const line = buffer.slice(0, index)
				buffer = buffer.slice(index + 1)
				input.onLog?.({ source: input.source, stream, line })
				index = buffer.indexOf('\n')
			}
		})
	}
	const pid = child.pid
	if (pid !== undefined) {
		input.onSpawn?.(pid)
		child.once('exit', () => {
			// Survivors of a dead leader are orphans holding ports; reap them first.
			if (process.platform !== 'win32') {
				Result.try(() => process.kill(-pid, 'SIGKILL'))
			}
			input.onExit?.(pid)
		})
	}
	return child
}

const runWrangler = Effect.fn('devRuntime.runWrangler')(function* (input: {
	args: Array<string>
	cwd: string
	onLog?: StartDevRuntimeInput['onLog']
	onSpawn?: StartDevRuntimeInput['onSpawn']
	onExit?: StartDevRuntimeInput['onExit']
}) {
	const lines: Array<string> = []
	const child = yield* attempt(() =>
		spawnWrangler({
			...input,
			source: 'wrangler',
			onLog: (line) => {
				lines.push(line.line)
				input.onLog?.(line)
			},
		}),
	)
	const code = yield* Effect.callback<number | null>((resume) => {
		const onExit = (code: number | null) => resume(Effect.succeed(code))
		child.once('exit', onExit)
		return Effect.sync(() => {
			child.off('exit', onExit)
		})
	}).pipe(Effect.onInterrupt(() => stopChild(child)))
	if (code !== 0) {
		return yield* Effect.fail(
			new Error(
				`wrangler ${input.args.slice(0, 3).join(' ')} failed (${code}):\n${lines.slice(-20).join('\n')}`,
			),
		)
	}
})

const stopChild = Effect.fn('devRuntime.stopChild')(function* (
	child: ChildProcess,
) {
	const kill = (signal: NodeJS.Signals) => {
		// The process group may already be gone.
		Result.try(() => {
			if (process.platform !== 'win32' && child.pid) {
				process.kill(-child.pid, signal)
			} else child.kill(signal)
		})
	}

	const exited = Effect.callback<void>((resume) => {
		if (child.exitCode !== null || child.signalCode !== null) {
			resume(Effect.void)
			return
		}
		const onExit = () => resume(Effect.void)
		child.once('exit', onExit)
		// Attempt termination only after observing the exit event.
		kill('SIGTERM')
		return Effect.sync(() => {
			child.off('exit', onExit)
		})
	})
	if (child.exitCode !== null || child.signalCode !== null) return
	yield* Effect.raceFirst(
		exited,
		Effect.sleep(Duration.millis(5_000)).pipe(
			Effect.andThen(Effect.sync(() => kill('SIGKILL'))),
			Effect.andThen(Effect.never),
		),
	)
	// Descendants that outlive the wrangler leader still hold ports.
	kill('SIGKILL')
})

const waitForOk = Effect.fn('devRuntime.waitForOk')(function* (
	url: string,
	timeoutMs: number,
	child: ChildProcess,
	recentLogs: () => Array<string> = () => [],
) {
	const started = yield* Clock.currentTimeMillis
	let lastError = ''
	const logTail = () => {
		const lines = recentLogs()
		return lines.length > 0
			? `\nLast wrangler output:\n${lines.join('\n')}`
			: ''
	}
	while ((yield* Clock.currentTimeMillis) - started < timeoutMs) {
		if (child.exitCode !== null) {
			return yield* Effect.fail(
				new Error(`Local Kody stopped before ${url} was ready.${logTail()}`),
			)
		}
		const response = yield* Effect.result(
			outbound('devRuntime.probeReadiness', () => fetch(url), {
				timeout: Duration.infinity,
			}),
		)
		if (Result.isSuccess(response)) {
			if (response.success.ok) return
			lastError = `HTTP ${response.success.status}`
		} else {
			const error = outboundCause(response.failure)
			lastError = error instanceof Error ? error.message : String(error)
		}
		yield* Effect.sleep(250)
	}
	return yield* Effect.fail(
		new Error(`Timed out waiting for ${url} (${lastError}).${logTail()}`),
	)
})

function sqlString(value: string) {
	return `'${value.replaceAll("'", "''")}'`
}

/** Local API token row for the seeded account, with every org permission. */
export const buildLocalApiTokenSql = Effect.fn(
	'devRuntime.buildLocalApiTokenSql',
)(function* (input: { userId: string; now?: Date }) {
	const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
	const id = Array.from(randomBytes(20), (b) => alphabet[b % 36]).join('')
	const secret = randomBytes(32).toString('base64url')
	const hash = createHash('sha256').update(secret).digest('hex')
	const now = input.now ?? new Date(yield* Clock.currentTimeMillis)
	const expires = new Date(now.getTime() + 365 * 86_400_000).toISOString()
	const created = now.toISOString()
	const sql = `INSERT INTO api_tokens (id, user_id, org_id, name, token_hash, scopes_json, idle_ttl_seconds, expires_at, max_expires_at, created_via, created_at, updated_at, org_binding) VALUES (${[
		id,
		input.userId,
		input.userId,
		'kody dev',
		hash,
		JSON.stringify(orgPermissions),
	]
		.map(sqlString)
		.join(
			', ',
		)}, 31536000, ${sqlString(expires)}, ${sqlString(expires)}, 'cli-login', ${sqlString(created)}, ${sqlString(created)}, 'org');`
	return { token: `kody_at_${id}_${secret}`, sql }
})

const login = Effect.fn('devRuntime.login')(function* (
	origin: string,
	state: LocalState,
) {
	const response = yield* outbound(
		'devRuntime.loginRequest',
		() =>
			fetch(`${origin}/auth`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					email: state.email,
					password: state.password,
					mode: 'login',
				}),
			}),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	const cookies = response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(';')[0])
		.filter(Boolean)
	if (!response.ok || cookies.length === 0) {
		return yield* Effect.fail(
			new Error(`Local sign-in failed (HTTP ${response.status}).`),
		)
	}
	return cookies.join('; ')
})

export const startDevRuntime = Effect.fn('devRuntime.start')(function* (
	input: StartDevRuntimeInput,
) {
	const distDir = input.distDir ?? defaultDistDir()
	const stateDir = resolve(input.stateDir)
	const persistDir = join(stateDir, 'wrangler')
	mkdirSync(persistDir, { recursive: true })
	const state = readOrCreateState(stateDir, input.username)
	if (!state.ports || (input.port && input.port !== state.ports.origin)) {
		state.ports = {
			origin: input.port ?? (yield* getFreePort()),
			mockCloudflare: yield* getFreePort(),
			git: yield* getFreePort(),
		}
		writeLocalState(stateDir, state)
	}
	// Saved ports keep their numbers (the origin is persisted); claiming them
	// stops another runtime's getFreePort from handing them out while we run.
	for (const saved of Object.values(state.ports)) yield* claimPort(saved)
	const port = state.ports.origin
	const mockPort = state.ports.mockCloudflare
	const gitPort = state.ports.git
	const origin = `http://localhost:${port}`
	const mockCloudflareOrigin = `http://127.0.0.1:${mockPort}`
	const children: Array<ChildProcess> = []
	const git = yield* outbound(
		'devRuntime.startMockArtifactsGitServer',
		() =>
			startMockArtifactsGitServer({
				root: join(stateDir, 'artifacts-git'),
				port: gitPort,
			}),
		{ timeout: Duration.infinity },
	).pipe(Effect.mapError(outboundCause))
	const close = Effect.fn('devRuntime.close')(function* () {
		yield* Effect.forEach(children, stopChild, {
			concurrency: 'unbounded',
			discard: true,
		})
		yield* outbound(
			'devRuntime.closeMockArtifactsGitServer',
			() => git.close(),
			{
				timeout: Duration.infinity,
			},
		).pipe(Effect.mapError(outboundCause))
	})
	return yield* Effect.gen(function* () {
		const configs = writeStateConfigs({
			distDir,
			configDir: join(stateDir, 'config'),
			vars: {
				...simulationVars(input.simulation),
				...(input.outboundUrl
					? { KODY_DEV_OUTBOUND_URL: input.outboundUrl }
					: {}),
				APP_BASE_URL: origin,
				...(input.packageAppPort
					? {
							PACKAGE_APP_BASE_URL: `http://localhost:${input.packageAppPort}`,
						}
					: {}),
				COOKIE_SECRET: state.cookieSecret,
				SECRET_STORE_KEY: state.secretStoreKey,
				OIDC_SIGNING_KEY_ID: 'kody-dev-local',
				OIDC_SIGNING_PRIVATE_KEY_PEM: state.oidcPrivateKeyPem,
				CLOUDFLARE_API_BASE_URL: mockCloudflareOrigin,
				CLOUDFLARE_API_TOKEN: state.mockCloudflareToken,
				CLOUDFLARE_ACCOUNT_ID: mockCloudflareAccountId,
				CLOUDFLARE_API_SOURCE_SNAPSHOTS: 'true',
			},
			mockCloudflareVars: {
				MOCK_API_TOKEN: state.mockCloudflareToken,
				MOCK_GIT_BACKEND_URL: git.origin,
			},
		})
		const persist = ['--local', '--persist-to', persistDir]
		for (const [binding, config] of [
			['APP_DB', configs.origin],
			['AUDIT_DB', configs.origin],
			['JOBS_DB', configs.jobs],
		] as const) {
			yield* runWrangler({
				args: ['d1', 'migrations', 'apply', binding, ...persist, '-c', config],
				cwd: stateDir,
				onLog: input.onLog,
				onSpawn: input.onSpawn,
				onExit: input.onExit,
			})
		}
		if (!state.apiToken) {
			const userId = seedStableUserIdFromEmail(state.email)
			const token = yield* buildLocalApiTokenSql({ userId })
			const seedPath = join(stateDir, 'seed.sql')
			writeFileSync(
				seedPath,
				`${buildSeedUserSql({
					email: state.email,
					username: state.username,
					passwordHash: yield* legacy('createPasswordHash', () =>
						createPasswordHash(state.password),
					),
				})}\n${token.sql}\n`,
				{ mode: 0o600 },
			)
			yield* runWrangler({
				args: [
					'd1',
					'execute',
					'APP_DB',
					...persist,
					'-c',
					configs.origin,
					'--file',
					seedPath,
					'--yes',
				],
				cwd: stateDir,
				onLog: input.onLog,
				onSpawn: input.onSpawn,
				onExit: input.onExit,
			})
			state.apiToken = token.token
			writeLocalState(stateDir, state)
		}
		const mock = spawnWrangler({
			args: [
				'dev',
				'-c',
				configs['mock-cloudflare'],
				...persist,
				'--port',
				String(mockPort),
				'--ip',
				'127.0.0.1',
				'--inspector-port',
				String(yield* getFreePort()),
				'--show-interactive-dev-session=false',
			],
			cwd: stateDir,
			source: 'mock-cloudflare',
			onLog: input.onLog,
			onSpawn: input.onSpawn,
			onExit: input.onExit,
		})
		children.push(mock)
		const kodyLogTail: Array<string> = []
		const kody = spawnWrangler({
			args: [
				'dev',
				...localWorkerNames.flatMap((worker) => ['-c', configs[worker]]),
				...persist,
				'--port',
				String(port),
				'--ip',
				'127.0.0.1',
				'--inspector-port',
				String(yield* getFreePort()),
				'--show-interactive-dev-session=false',
			],
			cwd: stateDir,
			source: 'wrangler',
			onSpawn: input.onSpawn,
			onExit: input.onExit,
			onLog: (line) => {
				kodyLogTail.push(line.line)
				if (kodyLogTail.length > 30) kodyLogTail.shift()
				input.onLog?.(line)
			},
		})
		children.push(kody)
		const timeout = input.readyTimeoutMs ?? 120_000
		yield* waitForOk(
			`${mockCloudflareOrigin}/__mocks/meta?token=${encodeURIComponent(state.mockCloudflareToken)}`,
			timeout,
			mock,
		).pipe(Effect.ignore)
		yield* waitForOk(`${origin}/health`, timeout, kody, () => kodyLogTail)
		const sessionCookie = yield* login(origin, state)
		return {
			origin,
			username: state.username,
			email: state.email,
			apiToken: state.apiToken,
			sessionCookie,
			mockCloudflareOrigin,
			mockCloudflareToken: state.mockCloudflareToken,
			listOutbox: Effect.fn('devRuntime.listOutbox')(function* () {
				const response = yield* outbound(
					'devRuntime.fetchOutbox',
					() =>
						fetch(`${mockCloudflareOrigin}/__mocks/messages`, {
							headers: { authorization: `Bearer ${state.mockCloudflareToken}` },
						}),
					{ timeout: Duration.infinity },
				).pipe(Effect.mapError(outboundCause))
				return yield* outbound(
					'devRuntime.parseOutbox',
					() => response.json(),
					{
						timeout: Duration.infinity,
					},
				).pipe(Effect.mapError(outboundCause))
			}),
			close,
		} satisfies DevRuntime
	}).pipe(Effect.onError(() => close().pipe(Effect.orDie)))
})
