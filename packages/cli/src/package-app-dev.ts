/**
 * Long-running `kody dev` app server: bundles `kody.app.entry` the same way
 * local-bundle/publish does for esbuild, serves via workerd behind a Node
 * proxy that strips the mount, and rebuilds on file changes.
 *
 * Each successful rebuild starts a new workerd "generation" and only swaps the
 * proxy over once it is listening; the previous generation drains in-flight
 * requests and is then stopped. Requests that arrive mid-rebuild wait for it,
 * so a save is never answered by a 503 or a stale bundle.
 */

import { randomBytes } from 'node:crypto'
import { lstatSync, rmSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import {
	type IncomingHttpHeaders,
	createServer,
	request as httpRequest,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import {
	assertTokenSafeApiUrl,
	callCapabilityProxy,
} from './capability-proxy.js'
import { apiTokenEnvVar } from './defaults.js'
import {
	createDevClientBundler,
	isPackageContextAssetPath,
	parseDevAssetPath,
	serveDevAsset,
	type DevClientBundle,
	type DevClientBundler,
} from './dev/dev-assets.js'
import { forwardLocalGatewayFetchStream } from './local-gateway-fetch-forward.js'
import {
	startLocalRuntimeBridge,
	type LocalRuntimeBridge,
} from './local-runtime-bridge.js'
import { assertLocalPackageScopedSecretWriteAllowed } from './local-package-secret-write.js'
import { createDevBundler, type DevBundle } from './dev/dev-bundler.js'
import {
	devEventServerError,
	parseWorkerdStdoutLine,
	runtimeErrorFix,
	type DevEvent,
	type DevRequestTag,
} from './dev/dev-events.js'
import { devErrorHeader, devRequestIdHeader } from './dev/dev-protocol.js'
import {
	buildDevProxyUpstreamHeaders,
	buildTrustedDevForwardUrl,
	buildTrustedDevPublicUrl,
	resolveAllowedDevHost,
	trustedDevHostFromHostedUrl,
} from './dev/dev-proxy-origin.js'
import { listenDevServer } from './dev/dev-port.js'
import {
	devCallPath,
	devOutboxPath,
	devStatusPath,
	type DevServerError,
	type DevServerStatus,
} from './dev/dev-registry.js'
import { callLocalDevOperation } from './dev/local-kody-session.js'
import { createDevWatcher, type DevWatcher } from './dev/dev-watcher.js'
import { sendDevError, type DevErrorView } from './dev/error-page.js'
import {
	createLiveReloadHub,
	injectLiveReloadScript,
	liveReloadClientPath,
	liveReloadClientSource,
	liveReloadEventsPath,
	liveReloadScriptTag,
	shouldInjectLiveReload,
} from './dev/live-reload.js'
import {
	devWorkDirPrefix,
	startProcessReaper,
	sweepStaleDevDirs,
} from './dev/process-reaper.js'
import { runPrebuild } from './dev/prebuild.js'
import { createStackMapper, type StackMapper } from './dev/stack-trace.js'
import {
	cleanWorkerdStderrLine,
	startWorkerd,
	type WorkerdHandle,
} from './dev/workerd-process.js'
import {
	BundleError,
	formatBundleDiagnostic,
	type BundleDiagnostic,
} from './local-bundle.js'
import {
	bundledWasmPackageModules,
	localExecuteGatewayFetchShimModuleName,
	resolveLocalPackageGraph,
	writePackageModuleFiles,
} from './local-package-graph.js'
import {
	createRuntimeFlatAliasSource,
	createWorkerdConfig,
	localWorkerModuleNames,
} from './local-runtime-source.js'
import {
	buildLocalPackageContext,
	resolveLocalPackageBinding,
} from './local-package-run.js'
import { installMockFetchShimModules } from './mock/install-mock-fetch-shim.js'
import {
	resolveMockFetchGateway,
	tryHandleMockGatewayFetchCall,
	type MockFetchGateway,
} from './mock/mock-fetch-gateway.js'
import {
	createPackageAppEntrySource,
	createPackageLocalRuntimeModuleSource,
	runSecretEnvVar,
	runSecretHeader,
	type PackageLocalContext,
} from './package-local-runtime-source.js'
import {
	type KodyPackageManifest,
	resolvePackagePath,
} from './package-manifest.js'
import { redact } from './redact.js'
import type { KodyTarget } from './target.js'
import { ensureWorkerdBinary } from './workerd-binary.js'
import { defaultDevHost, planDevListen } from './dev/dev-host.js'
import { devPackageAppOrigin, localUsernameFor } from './dev/dev-app-origin.js'

export type PackageAppDevOptions = {
	manifest: KodyPackageManifest
	token: string
	apiUrl: string
	target: KodyTarget
	/**
	 * Proxy listen address (default 127.0.0.1). Non-loopback binds also accept
	 * this machine's LAN addresses as Host; workerd stays on loopback.
	 */
	host?: string
	/** Listen on exactly this port (0 = any free port); EADDRINUSE is an error. */
	port?: number
	/**
	 * Used when `port` is unset: try this port, then the next free ones above
	 * it. Without either, any free port.
	 */
	defaultPort?: number
	/**
	 * Old path shape: the app under this path on the owner's host instead of
	 * at the root of its own (default ''). With `localKody` the only such path
	 * is `/{kodyId}`; anything else is rejected.
	 */
	appBasePath?: string
	/** User-owned token org selection (`?org=`), same as execute --local. */
	org?: string
	/**
	 * Fetch stamped `kody:@` modules from prod while CapabilityProxy stays on
	 * mock (published source is not a secret).
	 */
	depResolve?: {
		apiUrl: string
		token: string
		org?: string
		fetchFn?: typeof fetch
	}
	allowPrivateNetwork?: boolean
	/**
	 * Warn when one request runs longer than this (ms). A simulation: local
	 * workerd reports no CPU time, so this uses wall time, an upper bound.
	 */
	cpuLimitMs?: number
	/**
	 * Hosts that may hit the real network under --target mock when
	 * `.kody/mocks.ts` is active (never carries real secrets).
	 */
	passthroughHosts?: ReadonlyArray<string>
	/**
	 * Extra Host header values allowed at the Node proxy (in addition to the
	 * listen host and loopback aliases). Unknown Hosts are rejected before
	 * workerd — never copy the incoming Host through (DNS rebinding).
	 */
	hostAliases?: ReadonlyArray<string>
	workerdPath?: string
	localKody?: LocalKodyUpstream
	fetchFn?: typeof fetch
	/**
	 * Rebuild on file changes (default true). One-shot `dev fetch` turns this
	 * off, which also makes an initial build failure throw.
	 */
	watch?: boolean
	/** Quiet period after the last file event before rebuilding. */
	debounceMs?: number
	/**
	 * Inject the live-reload client into HTML responses and serve its SSE
	 * stream (default: on whenever `watch` is on).
	 */
	liveReload?: boolean
	onStatus?: (message: string) => void
	onError?: (message: string) => void
	/** Rebuilds, build/runtime errors, and app logs. */
	onEvent?: (event: DevEvent) => void
	/**
	 * Fired as soon as the HTTP port is bound (before the first build). Used
	 * to advertise the server in the attach registry so a second `kody dev`
	 * cannot start during the initial build window.
	 */
	onListening?: (info: {
		port: number
		hostedUrl: string
		/** Loopback origin for this machine when bound to 0.0.0.0 / ::. */
		localUrl: string
		appBasePath: string
	}) => void | Promise<void>
}

export type PackageAppDevServer = {
	url: string
	port: number
	hostedUrl: string
	/** Origin this machine uses to reach the server (attach, fetchPath). */
	localUrl: string
	/** URLs for other devices; empty on a loopback bind. */
	networkUrls: Array<string>
	appBasePath: string
	packageContext: PackageLocalContext
	fetchPath: (
		path: string,
		init?: { method?: string; headers?: Record<string, string>; body?: string },
	) => Promise<{
		status: number
		headers: Record<string, string>
		body: string
	}>
	/** Same JSON as `GET /__kody/dev/status`. */
	status: () => DevServerStatus
	/** Report an event from a companion process (local Kody) as this server's. */
	emit: (event: DevEvent) => void
	close: () => Promise<void>
}

/**
 * The real Kody stack running locally (`@kodycodes/dev-runtime`). When set,
 * each build is saved into that local Kody and requests go to the package
 * app on its origin, instead of a per-build workerd with a stub runtime.
 */
export type LocalKodyUpstream = {
	/** Where the local Kody workers listen. */
	origin: string
	/** Handle of the local account that owns the saved copy. */
	username: string
	/**
	 * `Cookie` header that signs the local account in to the app on its own
	 * host (`rootMounted`) or on the owner's host under `/{kodyId}`.
	 */
	appSessionCookie: (input: { rootMounted: boolean }) => Promise<string>
	/**
	 * Save the working tree into the local Kody, after the mapped local deps
	 * (`.kody/deps.json` / `package.json#kody.localDeps`) it imports.
	 */
	sync: () => Promise<void>
	/** Files of the mapped local deps the last sync saved. */
	watchPaths: () => ReadonlyArray<string>
	/** Email captured by the local email boundary instead of being sent. */
	listOutbox: () => Promise<unknown>
	/** Package id of the local saved copy, once the first sync lands. */
	packageId: () => string | null
	/** Run one real capability on the local stack via the capability proxy. */
	call: (operation: string, input: unknown) => Promise<unknown>
}

type Generation = {
	id: number
	dir: string
	workerd: WorkerdHandle
	upstream?: LocalKodyUpstream
	code: string
	client: DevClientBundle | null
	mapStack: StackMapper
	inflight: number
	retired: boolean
	stopped: boolean
}

type BuildFailure = {
	message: string
	diagnostics: Array<BundleDiagnostic>
}

const defaultDebounceMs = 30
/** Watcher events this soon after a prebuild finishes are its own writes, not edits. */
const prebuildSettleMs = 150
/**
 * After a *failed* prebuild, ignore watcher events this long. Chokidar/poll
 * echoes of partial output can arrive well after {@link prebuildSettleMs} on
 * slower CI and would otherwise restart the rebuild loop.
 */
const failedPrebuildAbsorbMs = 1500
/** Longest a request waits for an in-progress rebuild before the old build answers. */
const rebuildGateMs = 10_000
/** Longest a retired generation may keep draining in-flight requests. */
const drainTimeoutMs = 10_000
/** `status().serverErrors` keeps this many, so `kody app check` can attach. */
const maxServerErrors = 100

export async function startPackageAppDev(
	options: PackageAppDevOptions,
): Promise<PackageAppDevServer> {
	if (!options.manifest.app?.entry) {
		throw new Error(
			'This package has no kody.app.entry. Add `"kody": { "app": { "entry": "./app/router.ts" } }` or use `kody dev job|webhook|emit|check`.',
		)
	}
	assertTokenSafeApiUrl(options.apiUrl)

	const host = options.host ?? defaultDevHost
	const appBasePath = resolveDevAppBasePath(options)
	const appOriginAt = (port: number) =>
		devPackageAppOrigin({
			username:
				options.localKody?.username ?? localUsernameFor(options.manifest),
			kodyId: options.manifest.kodyId,
			port,
			appBasePath,
		})
	if (options.localKody && !appOriginAt(1)) {
		throw new Error(
			`${options.manifest.name} cannot be served on its own host: "${options.manifest.kodyId}" and its scope do not form a valid {name}--{scope} host label (lowercase letters, digits and single hyphens, at most 63 characters together).`,
		)
	}
	const root = options.manifest.root
	const runSecret = randomBytes(32).toString('hex')
	const serverErrors: Array<DevServerError> = []
	let serverErrorSeq = 0
	const emit = (event: DevEvent) => {
		const message = devEventServerError(event)
		if (message !== null) {
			serverErrors.push({
				seq: ++serverErrorSeq,
				message,
				at: new Date().toISOString(),
			})
			if (serverErrors.length > maxServerErrors) serverErrors.shift()
		}
		options.onEvent?.(event)
	}
	const liveReload = options.liveReload ?? options.watch !== false
	const errorPageTail = liveReload
		? `<script>globalThis.__kodyDevErrorPage = true</script>${liveReloadScriptTag}`
		: ''
	void sweepStaleDevDirs().catch(() => {})
	const workDir = await mkdtemp(join(tmpdir(), devWorkDirPrefix))
	const reaper = await startProcessReaper({ workDir })
	const workerdPath = options.localKody
		? ''
		: (options.workerdPath ??
			(await ensureWorkerdBinary({
				onDownload: (url) =>
					options.onStatus?.(`Downloading workerd from ${url}…`),
			})))

	const client = {
		apiUrl: options.apiUrl,
		token: options.token,
		fetchFn: options.fetchFn,
		...(options.org ? { org: options.org } : {}),
	}

	const generations = new Set<Generation>()
	let active: Generation | undefined
	let buildFailure: BuildFailure | null = null
	let generationCounter = 0
	let requestCounter = 0
	let closed = false
	let buildLoop: Promise<void> | null = null
	let rebuildAgain = false
	const changedFiles = new Set<string>()
	/** True while the watcher debounce timer has paths waiting to rebuild. */
	let debouncePending = false
	/** Resolves when the current debounce window flushes into `requestBuild`. */
	let debounceFlush: Promise<void> | null = null
	let resolveDebounceFlush: (() => void) | null = null
	let debounceTimer: NodeJS.Timeout | undefined
	const liveReloadHub = createLiveReloadHub({
		state: () => ({
			buildId: active?.id ?? null,
			error: buildFailure ? buildErrorView(buildFailure) : null,
		}),
	})
	const startedAt = new Date().toISOString()
	let lastRebuild: DevServerStatus['lastRebuild'] = null
	let lastRuntimeError: DevServerStatus['lastError'] = null
	let buildFailureAt = startedAt
	let markStarted: () => void = () => {}
	const started = new Promise<void>((resolve) => {
		markStarted = resolve
	})

	const killAllSync = () => {
		for (const generation of generations) {
			if (generation.upstream) continue
			try {
				process.kill(generation.workerd.pid, 'SIGKILL')
			} catch {}
		}
		try {
			rmSync(workDir, { recursive: true, force: true })
		} catch {}
	}
	process.once('exit', killAllSync)

	const proxy = createServer((req, res) => {
		void handleRequest(req, res)
	})
	try {
		await listenDevServer(proxy, {
			host,
			port: options.port ?? options.defaultPort ?? 0,
			explicit: options.port !== undefined,
		})
	} catch (error) {
		process.off('exit', killAllSync)
		reaper.close()
		await rm(workDir, { recursive: true, force: true })
		throw error
	}
	const address = proxy.address() as AddressInfo
	const appOrigin = appOriginAt(address.port)
	const listenPlan = planDevListen({
		bindHost: host,
		port: address.port,
		appOrigin,
	})
	const { hostedUrl, localUrl, networkUrls } = listenPlan
	const allowedHostFor = (req: IncomingMessage) =>
		resolveAllowedDevHost({
			incomingHost: req.headers.host,
			trustedHost: trustedDevHostFromHostedUrl(hostedUrl),
			aliases: [
				...(options.hostAliases ?? []),
				...listenPlan.extraAllowedHosts(),
				...(appOrigin ? [new URL(appOrigin).host] : []),
			],
		})
	/**
	 * The host and Origin the runtime sees. The app has one origin, so a
	 * request that came in on another address of this server (127.0.0.1, or a
	 * LAN IP in front of local Kody) is presented as the app's own: local Kody
	 * routes by Host like production, and same-origin checks keep working.
	 */
	const presentAs = (
		req: IncomingMessage,
		publicHost: string,
		viaLocalKody: boolean,
	) => {
		const host =
			appOrigin && (viaLocalKody || hostedUrl === appOrigin)
				? new URL(appOrigin).host
				: publicHost
		const origin =
			req.headers.origin === `http://${publicHost}`
				? `http://${host}`
				: req.headers.origin
		return { host, origin }
	}
	let appSession: Promise<string> | null = null
	/** Where a request goes on local Kody: same path, the local account signed in. */
	const localKodyTarget = async (
		upstream: LocalKodyUpstream,
		req: IncomingMessage,
	) => {
		const incomingUrl = new URL(req.url ?? '/', hostedUrl)
		const forwardUrl = new URL(
			buildTrustedDevForwardUrl({
				baseUrl: upstream.origin,
				restPath: incomingUrl.pathname,
				search: incomingUrl.search,
			}),
		)
		// An anonymous probe carries no cookies at all: the browser's own may
		// include a ticket local Kody issued to the signed-in visitor.
		if (isAnonymousDevVisitor(req.headers)) {
			return { forwardUrl, cookie: undefined }
		}
		appSession ??= upstream.appSessionCookie({ rootMounted: !appBasePath })
		const session = await appSession.catch((error: unknown) => {
			appSession = null
			throw error
		})
		return {
			forwardUrl,
			cookie: [req.headers.cookie, session].filter(Boolean).join('; '),
		}
	}
	const setHeader = (
		headers: Record<string, string | number | Array<string> | undefined>,
		name: string,
		value: string | undefined,
	) => {
		if (value === undefined) delete headers[name]
		else headers[name] = value
	}
	// Realtime `/ws` upgrades go straight to the local Kody origin.
	proxy.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		void (async () => {
			const upstream = active?.upstream
			const publicHost = allowedHostFor(req)
			if (!upstream || !publicHost) {
				socket.destroy()
				return
			}
			const { forwardUrl, cookie } = await localKodyTarget(upstream, req)
			const presented = presentAs(req, publicHost, true)
			const headers: IncomingHttpHeaders = { ...req.headers }
			delete headers[devVisitorHeader]
			setHeader(headers, 'host', presented.host)
			setHeader(headers, 'origin', presented.origin)
			setHeader(headers, 'cookie', cookie)
			const upstreamReq = httpRequest(forwardUrl, {
				method: req.method,
				headers,
			})
			proxyUpgrade(upstreamReq, socket, head)
		})().catch(() => socket.destroy())
	})
	try {
		await options.onListening?.({
			port: address.port,
			hostedUrl,
			localUrl,
			appBasePath,
		})
	} catch (error) {
		// Port is bound but startPackageAppDev has not returned yet — close the
		// listen handle now or the process stays alive after the throw.
		process.off('exit', killAllSync)
		reaper.close()
		proxy.closeAllConnections()
		await new Promise<void>((resolve) => {
			proxy.close(() => resolve())
		})
		// Windows can hold a just-stopped workerd's handles for a moment (EPERM).
		await rm(workDir, { recursive: true, force: true, maxRetries: 10 })
		throw error
	}
	const contextFor = (client: DevClientBundle | null) =>
		buildLocalPackageContext({
			kodyId: options.manifest.kodyId,
			packageId: `local:${options.manifest.kodyId}`,
			hostedUrl,
			appBasePath,
			clientModuleUrl: client ? clientModuleUrlFor(client) : null,
		})
	const clientModuleUrlFor = (client: DevClientBundle) =>
		`${hostedUrl}${appBasePath}/_assets/${client.name}`

	const mockFetchGateway = await resolveMockFetchGateway({
		target: options.target,
		packageRoot: root,
		passthroughHosts: options.passthroughHosts,
		allowPrivateNetwork: options.allowPrivateNetwork,
		onStatus: options.onStatus,
	})

	const bridge: LocalRuntimeBridge = await startLocalRuntimeBridge({
		runSecret,
		forwardCall: async (call, signal) => {
			const mocked = tryHandleMockGatewayFetchCall({
				gateway: mockFetchGateway,
				path: call.path,
				args: call.args,
				signal,
			})
			if (mocked) return await mocked
			assertLocalPackageScopedSecretWriteAllowed(call.path, call.args)
			return await callCapabilityProxy({
				...client,
				...call,
				signal,
			})
		},
		forwardGatewayFetchStream: async ({ request, response, signal }) => {
			await forwardLocalGatewayFetchStream({
				request,
				response,
				signal,
				client,
				...(mockFetchGateway ? { mockFetchGateway } : {}),
			})
		},
	})

	const app = options.manifest.app
	const entryPath = resolvePackagePath(options.manifest, app.entry)
	const bundler = createDevBundler({ entryPath, root })
	const clientBundler: DevClientBundler | null = app.client
		? createDevClientBundler({
				entryPath: resolvePackagePath(options.manifest, app.client),
				root,
				externals: app.clientExternals,
			})
		: null
	const assetsDir = app.assets ? resolve(root, app.assets) : null
	const prebuild = options.manifest.dev?.prebuild
	let prebuildRunning = false
	let prebuildSettledAt = 0
	/** `performance.now()` until which onChange ignores events (failed-prebuild absorb). */
	let ignoreWatcherUntil = 0
	/** Files the current build was triggered by (watcher paths). */
	let currentBuildFiles: Array<string> = []
	/**
	 * Trigger files of the last failed prebuild and its wall-clock start. A
	 * late watcher event for one of them whose mtime predates that start is an
	 * echo of the edit the failed build already consumed, not a new save.
	 */
	let failedPrebuildTrigger: {
		startedAtMs: number
		paths: Set<string>
	} | null = null
	let prebuildAbort: AbortController | undefined
	const workerdEnv: NodeJS.ProcessEnv = {
		...process.env,
		[runSecretEnvVar]: runSecret,
	}
	delete workerdEnv[apiTokenEnvVar]

	function requestBuild(paths: Iterable<string>): Promise<void> {
		if (closed) return Promise.resolve()
		for (const path of paths) changedFiles.add(path)
		if (buildLoop) {
			rebuildAgain = true
			return buildLoop
		}
		buildLoop = (async () => {
			do {
				rebuildAgain = false
				const files = [...changedFiles]
				changedFiles.clear()
				await buildOnce(files)
			} while (rebuildAgain && !closed)
		})().finally(() => {
			buildLoop = null
		})
		return buildLoop
	}

	async function buildOnce(files: Array<string>): Promise<void> {
		const started = performance.now()
		currentBuildFiles = files
		emit({
			type: 'rebuild_start',
			files: files.map((file) => relative(root, file) || file),
		})
		const assetsChanged =
			assetsDir !== null &&
			files.some(
				(file) => file === assetsDir || file.startsWith(`${assetsDir}${sep}`),
			)
		try {
			if (prebuild) {
				await runPrebuildStep(prebuild)
			}
			const [bundle, client] = await Promise.all([
				bundler.build(),
				clientBundler ? clientBundler.build() : Promise.resolve(null),
			])
			const depFiles = options.localKody?.watchPaths() ?? []
			const trackInputs = async () => {
				const midBuildEdits =
					(await watcher?.track(
						[
							...bundle.inputs,
							...(client?.inputs ?? []),
							options.manifest.packageJsonPath,
						],
						{
							ignoreChanges: files,
							external: options.localKody?.watchPaths(),
						},
					)) ?? []
				// Queue mid-build edits for the next loop iteration directly — do not
				// call onChange (debounced); chokidar may already have the same paths
				// pending and would double-schedule a rebuild after debounce.
				if (midBuildEdits.length > 0) {
					for (const path of midBuildEdits) changedFiles.add(path)
					rebuildAgain = true
				}
			}
			await trackInputs()
			// A mapped local dep or dep map edit leaves the bundle as is but still
			// has to be saved into the local Kody.
			const depChanged =
				options.localKody !== undefined &&
				files.some(
					(file) =>
						depFiles.includes(file) ||
						file === options.manifest.packageJsonPath,
				)
			if (
				active &&
				!buildFailure &&
				!depChanged &&
				bundle.code === active.code &&
				client?.name === active.client?.name
			) {
				// Still stamp lastRebuild so agents polling lastRebuild.at see
				// the no-op rebuild finish (status already flipped building→ready).
				lastRebuild = { ms: elapsed(started), at: new Date().toISOString() }
				emit({
					type: 'rebuild_ok',
					ms: lastRebuild.ms,
					buildId: active.id,
					restarted: false,
				})
				if (assetsChanged || prebuild) {
					liveReloadHub.broadcast({
						event: 'reload',
						data: { buildId: active.id },
					})
				}
				return
			}
			let generation: Generation
			try {
				generation = await startGeneration(bundle, client)
			} finally {
				// The sync may have found a new set of mapped local dep files.
				if (options.localKody) await trackInputs()
			}
			if (closed) {
				await stopGeneration(generation)
				return
			}
			const previous = active
			active = generation
			buildFailure = null
			if (previous) retireGeneration(previous)
			lastRuntimeError = null
			lastRebuild = { ms: elapsed(started), at: new Date().toISOString() }
			emit({
				type: 'rebuild_ok',
				ms: lastRebuild.ms,
				buildId: generation.id,
				restarted: true,
			})
			liveReloadHub.broadcast({
				event: 'reload',
				data: { buildId: generation.id },
			})
		} catch (error) {
			buildFailure = toBuildFailure(error)
			buildFailureAt = new Date().toISOString()
			const [first] = buildFailure.diagnostics
			emit({
				type: 'build_error',
				ms: elapsed(started),
				message: buildFailure.message,
				file: first?.file ?? null,
				line: first?.line ?? null,
				col: first?.col ?? null,
				diagnostics: buildFailure.diagnostics,
			})
			liveReloadHub.broadcast({
				event: 'build_error',
				data: buildErrorView(buildFailure),
			})
		}
	}

	let clearWatcherPending: (() => void) | null = null

	function isFailedPrebuildEcho(path: string): boolean {
		const trigger = failedPrebuildTrigger
		if (!trigger) return false
		try {
			const info = lstatSync(path)
			// A tracked link can change through either the link or its target.
			if (info.isSymbolicLink()) {
				const target = statSync(path)
				return (
					info.ctimeMs < trigger.startedAtMs &&
					info.mtimeMs < trigger.startedAtMs &&
					target.ctimeMs < trigger.startedAtMs &&
					target.mtimeMs < trigger.startedAtMs
				)
			}
			// macOS can also replay changes for other files in the directory.
			// A rename or copy with preserved mtime still has a fresh ctime.
			return (
				info.mtimeMs < trigger.startedAtMs &&
				(trigger.paths.has(path) || info.ctimeMs < trigger.startedAtMs)
			)
		} catch {
			return false
		}
	}

	async function runPrebuildStep(command: string): Promise<void> {
		const startedAtMs = Date.now()
		failedPrebuildTrigger = null
		prebuildRunning = true
		prebuildAbort = new AbortController()
		let failed = false
		try {
			await runPrebuild({
				command,
				cwd: root,
				signal: prebuildAbort.signal,
				onSpawn: (pid) => reaper.trackGroup(pid),
				onExit: (pid) => reaper.untrackGroup(pid),
				onLine: (line, stream) =>
					emit({
						type: 'log',
						source: 'prebuild',
						level: stream === 'stderr' ? 'warn' : 'log',
						message: redact(line),
						request: null,
					}),
			})
		} catch (error) {
			failed = true
			throw error
		} finally {
			prebuildAbort = undefined
			prebuildRunning = false
			prebuildSettledAt = performance.now()
			// Absorb writes even when prebuild fails — otherwise the 1s poll
			// treats partial/failed output as new edits and loops rebuilds.
			await watcher?.rebaseline()
			if (failed) {
				// Drop chokidar echoes of the failed prebuild / trigger burst so
				// they cannot restart the loop after buildLoop clears.
				changedFiles.clear()
				rebuildAgain = false
				clearWatcherPending?.()
				ignoreWatcherUntil = performance.now() + failedPrebuildAbsorbMs
				failedPrebuildTrigger = {
					startedAtMs,
					paths: new Set(currentBuildFiles),
				}
			}
		}
	}

	async function startGeneration(
		bundle: DevBundle,
		client: DevClientBundle | null,
	): Promise<Generation> {
		const id = ++generationCounter
		const dir = join(workDir, `g${id}`)
		if (options.localKody) {
			await options.localKody.sync()
			const generation: Generation = {
				id,
				dir,
				workerd: {
					pid: 0,
					port: Number(new URL(options.localKody.origin).port),
					exited: new Promise<string>(() => {}),
					kill: async () => {},
				},
				upstream: options.localKody,
				code: bundle.code,
				client,
				mapStack: createStackMapper({
					sourceMap: bundle.sourceMap,
					userModule: localWorkerModuleNames.user,
				}),
				inflight: 0,
				retired: false,
				stopped: false,
			}
			generations.add(generation)
			return generation
		}
		await writeWorkerFiles({
			workDir: dir,
			code: bundle.code,
			wasmModules: bundle.wasmModules,
			packageContext: contextFor(client),
			packageRoot: root,
			mockStorage: options.target === 'mock',
			bridgePort: bridge.port,
			allowPrivateNetwork: options.allowPrivateNetwork,
			apiUrl: options.apiUrl,
			token: options.token,
			org: options.org,
			fetchFn: options.fetchFn,
			depResolve: options.depResolve,
			mockFetchGateway,
			onStatus: options.onStatus,
		})
		let trackedPid: number | undefined
		let workerd: WorkerdHandle
		try {
			workerd = await startWorkerd({
				workerdPath,
				configPath: join(dir, 'config.capnp'),
				cwd: dir,
				env: workerdEnv,
				onSpawn: (pid) => {
					trackedPid = pid
					reaper.track(pid)
				},
				onStdoutLine: (line) => emit(parseWorkerdStdoutLine(line)),
				onStderrLine: (line) => {
					const cleaned = cleanWorkerdStderrLine(line)
					if (cleaned === null) return
					emit({
						type: 'log',
						source: 'workerd',
						level: 'error',
						message: redact(cleaned),
						request: null,
					})
				},
			})
		} catch (error) {
			// onSpawn tracks before listen; a failed start never reaches the
			// exited/untrack path, so drop the pid here before pid reuse.
			if (trackedPid !== undefined) reaper.untrack(trackedPid)
			await rm(dir, { recursive: true, force: true }).catch(() => {})
			throw error
		}
		const generation: Generation = {
			id,
			dir,
			workerd,
			code: bundle.code,
			client,
			mapStack: createStackMapper({
				sourceMap: bundle.sourceMap,
				userModule: localWorkerModuleNames.user,
			}),
			inflight: 0,
			retired: false,
			stopped: false,
		}
		generations.add(generation)
		void workerd.exited.then((detail) => {
			reaper.untrack(workerd.pid)
			if (closed || generation.retired || active !== generation) return
			active = undefined
			buildFailure = {
				message: `workerd stopped unexpectedly (${detail}). Save a file to restart it.`,
				diagnostics: [],
			}
			options.onError?.(buildFailure.message)
		})
		return generation
	}

	function retireGeneration(generation: Generation): void {
		generation.retired = true
		if (generation.inflight === 0) {
			void stopGeneration(generation)
			return
		}
		setTimeout(() => void stopGeneration(generation), drainTimeoutMs).unref()
	}

	async function stopGeneration(generation: Generation): Promise<void> {
		if (generation.stopped) return
		generation.stopped = true
		generation.retired = true
		if (!generation.upstream) {
			await generation.workerd.kill()
			reaper.untrack(generation.workerd.pid)
		}
		generations.delete(generation)
		await rm(generation.dir, { recursive: true, force: true })
	}

	async function waitForBuild(): Promise<void> {
		// Flush any watcher debounce first so a save → immediate fetch cannot
		// slip through on the previous generation while the timer is still open.
		const flush = debounceFlush
		if (flush) await flush
		const pending = buildLoop ?? (active || buildFailure ? null : started)
		if (!pending) return
		await Promise.race([
			pending.catch(() => {}),
			new Promise<void>((resolve) =>
				setTimeout(resolve, rebuildGateMs).unref(),
			),
		])
	}

	function status(): DevServerStatus {
		const [first] = buildFailure?.diagnostics ?? []
		return {
			ok: buildFailure === null && active !== undefined,
			state:
				buildLoop || debouncePending
					? 'building'
					: buildFailure
						? 'build_error'
						: active
							? 'ready'
							: 'starting',
			buildId: active?.id ?? null,
			url: `${hostedUrl}${appBasePath || '/'}`,
			port: address.port,
			basePath: appBasePath,
			target: options.target,
			package: {
				name: options.manifest.name,
				kodyId: options.manifest.kodyId,
				root,
			},
			pid: process.pid,
			startedAt,
			lastRebuild,
			lastError: buildFailure
				? {
						kind: 'build',
						message: buildFailure.message,
						file: first?.file ?? null,
						line: first?.line ?? null,
						col: first?.col ?? null,
						at: buildFailureAt,
					}
				: lastRuntimeError,
			serverErrors: [...serverErrors],
		}
	}

	function handleDevRoute(req: IncomingMessage, res: ServerResponse): boolean {
		const pathname = stripMount(
			new URL(req.url ?? '/', hostedUrl).pathname,
			appBasePath,
		)
		if (pathname === devStatusPath) {
			res.writeHead(200, {
				'content-type': 'application/json; charset=utf-8',
				'cache-control': 'no-store',
			})
			res.end(`${JSON.stringify(status(), null, 2)}\n`)
			return true
		}
		if (pathname === devCallPath) {
			const send = (code: number, body: unknown) => {
				res.writeHead(code, {
					'content-type': 'application/json; charset=utf-8',
					'cache-control': 'no-store',
				})
				res.end(`${JSON.stringify(body, null, 2)}\n`)
			}
			const localKody = options.localKody
			if (!localKody || req.method !== 'POST') {
				send(localKody ? 405 : 404, {
					error: localKody
						? 'POST {operation, input}.'
						: 'This kody dev server is not running local Kody.',
				})
				return true
			}
			void readDevCallBody(req)
				.then(async ({ operation, input }) => {
					if (operation === 'sync') {
						await localKody.sync()
						send(200, { result: null })
						return
					}
					if (!devCallOperations.has(operation)) {
						send(400, {
							error: `Unsupported operation ${JSON.stringify(operation)}.`,
						})
						return
					}
					await waitForBuild()
					send(200, {
						result: await callLocalDevOperation(localKody, operation, input),
					})
				})
				.catch((error: unknown) =>
					send(502, {
						error: error instanceof Error ? error.message : String(error),
					}),
				)
			return true
		}
		if (pathname === devOutboxPath) {
			const send = (code: number, body: unknown) => {
				res.writeHead(code, {
					'content-type': 'application/json; charset=utf-8',
					'cache-control': 'no-store',
				})
				res.end(`${JSON.stringify(body, null, 2)}\n`)
			}
			if (!options.localKody) {
				send(200, { count: 0, messages: [] })
				return true
			}
			options.localKody.listOutbox().then(
				(outbox) => send(200, outbox),
				(error: unknown) =>
					send(502, {
						error: error instanceof Error ? error.message : String(error),
					}),
			)
			return true
		}
		if (!liveReload) return false
		if (pathname === liveReloadEventsPath) {
			liveReloadHub.handleEvents(req, res)
			return true
		}
		if (pathname === liveReloadClientPath) {
			res.writeHead(200, {
				'content-type': 'text/javascript; charset=utf-8',
				'cache-control': 'no-store',
			})
			res.end(liveReloadClientSource)
			return true
		}
		return false
	}

	async function handleRequest(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		try {
			const publicHost = allowedHostFor(req)
			if (!publicHost) {
				res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
				res.end(
					`Unrecognized Host ${JSON.stringify(req.headers.host ?? '')}. ` +
						`Open the URL kody dev printed (${hostedUrl}).\n`,
				)
				return
			}
			if (handleDevRoute(req, res)) return
			await waitForBuild()
			const assetPath = parseDevAssetPath(
				stripMount(new URL(req.url ?? '/', hostedUrl).pathname, appBasePath),
			)
			// Local Kody builds the package context, so it answers the client
			// module and `__version.json` it names. Other assets come from disk.
			if (
				assetPath !== null &&
				!(
					options.localKody &&
					clientBundler &&
					isPackageContextAssetPath(assetPath)
				)
			) {
				const client = active?.client ?? null
				await serveDevAsset({
					req,
					res,
					relativePath: assetPath,
					assetsDir,
					client,
					clientModuleUrl: client ? clientModuleUrlFor(client) : null,
					appBasePath,
				})
				return
			}
			if (buildFailure) {
				sendDevError(req, res, 500, buildErrorView(buildFailure), {
					htmlTail: errorPageTail,
				})
				return
			}
			const generation = active
			if (!generation) {
				res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
				res.end(
					closed
						? 'kody dev is shutting down.\n'
						: 'kody dev is still starting.\n',
				)
				return
			}
			generation.inflight += 1
			try {
				await forwardRequest(generation, req, res, publicHost)
			} finally {
				generation.inflight -= 1
				if (generation.retired && generation.inflight === 0) {
					void stopGeneration(generation)
				}
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			options.onError?.(`Dev proxy error: ${message}`)
			if (!res.headersSent) {
				res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
				res.end(`Dev proxy error: ${message}\n`)
			} else if (!res.writableEnded) {
				res.destroy()
			}
		}
	}

	async function forwardRequest(
		generation: Generation,
		req: IncomingMessage,
		res: ServerResponse,
		/** Allowlisted Host this request came in on (LAN or loopback alias). */
		publicHost: string,
	): Promise<void> {
		const upstream = generation.upstream
		const presented = presentAs(req, publicHost, Boolean(upstream))
		const trustedHost = presented.host
		const incomingUrl = new URL(req.url ?? '/', hostedUrl)
		const restPath = stripMount(incomingUrl.pathname, appBasePath)
		const publicUrl = buildTrustedDevPublicUrl({
			hostedUrl: `http://${trustedHost}`,
			restPath,
			search: incomingUrl.search,
		})
		const localKody = upstream ? await localKodyTarget(upstream, req) : null
		const forwardUrl =
			localKody?.forwardUrl ??
			new URL(
				buildTrustedDevForwardUrl({
					baseUrl: `http://127.0.0.1:${generation.workerd.port}`,
					restPath,
					search: incomingUrl.search,
				}),
			)
		const tag: DevRequestTag = {
			id: String(++requestCounter),
			method: req.method ?? 'GET',
			path: restPath + incomingUrl.search,
		}
		const headers = buildDevProxyUpstreamHeaders({
			incoming: req.headers,
			trustedHost,
			publicUrl,
			runSecret,
			requestId: tag.id,
		})
		setHeader(headers, 'origin', presented.origin)
		if (localKody) {
			setHeader(headers, 'cookie', localKody.cookie)
			delete headers[devVisitorHeader]
		}
		const startedAt = performance.now()
		const cpuLimitMs = options.cpuLimitMs ?? defaultDevCpuLimitMs
		const warnIfOverCpuLimit = () => {
			const ms = Math.round(performance.now() - startedAt)
			if (cpuLimitMs <= 0 || ms <= cpuLimitMs) return
			emit({
				type: 'log',
				source: 'app',
				level: 'warn',
				message: `took ${ms}ms, over the ${cpuLimitMs}ms CPU limit (simulated from wall time; Cloudflare may stop this request)`,
				request: tag,
			})
		}
		return new Promise<void>((resolve, reject) => {
			const upstream = httpRequest(
				forwardUrl,
				{ method: req.method, headers },
				(upstreamRes) => {
					// Local Kody no longer accepts the session: sign in again next time.
					if (upstreamRes.headers['x-kody-handoff']) appSession = null
					if (upstreamRes.headers[devErrorHeader]) {
						void readStream(upstreamRes)
							.then((raw) => {
								respondWithRuntimeError(generation, req, res, tag, raw)
								resolve()
							})
							.catch(reject)
						return
					}
					const status = upstreamRes.statusCode ?? 502
					if (status >= 500) {
						emit({
							type: 'log',
							source: 'app',
							level: 'warn',
							message: `responded HTTP ${status}`,
							request: tag,
						})
					}
					if (
						liveReload &&
						shouldInjectLiveReload({
							method: req.method,
							accept: req.headers.accept,
							status,
							headers: upstreamRes.headers,
						})
					) {
						void readStream(upstreamRes)
							.then((html) => {
								const body = Buffer.from(injectLiveReloadScript(html), 'utf8')
								const headers = { ...upstreamRes.headers }
								delete headers['transfer-encoding']
								headers['content-length'] = String(body.length)
								res.writeHead(status, headers)
								res.end(body)
								resolve()
							})
							.catch(reject)
						return
					}
					res.writeHead(status, upstreamRes.headers)
					upstreamRes.pipe(res)
					upstreamRes.on('end', () => {
						warnIfOverCpuLimit()
						resolve()
					})
					upstreamRes.on('error', reject)
				},
			)
			upstream.on('error', reject)
			res.on('close', () => {
				if (!res.writableFinished) upstream.destroy()
				resolve()
			})
			req.pipe(upstream)
		})
	}

	function respondWithRuntimeError(
		generation: Generation,
		req: IncomingMessage,
		res: ServerResponse,
		tag: DevRequestTag,
		raw: string,
	): void {
		let message = 'Uncaught error'
		let stack = ''
		try {
			const parsed = JSON.parse(raw) as {
				name?: string
				message?: string
				stack?: string
			}
			message = `${parsed.name ?? 'Error'}: ${parsed.message ?? ''}`
			stack = parsed.stack || message
		} catch {
			stack = raw
		}
		const mapped = redact(generation.mapStack(stack))
		const fix = runtimeErrorFix(message)
		lastRuntimeError = {
			kind: 'runtime',
			message: redact(message),
			stack: mapped,
			request: tag,
			...(fix ? { fix } : {}),
			at: new Date().toISOString(),
		}
		emit({
			type: 'runtime_error',
			message: redact(message),
			stack: mapped,
			request: tag,
			...(fix ? { fix } : {}),
		})
		const view: DevErrorView = {
			kind: 'runtime',
			title: redact(message),
			detail: fix ? `${mapped}\n\nfix: ${fix}` : mapped,
			request: `${tag.method} ${tag.path}`,
		}
		liveReloadHub.broadcast({ event: 'runtime_error', data: view })
		sendDevError(req, res, 500, view, { htmlTail: errorPageTail })
	}

	const watcher: DevWatcher | null =
		options.watch === false
			? null
			: (() => {
					const pending = new Set<string>()
					clearWatcherPending = () => {
						pending.clear()
						clearTimeout(debounceTimer)
						debouncePending = false
						const resolve = resolveDebounceFlush
						resolveDebounceFlush = null
						debounceFlush = null
						resolve?.()
					}
					return createDevWatcher({
						root,
						ignore: options.manifest.dev?.ignore,
						onChange: (path, source) => {
							if (closed) return
							const now = performance.now()
							// Soft absorb: fingerprint already advanced by the
							// poller — prebuild's own writes / brief settle chatter.
							if (
								prebuildRunning ||
								now - prebuildSettledAt < prebuildSettleMs
							) {
								return
							}
							// Hard defer after a *failed* prebuild: leave the
							// poll fingerprint so a real save in this window is
							// seen again after absorb (Bugbot: do not drop).
							if (now < ignoreWatcherUntil) {
								return false
							}
							// Late echo of the failed build's own trigger (slow CI
							// watchers can deliver it after the absorb window).
							// A poll already proved the resolved fingerprint changed,
							// even if an intermediate link now points to an older file.
							if (source === 'watch' && isFailedPrebuildEcho(path)) return
							// Fold mid-build watcher events into the active loop
							// (including another save of a file already building).
							// Debouncing them instead schedules a second rebuild
							// after buildLoop clears (often a no-op echo).
							if (buildLoop) {
								changedFiles.add(path)
								rebuildAgain = true
								return
							}
							pending.add(path)
							debouncePending = true
							if (!debounceFlush) {
								debounceFlush = new Promise<void>((resolve) => {
									resolveDebounceFlush = resolve
								})
							}
							clearTimeout(debounceTimer)
							debounceTimer = setTimeout(() => {
								const paths = [...pending]
								pending.clear()
								debouncePending = false
								// Start the build before releasing waiters so
								// waitForBuild sees buildLoop, not a ready gap.
								const build = requestBuild(paths)
								const resolve = resolveDebounceFlush
								resolveDebounceFlush = null
								debounceFlush = null
								resolve?.()
								void build
							}, options.debounceMs ?? defaultDebounceMs)
						},
					})
				})()

	const close = async () => {
		if (closed) return
		closed = true
		process.off('exit', killAllSync)
		clearTimeout(debounceTimer)
		debouncePending = false
		const resolve = resolveDebounceFlush
		resolveDebounceFlush = null
		debounceFlush = null
		resolve?.()
		prebuildAbort?.abort()
		await watcher?.close()
		await buildLoop?.catch(() => {})
		await bundler.dispose()
		await clientBundler?.dispose()
		await Promise.all(
			[...generations].map((generation) => stopGeneration(generation)),
		)
		reaper.close()
		await bridge.close()
		liveReloadHub.close()
		proxy.closeAllConnections()
		await new Promise<void>((resolve) => {
			proxy.close(() => resolve())
		})
		// Windows can hold a just-stopped workerd's handles for a moment (EPERM).
		await rm(workDir, { recursive: true, force: true, maxRetries: 10 })
	}

	try {
		await Promise.all([requestBuild([]), watcher?.ready])
	} catch (error) {
		await close()
		throw error
	} finally {
		markStarted()
	}
	if (options.watch === false && buildFailure) {
		const message = (buildFailure as BuildFailure).message
		await close()
		throw new Error(message)
	}
	if (active)
		options.onStatus?.(`App ready at ${hostedUrl}${appBasePath || '/'}`)

	const fetchPath: PackageAppDevServer['fetchPath'] = async (
		path,
		init = {},
	) => {
		const url = new URL(joinUrlPath(appBasePath, path), localUrl)
		const response = await fetch(url, {
			method: init.method ?? 'GET',
			headers: init.headers,
			body: init.body,
		})
		const body = await response.text()
		const headers: Record<string, string> = {}
		response.headers.forEach((value, key) => {
			headers[key] = value
		})
		return { status: response.status, headers, body }
	}

	return {
		url: hostedUrl,
		port: address.port,
		hostedUrl,
		localUrl,
		networkUrls,
		appBasePath,
		get packageContext() {
			return contextFor(active?.client ?? null)
		},
		fetchPath,
		status,
		emit,
		close,
	}
}

function elapsed(started: number): number {
	return Math.round(performance.now() - started)
}

function toBuildFailure(error: unknown): BuildFailure {
	if (error instanceof BundleError) {
		return { message: error.message, diagnostics: error.diagnostics }
	}
	return {
		message: redact(error instanceof Error ? error.message : String(error)),
		diagnostics: [],
	}
}

function buildErrorView(failure: BuildFailure): DevErrorView {
	const [first] = failure.diagnostics
	return {
		kind: 'build',
		title: first
			? `${first.file ?? 'bundle'}${first.line !== null ? `:${first.line}:${first.col}` : ''} ${first.message}`
			: (failure.message.split('\n')[0] ?? 'Build failed'),
		detail:
			failure.diagnostics.length > 0
				? failure.diagnostics.map(formatBundleDiagnostic).join('\n\n')
				: failure.message,
	}
}

async function readStream(stream: IncomingMessage): Promise<string> {
	const chunks: Array<Buffer> = []
	for await (const chunk of stream) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
	}
	return Buffer.concat(chunks).toString('utf8')
}

async function writeWorkerFiles(input: {
	workDir: string
	code: string
	wasmModules: ReadonlyArray<{ sha256: string; bytes: Uint8Array }>
	packageContext: PackageLocalContext
	packageRoot?: string
	mockStorage: boolean
	bridgePort: number
	allowPrivateNetwork?: boolean
	apiUrl: string
	token: string
	org?: string
	fetchFn?: typeof fetch
	depResolve?: PackageAppDevOptions['depResolve']
	mockFetchGateway?: MockFetchGateway
	onStatus?: (message: string) => void
}): Promise<void> {
	await mkdir(input.workDir, { recursive: true })
	const packageGraph = await resolveLocalPackageGraph({
		code: input.code,
		apiUrl: input.apiUrl,
		token: input.token,
		...(input.org ? { org: input.org } : {}),
		fetchFn: input.fetchFn,
		...(input.depResolve ? { depResolve: input.depResolve } : {}),
		...(input.packageRoot ? { packageRoot: input.packageRoot } : {}),
		onStatus: input.onStatus,
	})
	const boundPackage = await resolveLocalPackageBinding({
		graph: packageGraph,
		kodyId: input.packageContext.kodyId,
		packageRoot: input.packageRoot,
		apiUrl: input.apiUrl,
		token: input.token,
		...(input.org ? { org: input.org } : {}),
		...(input.depResolve
			? {
					listClient: {
						apiUrl: input.depResolve.apiUrl,
						token: input.depResolve.token,
						...(input.depResolve.org ? { org: input.depResolve.org } : {}),
						fetchFn: input.depResolve.fetchFn ?? input.fetchFn,
					},
				}
			: {
					listClient: {
						apiUrl: input.apiUrl,
						token: input.token,
						...(input.org ? { org: input.org } : {}),
						fetchFn: input.fetchFn,
					},
				}),
	})
	const packageContext = boundPackage
		? { ...input.packageContext, packageId: boundPackage.packageId }
		: input.packageContext
	const files = { entry: 'entry.js', user: 'main.js', runtime: 'runtime.js' }
	let packageModules = await writePackageModuleFiles(
		input.workDir,
		{
			...packageGraph,
			modules: [
				...packageGraph.modules,
				...bundledWasmPackageModules(files.user, input.wasmModules),
			],
		},
		writeFile,
		join,
	)
	let gatewayFetchShimModules: Array<string> = packageGraph.modules
		.map((module) => module.name)
		.filter((name) => name === localExecuteGatewayFetchShimModuleName)
	if (input.mockFetchGateway) {
		const installed = await installMockFetchShimModules({
			workDir: input.workDir,
			packageModules,
		})
		packageModules = installed.packageModules
		gatewayFetchShimModules = installed.sideEffectModules
	}
	await writeFile(
		join(input.workDir, files.entry),
		createPackageAppEntrySource({ sideEffectModules: gatewayFetchShimModules }),
	)
	await writeFile(join(input.workDir, files.user), input.code)
	await writeFile(
		join(input.workDir, files.runtime),
		createPackageLocalRuntimeModuleSource({
			packageContext,
			mockStorage: input.mockStorage,
			...(boundPackage?.packageBinding
				? { packageBinding: boundPackage.packageBinding }
				: {}),
		}),
	)
	await writeFile(
		join(input.workDir, localWorkerModuleNames.runtimeFlatAlias),
		createRuntimeFlatAliasSource(),
	)
	await writeFile(
		join(input.workDir, 'config.capnp'),
		createWorkerdConfig({
			bridgePort: input.bridgePort,
			files,
			packageModules,
			allowPrivateNetwork: input.allowPrivateNetwork,
		}),
	)
}

function normalizeBasePath(value: string): string {
	const trimmed = value.trim()
	if (!trimmed || trimmed === '/') return ''
	const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`
	return withSlash.replace(/\/+$/, '')
}

/**
 * The path the app is served under: '' at the root of its own host, or the
 * old path shape on the owner's host. Local Kody routes like production, so
 * there the only old path is `/{kodyId}`.
 */
function resolveDevAppBasePath(options: {
	appBasePath?: string
	localKody?: LocalKodyUpstream
	manifest: Pick<KodyPackageManifest, 'kodyId' | 'name'>
}): string {
	const requested = normalizeBasePath(options.appBasePath ?? '')
	const oldPath = `/${options.manifest.kodyId}`
	if (
		options.localKody &&
		requested &&
		options.localKody.username === options.manifest.kodyId
	) {
		throw new Error(
			`--app-base-path does not apply to ${options.manifest.name}: a profile package is only served at the root of its owner's host. Drop --app-base-path.`,
		)
	}
	if (options.localKody && requested && requested !== oldPath) {
		throw new Error(
			`--app-base-path ${requested} is not an address local Kody serves. Drop --app-base-path to serve the app at the root of its own host, or pass ${oldPath} for the old path address.`,
		)
	}
	return requested
}

function stripMount(pathname: string, appBasePath: string): string {
	if (!appBasePath) return pathname || '/'
	if (pathname === appBasePath) return '/'
	if (pathname.startsWith(`${appBasePath}/`)) {
		return pathname.slice(appBasePath.length) || '/'
	}
	return pathname || '/'
}

function joinUrlPath(base: string, path: string): string {
	const rest = path.startsWith('/') ? path : `/${path}`
	if (!base) return rest
	return `${base}${rest === '/' ? '' : rest}` || base
}

/** Cloudflare's default per-request CPU limit for Workers on paid plans. */
const defaultDevCpuLimitMs = 30_000

/** `x-kody-dev-visitor: anonymous` sends a request without the local session. */
const devVisitorHeader = 'x-kody-dev-visitor'

function isAnonymousDevVisitor(headers: IncomingHttpHeaders) {
	return String(headers[devVisitorHeader] ?? '').trim() === 'anonymous'
}

/** Pipes a WebSocket upgrade between the browser socket and local Kody. */
function proxyUpgrade(
	upstreamReq: ReturnType<typeof httpRequest>,
	socket: Duplex,
	head: Buffer,
) {
	upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
		const lines = [
			`HTTP/1.1 101 ${upstreamRes.statusMessage ?? 'Switching Protocols'}`,
		]
		for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
			lines.push(
				`${upstreamRes.rawHeaders[i]}: ${upstreamRes.rawHeaders[i + 1]}`,
			)
		}
		socket.write(`${lines.join('\r\n')}\r\n\r\n`)
		if (upstreamHead.length > 0) socket.write(upstreamHead)
		if (head.length > 0) upstreamSocket.write(head)
		upstreamSocket.pipe(socket).pipe(upstreamSocket)
		upstreamSocket.on('error', () => socket.destroy())
		socket.on('error', () => upstreamSocket.destroy())
	})
	upstreamReq.on('response', (upstreamRes) => {
		socket.end(
			`HTTP/1.1 ${upstreamRes.statusCode ?? 502} ${upstreamRes.statusMessage ?? ''}\r\nconnection: close\r\n\r\n`,
		)
		upstreamRes.resume()
	})
	upstreamReq.on('error', () => socket.destroy())
	upstreamReq.end()
}

const devCallOperations = new Set([
	'jobList',
	'jobRunNow',
	'packageSubscriptionDispatch',
	'webhookSyntheticDispatch',
])

async function readDevCallBody(
	req: IncomingMessage,
): Promise<{ operation: string; input: Record<string, unknown> }> {
	const chunks: Array<Buffer> = []
	for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer))
	const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
		operation?: unknown
		input?: unknown
	}
	if (typeof parsed.operation !== 'string') {
		throw new Error('POST {operation, input}.')
	}
	const input =
		parsed.input &&
		typeof parsed.input === 'object' &&
		!Array.isArray(parsed.input)
			? (parsed.input as Record<string, unknown>)
			: {}
	return { operation: parsed.operation, input }
}
