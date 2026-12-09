/**
 * Start the real Kody workers locally for `kody dev`. Everything runs in
 * local workerd through Wrangler: D1, Durable Objects (StorageRunner,
 * realtime, MCP, meters), KV, R2, queues, workflows and worker loaders.
 * System boundaries are local mocks: the mock Cloudflare worker answers the
 * Cloudflare REST API (Artifacts, email sending), a local git server backs
 * Artifacts repos, and every key the worker needs is generated per state dir.
 * Nothing here reaches hosted Kody or reads a real secret.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import {
	createHash,
	createHmac,
	generateKeyPairSync,
	randomBytes,
} from 'node:crypto'
import {
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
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
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createPasswordHash } from '@kody-internal/shared/password-hash.ts'
import { orgPermissions } from '@kody-internal/shared/org-permissions.ts'
import { startMockArtifactsGitServer } from '../../../tools/mock-artifacts-git-server.ts'
import {
	buildSeedFeatureFlagOrgOverrideSql,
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
	/** Human-readable startup phase updates (migrations, workers, serving). */
	onStatus?: (message: string) => void
	/** Max wait for the origin `/health`. */
	readyTimeoutMs?: number
	/** Opt-in simulations; approximations, not exact Cloudflare timing. */
	simulation?: DevRuntimeSimulation
	/** A one-shot job command must not shut down before completion writes. */
	waitForJobCompletion?: boolean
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
	listOutbox: () => Promise<unknown>
	close: () => Promise<void>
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

function listenOnce(port: number, host: string): Promise<number> {
	return new Promise((resolvePort, reject) => {
		const server = createServer()
		server.once('error', reject)
		server.listen(port, host, () => {
			const address = server.address()
			const bound = typeof address === 'object' && address ? address.port : 0
			server.close(() => resolvePort(bound))
		})
	})
}

const portClaimDir = join(
	tmpdir(),
	`kody-dev-runtime-ports-${process.getuid?.() ?? 'shared'}`,
)

function isLiveProcess(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

/** Write this pid to `target` atomically: create (`link`) or replace (`rename`). */
function publishClaim(target: string, replace: boolean) {
	const temp = `${target}.${process.pid}.tmp`
	writeFileSync(temp, String(process.pid))
	try {
		if (replace) renameSync(temp, target)
		else linkSync(temp, target)
	} finally {
		if (!replace) unlinkSync(temp)
	}
}

function claimOwner(file: string) {
	return Number.parseInt(readFileSync(file, 'utf8'), 10)
}

/**
 * Take `file` for this process, or return the pid that holds it. A claim
 * whose owner `isHeld` rejects is taken over under a `.lock` directory,
 * rechecking the owner inside it.
 */
function claimFile(
	file: string,
	isHeld: (owner: number) => boolean,
): { claimed: true } | { claimed: false; owner: number } {
	try {
		publishClaim(file, false)
		return { claimed: true }
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
	}
	let owner = claimOwner(file)
	if (isHeld(owner)) return { claimed: false, owner }
	const lock = `${file}.lock`
	try {
		mkdirSync(lock)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
			return { claimed: false, owner }
		}
		throw error
	}
	try {
		owner = claimOwner(file)
		if (isHeld(owner)) return { claimed: false, owner }
		publishClaim(file, true)
		return { claimed: true }
	} finally {
		rmdirSync(lock)
	}
}

/**
 * Claim `port` for this process across every local runtime. A free port is
 * released until Wrangler binds it, so a runtime starting in another process
 * (parallel test files, two `kody dev`s) could otherwise bind it first and
 * answer this origin's `/health`.
 */
function claimPort(port: number) {
	mkdirSync(portClaimDir, { recursive: true })
	return claimFile(
		join(portClaimDir, String(port)),
		(owner) => owner === process.pid || (owner > 0 && isLiveProcess(owner)),
	).claimed
}

/**
 * Wrangler exited because a port it binds was taken between picking it and
 * binding it (or by another process holding a saved port).
 */
export class DevPortInUseError extends Error {
	readonly code = 'dev_port_in_use'
	/** The port Wrangler named, when it named one. */
	readonly port: number | null
	/** Whether a retry can help: false when a saved port is the one taken. */
	readonly retryable: boolean
	constructor(message: string, port: number | null, retryable = true) {
		super(message)
		this.name = 'DevPortInUseError'
		this.port = port
		this.retryable = retryable
	}
}

const addressInUse = /Address already in use(?: \((?:.*):(\d+)\))?/

const openStateDirs = new Set<string>()

export class DevStateInUseError extends Error {
	readonly code = 'dev_state_in_use'
	readonly stateDir: string
	readonly ownerPid: number
	constructor(stateDir: string, ownerPid: number) {
		super(
			`Local Kody state at ${stateDir} is already in use by process ${ownerPid}.`,
		)
		this.name = 'DevStateInUseError'
		this.stateDir = stateDir
		this.ownerPid = ownerPid
	}
}

/**
 * One runtime per state dir: its D1/Durable Object files and saved ports
 * belong to whichever runtime opened it first, until that one closes or dies.
 */
function openStateDir(stateDir: string) {
	const file = join(stateDir, 'runtime.pid')
	const result = claimFile(file, (owner) =>
		owner === process.pid
			? openStateDirs.has(stateDir)
			: owner > 0 && isLiveProcess(owner),
	)
	if (!result.claimed) throw new DevStateInUseError(stateDir, result.owner)
	openStateDirs.add(stateDir)
	return () => {
		openStateDirs.delete(stateDir)
		try {
			if (claimOwner(file) === process.pid) unlinkSync(file)
		} catch {
			// Already gone.
		}
	}
}

/**
 * A port free on both loopbacks and not already handed out to any live local
 * runtime. `localhost` can resolve to `::1` first, so a port that is only free
 * on 127.0.0.1 can be answered by a different server (#5267).
 */
export async function getFreePort(): Promise<number> {
	for (let attempt = 0; attempt < 20; attempt++) {
		const port = await listenOnce(0, '127.0.0.1')
		if (handedOutPorts.has(port)) continue
		const ipv6Free = await listenOnce(port, '::1').then(
			() => true,
			(error: NodeJS.ErrnoException) => {
				// Windows reports EACCES for excluded or exclusively bound ports.
				if (error.code === 'EADDRINUSE' || error.code === 'EACCES') return false
				// Hosts without an IPv6 loopback reject ::1 with these codes.
				if (error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT') {
					return true
				}
				throw error
			},
		)
		if (!ipv6Free || handedOutPorts.has(port) || !claimPort(port)) continue
		handedOutPorts.add(port)
		return port
	}
	throw new Error(
		'Could not find a local port free on both 127.0.0.1 and ::1 after 20 tries.',
	)
}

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
				try {
					process.kill(-pid, 'SIGKILL')
				} catch {
					// Group already gone.
				}
			}
			input.onExit?.(pid)
		})
	}
	return child
}

const miniflareD1UniqueKey = 'miniflare-D1DatabaseObject'

/** Miniflare v3 deterministic SQLite path for a local D1 `database_id`. */
function miniflareD1SqlitePath(persistDir: string, databaseId: string) {
	const key = createHash('sha256').update(miniflareD1UniqueKey).digest()
	const nameHmac = createHmac('sha256', key)
		.update(databaseId)
		.digest()
		.subarray(0, 16)
	const hmac = createHmac('sha256', key)
		.update(nameHmac)
		.digest()
		.subarray(0, 16)
	return join(
		persistDir,
		'v3',
		'd1',
		miniflareD1UniqueKey,
		`${Buffer.concat([nameHmac, hmac]).toString('hex')}.sqlite`,
	)
}

const localD1BusyTimeoutMs = 10_000

/**
 * Apply pending D1 SQL migrations directly to Miniflare's local SQLite file.
 * Running `wrangler d1 migrations apply` over 250+ files takes ~2 minutes per
 * fresh state dir; executing them directly with `node:sqlite` finishes in ~1s
 * and produces the same `d1_migrations` ledger Wrangler expects.
 */
function applyLocalD1Migrations(input: {
	persistDir: string
	databaseId: string
	migrationsDir: string
}) {
	const dbPath = miniflareD1SqlitePath(input.persistDir, input.databaseId)
	mkdirSync(dirname(dbPath), { recursive: true })
	const db = new DatabaseSync(dbPath, { timeout: localD1BusyTimeoutMs })
	try {
		db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations(
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			name TEXT UNIQUE,
			applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
		);`)
		const applied = new Set(
			(
				db.prepare('SELECT name FROM d1_migrations').all() as Array<{
					name: string
				}>
			).map((row) => row.name),
		)
		const files = readdirSync(input.migrationsDir)
			.filter((name) => name.endsWith('.sql'))
			.sort()
		const insert = db.prepare('INSERT INTO d1_migrations (name) VALUES (?)')
		for (const file of files) {
			if (applied.has(file)) continue
			const sql = readFileSync(join(input.migrationsDir, file), 'utf8')
			db.exec('PRAGMA defer_foreign_keys = ON;')
			db.exec('BEGIN TRANSACTION;')
			try {
				db.exec(sql)
				insert.run(file)
				db.exec('COMMIT;')
			} catch (error) {
				try {
					db.exec('ROLLBACK;')
				} catch {
					// Transaction may already be aborted.
				}
				throw new Error(
					`Local D1 migration ${input.databaseId}/${file} failed: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		}
	} finally {
		db.close()
	}
}

function executeLocalD1Sql(input: {
	persistDir: string
	databaseId: string
	sql: string
}) {
	const dbPath = miniflareD1SqlitePath(input.persistDir, input.databaseId)
	mkdirSync(dirname(dbPath), { recursive: true })
	const db = new DatabaseSync(dbPath, { timeout: localD1BusyTimeoutMs })
	try {
		db.exec(input.sql)
	} finally {
		db.close()
	}
}

function stopChild(child: ChildProcess) {
	return new Promise<void>((done) => {
		if (child.exitCode !== null || child.signalCode !== null) return done()
		const kill = (signal: NodeJS.Signals) => {
			try {
				if (process.platform !== 'win32' && child.pid) {
					process.kill(-child.pid, signal)
				} else child.kill(signal)
			} catch {
				// Already gone.
			}
		}
		const timer = setTimeout(() => kill('SIGKILL'), 5_000)
		timer.unref()
		child.once('exit', () => {
			clearTimeout(timer)
			// Descendants that outlive the wrangler leader still hold ports.
			kill('SIGKILL')
			done()
		})
		kill('SIGTERM')
	})
}

/** `fetch failed` alone hides why; undici puts the reason on `cause`. */
function describeFetchError(error: unknown) {
	if (!(error instanceof Error)) return String(error)
	const cause = error.cause
	const detail =
		cause instanceof Error
			? [(cause as { code?: unknown }).code, cause.message]
					.filter((part) => typeof part === 'string' && part !== '')
					.join(' ')
			: ''
	return detail ? `${error.message}: ${detail}` : error.message
}

async function waitForOk(
	url: string,
	timeoutMs: number,
	child: ChildProcess,
	recentLogs: () => Array<string> = () => [],
) {
	const started = Date.now()
	let lastError = ''
	const logTail = () => {
		const lines = recentLogs()
		return lines.length > 0
			? `\nLast wrangler output:\n${lines.join('\n')}`
			: ''
	}
	while (Date.now() - started < timeoutMs) {
		if (child.exitCode !== null) {
			const message = `Local Kody stopped before ${url} was ready.${logTail()}`
			const inUse = recentLogs()
				.map((line) => addressInUse.exec(line))
				.filter((match) => match !== null)
			if (inUse.length > 0) {
				// A line that names the port beats a port-less workerd socket line.
				const named = inUse.findLast((match) => match[1])?.[1]
				throw new DevPortInUseError(
					message,
					named ? Number.parseInt(named, 10) : null,
				)
			}
			throw new Error(message)
		}
		try {
			// A listener that never answers must not stall the child-exit check.
			const response = await fetch(url, { signal: AbortSignal.timeout(5_000) })
			if (response.ok) return
			lastError = `HTTP ${response.status}`
		} catch (error) {
			lastError = describeFetchError(error)
		}
		await new Promise((done) => setTimeout(done, 250))
	}
	throw new Error(`Timed out waiting for ${url} (${lastError}).${logTail()}`)
}

function sqlString(value: string) {
	return `'${value.replaceAll("'", "''")}'`
}

/** Local API token row for the seeded account, with every org permission. */
export function buildLocalApiTokenSql(input: { userId: string; now?: Date }): {
	token: string
	sql: string
} {
	const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
	const id = Array.from(randomBytes(20), (b) => alphabet[b % 36]).join('')
	const secret = randomBytes(32).toString('base64url')
	const hash = createHash('sha256').update(secret).digest('hex')
	const now = input.now ?? new Date()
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
}

async function login(origin: string, state: LocalState) {
	const response = await fetch(`${origin}/auth`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			email: state.email,
			password: state.password,
			mode: 'login',
		}),
	})
	const cookies = response.headers
		.getSetCookie()
		.map((cookie) => cookie.split(';')[0])
		.filter(Boolean)
	if (!response.ok || cookies.length === 0) {
		throw new Error(`Local sign-in failed (HTTP ${response.status}).`)
	}
	return cookies.join('; ')
}

async function openSavedPorts(stateDir: string, input: StartDevRuntimeInput) {
	const state = readOrCreateState(stateDir, input.username)
	const fresh =
		!state.ports ||
		(input.port !== undefined && input.port !== state.ports.origin)
	if (fresh) {
		state.ports = {
			origin: input.port ?? (await getFreePort()),
			mockCloudflare: await getFreePort(),
			git: await getFreePort(),
		}
		writeLocalState(stateDir, state)
	}
	const ports = state.ports!
	// Saved ports keep their numbers (the origin is persisted); claiming them
	// stops another runtime's getFreePort from handing them out while we run.
	for (const saved of Object.values(ports)) claimPort(saved)
	const git = await startMockArtifactsGitServer({
		root: join(stateDir, 'artifacts-git'),
		port: ports.git,
	}).catch((error: unknown) => {
		if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
		throw new Error(
			`Port ${ports.git}, saved for local Kody state at ${stateDir}, is in use by another process. Stop that process (find it with \`lsof -nP -iTCP:${ports.git} -sTCP:LISTEN\`), or delete ${stateDir} to start over on new ports.`,
		)
	})
	return { state: { ...state, ports }, git, fresh }
}

const portInUseAttempts = 3

/**
 * A port picked by {@link getFreePort} is free only until Wrangler binds it,
 * and workerd's own sockets can take one first, so startup retries a port
 * collision: on new ports when this start picked them, or on new inspector
 * ports when a saved port was not the one taken.
 */
export async function startDevRuntime(
	input: StartDevRuntimeInput,
): Promise<DevRuntime> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await startDevRuntimeOnce(input)
		} catch (error) {
			if (
				!(error instanceof DevPortInUseError) ||
				!error.retryable ||
				attempt >= portInUseAttempts
			) {
				throw error
			}
			input.onStatus?.(
				`A local Kody port was taken while starting${error.port === null ? '' : ` (${error.port})`}; retrying on new ports...`,
			)
		}
	}
}

function forgetSavedPorts(stateDir: string) {
	const path = join(stateDir, 'local-state.json')
	if (!existsSync(path)) return
	const state = JSON.parse(readFileSync(path, 'utf8')) as LocalState
	delete state.ports
	writeLocalState(stateDir, state)
}

async function startDevRuntimeOnce(
	input: StartDevRuntimeInput,
): Promise<DevRuntime> {
	const distDir = input.distDir ?? defaultDistDir()
	const stateDir = resolve(input.stateDir)
	const persistDir = join(stateDir, 'wrangler')
	mkdirSync(persistDir, { recursive: true })
	const closeStateDir = openStateDir(stateDir)
	const { state, git, fresh } = await openSavedPorts(stateDir, input).catch(
		(error: unknown) => {
			closeStateDir()
			throw error
		},
	)
	const port = state.ports.origin
	const mockPort = state.ports.mockCloudflare
	const origin = `http://localhost:${port}`
	const mockCloudflareOrigin = `http://127.0.0.1:${mockPort}`
	const children: Array<ChildProcess> = []
	const close = async () => {
		await Promise.all(children.map(stopChild))
		await git.close()
		closeStateDir()
	}
	try {
		const configs = writeStateConfigs({
			distDir,
			configDir: join(stateDir, 'config'),
			vars: {
				...simulationVars(input.simulation),
				...(input.waitForJobCompletion
					? { KODY_DEV_WAIT_FOR_JOB_COMPLETION: 'true' }
					: {}),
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
		input.onStatus?.(
			state.apiToken
				? 'Applying local D1 migrations...'
				: 'Applying local D1 migrations (first run)...',
		)
		for (const [databaseId, migrationsDir] of [
			['local-app_db', join(distDir, 'migrations', 'app')],
			['local-audit_db', join(distDir, 'migrations', 'audit')],
			['local-jobs_db', join(distDir, 'migrations', 'jobs')],
		] as const) {
			applyLocalD1Migrations({ persistDir, databaseId, migrationsDir })
		}
		if (!state.apiToken) {
			const userId = seedStableUserIdFromEmail(state.email)
			const token = buildLocalApiTokenSql({ userId })
			const seedSql = `${buildSeedUserSql({
				email: state.email,
				username: state.username,
				passwordHash: await createPasswordHash(state.password),
			})}\n${token.sql}\n`
			executeLocalD1Sql({
				persistDir,
				databaseId: 'local-app_db',
				sql: seedSql,
			})
			state.apiToken = token.token
			writeLocalState(stateDir, state)
		}
		// Local dev sandbox enables package Wasm so packages with server .wasm
		// imports work in `kody dev` without widening the production rollout.
		executeLocalD1Sql({
			persistDir,
			databaseId: 'local-app_db',
			sql: `${buildSeedFeatureFlagOrgOverrideSql({
				ownerEmail: state.email,
				flagKey: 'package-wasm-modules',
			})}\n`,
		})
		input.onStatus?.('Starting local Kody workers...')
		const mockLogTail: Array<string> = []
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
				String(await getFreePort()),
				'--show-interactive-dev-session=false',
			],
			cwd: stateDir,
			source: 'mock-cloudflare',
			onLog: (line) => {
				mockLogTail.push(line.line)
				if (mockLogTail.length > 30) mockLogTail.shift()
				input.onLog?.(line)
			},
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
				String(await getFreePort()),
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
		await waitForOk(
			`${mockCloudflareOrigin}/__mocks/meta?token=${encodeURIComponent(state.mockCloudflareToken)}`,
			timeout,
			mock,
			() => mockLogTail,
		).catch((error: unknown) => {
			if (error instanceof DevPortInUseError) throw error
		})
		await waitForOk(`${origin}/health`, timeout, kody, () => kodyLogTail)
		const sessionCookie = await login(origin, state)
		input.onStatus?.(`Local Kody serving at ${origin}.`)
		return {
			origin,
			username: state.username,
			email: state.email,
			apiToken: state.apiToken,
			sessionCookie,
			mockCloudflareOrigin,
			mockCloudflareToken: state.mockCloudflareToken,
			listOutbox: async () => {
				const response = await fetch(
					`${mockCloudflareOrigin}/__mocks/messages`,
					{
						headers: { authorization: `Bearer ${state.mockCloudflareToken}` },
					},
				)
				return await response.json()
			},
			close,
		}
	} catch (error) {
		try {
			throw classifyStartFailure(error)
		} finally {
			await close()
		}
	}

	function classifyStartFailure(error: unknown) {
		if (error instanceof DevPortInUseError) {
			const find = `find it with \`lsof -nP -iTCP:${error.port} -sTCP:LISTEN\``
			if (error.port !== null && error.port === input.port) {
				return new DevPortInUseError(
					`Port ${error.port}, requested for local Kody, is in use by another process. Stop that process (${find}), or pick another port.\n${error.message}`,
					error.port,
					false,
				)
			}
			const savedPortTaken =
				!fresh &&
				error.port !== null &&
				Object.values(state.ports).includes(error.port)
			if (savedPortTaken) {
				return new DevPortInUseError(
					`Port ${error.port}, saved for local Kody state at ${stateDir}, is in use by another process. Stop that process (${find}), or delete ${stateDir} to start over on new ports.\n${error.message}`,
					error.port,
					false,
				)
			}
			// Clear this start's picks while the state claim is still held.
			if (fresh) forgetSavedPorts(stateDir)
		}
		return error
	}
}
