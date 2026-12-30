import { spawn, type ChildProcess } from 'node:child_process'
import {
	createEgressGateSource,
	egressGateModuleName,
	egressNeedsPrivateNetwork,
	localExecuteEgressPolicy,
	wholeLanCapabilityName,
	type LocalEgressPolicy,
} from './local-egress.js'
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import {
	FsAccessError,
	type EffectiveFs,
	type FsMount,
} from './execution-context/fs-access.js'
import {
	type HostFsRequest,
	handleHostFsRequest,
} from './execution-context/host-fs-bridge.js'
import {
	createHostFsPromisesSource,
	createHostFsSource,
	hostFsShimModules,
} from './host-fs-shim.js'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import {
	assertTokenSafeApiUrl,
	callCapabilityProxy,
	checkCredentialCallMap,
	openCapabilityProxySession,
	type CapabilityProxySession,
} from './capability-proxy.js'
import { forwardLocalGatewayFetchStream } from './local-gateway-fetch-forward.js'
import {
	startLocalRuntimeBridge,
	type LocalRuntimeBridge,
} from './local-runtime-bridge.js'
import { assertLocalPackageScopedSecretWriteAllowed } from './local-package-secret-write.js'
import {
	missingCredentialCallMapFeatureMessage,
	sessionSupportsCredentialCallMap,
	type CredentialCallMapInput,
} from './credential-call-map.js'
import { assertNodeEngine, localExecuteNodeEngine } from './node-engine.js'
import { apiTokenEnvVar } from './defaults.js'
import {
	listSavedPackageImports,
	localExecuteGatewayFetchShimModuleName,
	resolveLocalPackageGraph,
	writePackageModuleFiles as writeGraphModuleFiles,
	type LocalPackageGraph,
} from './local-package-graph.js'
import {
	createLocalEntrySource,
	createLocalRuntimeModuleSource,
	createRuntimeFlatAliasSource,
	createWorkerdConfig,
	localWorkerModuleNames,
	runSecretEnvVar,
	runSecretHeader,
	type WorkerdPackageModuleFile,
} from './local-runtime-source.js'
import {
	BundleError,
	bundleLocalUserModuleWithInputs,
	stripLocalUserModuleTypes,
} from './local-bundle.js'
import { installMockFetchShimModules } from './mock/install-mock-fetch-shim.js'
import {
	resolveMockFetchGateway,
	tryHandleMockGatewayFetchCall,
} from './mock/mock-fetch-gateway.js'
import { redact } from './redact.js'
import type { ToolCallResult } from './tool-result.js'
import {
	ensureExecuteWorkerdBinary,
	WorkerdEnvironmentError,
} from './workerd-binary.js'
import { raiseSignal } from './process-tree.js'
import type { PackageGraphCacheForImports } from './execution-context/package-graph-cache.js'
import type { LocalWorkerTracker } from './execution-context/worker-tracker.js'
import type { PackageGraphCacheMiss } from '@kody-internal/shared/execution-context-protocol/index.ts'

export {
	hasSavedPackageImports,
	listSavedPackageImports,
	localPackageGraphPlatformIssueUrl,
} from './local-package-graph.js'

export type LocalExecuteTiming = {
	/** Package-graph fetch (0 when served from the daemon's cache). */
	packageGraphMs: number
	packageGraphCached: boolean
	packageGraphCacheMiss?: PackageGraphCacheMiss
	/** From the start of the run until the module was ready in workerd. */
	setupMs: number
	executeMs: number
}

export type LocalExecuteInput = {
	code: string
	/** Package-graph cache slot for this requester and the module's imports. */
	packageGraphCache?: PackageGraphCacheForImports
	onTiming?: (timing: LocalExecuteTiming) => void
	/**
	 * `--file` path when that file supplied `code`.
	 * Bundled (relative + npm imports; `kody:*` external) before `main.js` is
	 * written — same resolution shape as hosted execute / publish.
	 */
	modulePath?: string
	params?: unknown
	conversationId?: string
	/**
	 * ADR 0068 call map from `--credential`. Sent as the CapabilityProxy call's
	 * top-level `credentials` field on every hop (and on the preflight check).
	 */
	credentials?: CredentialCallMapInput
	token: string
	apiUrl: string
	/** Used for the package-graph request and proxied CapabilityProxy calls. */
	fetchFn?: typeof fetch
	/** User-owned token org selection (`?org=`). */
	org?: string
	/**
	 * When CapabilityProxy points at the CLI mock, still fetch stamped `kody:@`
	 * modules from prod package-graph with this client (published source only).
	 */
	depResolve?: {
		apiUrl: string
		token: string
		org?: string
		fetchFn?: typeof fetch
	}
	/** Skip the pinned download and run this workerd binary. */
	workerdPath?: string
	allowPrivateNetwork?: boolean
	/**
	 * Outbound network policy (execution-context runs pass the grant's egress).
	 * Defaults to public-only, or public + LAN with `allowPrivateNetwork`.
	 */
	egress?: LocalEgressPolicy
	/**
	 * Asked before each named local network use, so a destination the machine
	 * narrowed or removed during the run stops working.
	 */
	lanStillCovers?: (lan: {
		capability: string
		host: string
		port: number
	}) => Promise<boolean>
	/**
	 * Hosts that may hit the real network under --target mock when
	 * `.kody/mocks.ts` is active (never carries real secrets).
	 */
	passthroughHosts?: ReadonlyArray<string>
	/** Package root for optional `.kody/mocks.ts` (mock only). */
	packageRoot?: string
	/** `--target` for mock fetch gateway gating (default prod → no mocks). */
	target?: 'prod' | 'mock'
	onStatus?: (message: string) => void
	/** Aborting kills workerd and ends the run with a cancelled error. */
	signal?: AbortSignal
	/**
	 * Execution-context host folders (server grant ∩ local policy). When the
	 * grant names any folder, `node:fs` resolves through the bridge-backed shim.
	 */
	/** Current host folders (server grant ∩ local policy), checked on every host fs call. */
	hostFs?: () => EffectiveFs
	/**
	 * Serves `kody.command.<name>` on an execution context (ADR 0093).
	 * `authorize` asks Kody (grant + opt-in + audit) before a process starts.
	 * Absent: the call goes to Kody, which says commands need a context.
	 */
	hostCommands?: (call: {
		name: string
		args: unknown
		signal: AbortSignal
		authorize: (input: Record<string, unknown>) => Promise<void>
	}) => Promise<unknown>
	/** Told about the workerd process so a daemon can reap it after a crash. */
	workerTracker?: LocalWorkerTracker
}

type SandboxResponse = {
	result?: unknown
	error?: string | { code: string; message: string }
	logs?: Array<string>
}

const workerdStartTimeoutMs = 30_000
const cancelledError = 'Local execute was cancelled before it finished.'
const setupCancelled = Symbol('setup cancelled')

let workerdAcquisition: Promise<string> | undefined

/** One in-flight workerd download per process, so a retry after a cancel reuses it. */
function acquireWorkerdBinary(onStatus: LocalExecuteInput['onStatus']) {
	workerdAcquisition ??= ensureExecuteWorkerdBinary({
		onDownload: (url) =>
			onStatus?.(`Downloading workerd for local execute from ${url}…`),
	}).finally(() => {
		workerdAcquisition = undefined
	})
	return workerdAcquisition
}

/** Settles with `setupCancelled` as soon as `signal` aborts, even if `work` stalls. */
function untilAborted<T>(
	work: Promise<T>,
	signal: AbortSignal | undefined,
): Promise<T | typeof setupCancelled> {
	if (!signal) return work
	return new Promise((resolve, reject) => {
		const onAbort = () => resolve(setupCancelled)
		if (signal.aborted) onAbort()
		else signal.addEventListener('abort', onAbort, { once: true })
		work.then(
			(value) => {
				signal.removeEventListener('abort', onAbort)
				resolve(value)
			},
			(error: unknown) => {
				signal.removeEventListener('abort', onAbort)
				reject(error)
			},
		)
	})
}
const workerdExitGraceMs = 1_000

export const savedPackageImportLocalResolveStatus =
	'Module imports saved packages (kody:@…). Fetching stamped package modules for local workerd bundling (no cloud kody.execute defer).'

export const localExecutePackageGraphResolveStatus =
	'Fetching local-execute package graph (gateway-fetch shim + any stamped kody:@ modules).'

export async function runLocalExecute(
	input: LocalExecuteInput,
): Promise<ToolCallResult> {
	assertNodeEngine(localExecuteNodeEngine)
	assertTokenSafeApiUrl(input.apiUrl)
	const setupStartedAt = new Date()
	const setupStartedMs = performance.now()
	const cancelledDuringSetup = () =>
		buildLocalExecuteResult({
			sandbox: { error: cancelledError },
			startedAt: setupStartedAt,
			endedAt: new Date(),
			conversationId: input.conversationId,
		})
	if (input.signal?.aborted) return cancelledDuringSetup()
	let code: string
	if (input.modulePath !== undefined) {
		const bundled = await bundleLocalUserModuleWithInputs(input.modulePath)
		if (bundled.wasmModules.length > 0) {
			throw new BundleError(
				`Could not bundle ${input.modulePath}: WebAssembly is only available through a published package; import one that uses it.`,
				[],
			)
		}
		code = bundled.code
	} else {
		const stripped = await stripLocalUserModuleTypes(input.code)
		if ('syntaxError' in stripped) {
			return buildLocalExecuteResult({
				sandbox: { error: stripped.syntaxError },
				startedAt: setupStartedAt,
				endedAt: new Date(),
				conversationId: input.conversationId,
			})
		}
		code = stripped.code
	}
	const client = {
		apiUrl: input.apiUrl,
		token: input.token,
		fetchFn: input.fetchFn,
		...(input.org ? { org: input.org } : {}),
	}
	// Skip the session preflight on the hot path (package-graph authenticates).
	// `--credential` still opens a session for feature detection + call-map check.
	let credentials = input.credentials
	let pinnedCredentials: CredentialCallMapInput | undefined
	if (credentials) {
		const supported = await untilAborted(
			(async () => {
				const session = await openCapabilityProxySession(client)
				assertCredentialCallMapSupported(session, input)
			})(),
			input.signal,
		)
		if (supported === setupCancelled) return cancelledDuringSetup()
	}

	// Always fetch package-graph: origin returns the gateway-fetch shim even
	// when there are no `kody:@` imports so ambient `{{secret:…}}` fetch hops
	// (or fails closed) instead of sending a raw placeholder (kody#3020).
	const savedPackageImports = await listSavedPackageImports(code)
	const importsSavedPackages = savedPackageImports.length > 0
	input.onStatus?.(
		importsSavedPackages
			? savedPackageImportLocalResolveStatus
			: localExecutePackageGraphResolveStatus,
	)
	if (input.signal?.aborted) return cancelledDuringSetup()
	const graphStartedMs = performance.now()
	// The cached graph is a revalidation hint: origin re-checks access and
	// package commits on every run and resends modules that changed.
	// The slot is named by the imports, which are all the request sends of
	// this module: new source with the same imports revalidates the same graph.
	const graphCache = input.packageGraphCache?.(savedPackageImports)
	const cachedGraph = graphCache?.get()
	const packageGraph = await untilAborted(
		resolveLocalPackageGraph({
			...client,
			code,
			conversationId: input.conversationId,
			...(cachedGraph ? { cached: cachedGraph } : {}),
			...(input.depResolve ? { depResolve: input.depResolve } : {}),
			...(input.packageRoot ? { packageRoot: input.packageRoot } : {}),
			onStatus: input.onStatus,
		}),
		input.signal,
	)
	if (packageGraph === setupCancelled) return cancelledDuringSetup()
	// A reused graph is already stored; only a new revision is written.
	if (packageGraph.revision && !packageGraph.reused) {
		graphCache?.set(packageGraph)
	}
	const packageGraphMs = performance.now() - graphStartedMs
	const packageGraphCacheMiss = packageGraph.reused
		? undefined
		: !graphCache
			? 'no_cache'
			: !packageGraph.revision
				? 'no_revision'
				: cachedGraph
					? 'revision_changed'
					: 'no_entry'

	if (credentials) {
		// Every signed binding carries the run's entry packages, so imported
		// packages' needs count here. Claim a direct import's binding: origin
		// checks `package:execute` on it, which a bundled dependency may fail.
		const entryBinding = packageGraph.imports
			.map((specifier) => packageGraph.packageIdsByImport?.[specifier])
			.map((packageId) =>
				packageId ? packageGraph.packageBindings?.[packageId] : undefined,
			)
			.find((binding) => binding !== undefined)
		input.onStatus?.('Checking --credential picks against CapabilityProxy…')
		const preflight = await untilAborted(
			checkCredentialCallMap({
				...client,
				credentials,
				conversationId: input.conversationId,
				...(entryBinding ? { packageId: entryBinding } : {}),
			}),
			input.signal,
		)
		if (preflight === setupCancelled) return cancelledDuringSetup()
		credentials = preflight.credentials ?? credentials
		pinnedCredentials = preflight.credentials
		for (const warning of preflight.warnings) {
			input.onStatus?.(warning)
		}
	}

	const workerdPath =
		input.workerdPath ??
		(await untilAborted(acquireWorkerdBinary(input.onStatus), input.signal))
	if (workerdPath === setupCancelled) return cancelledDuringSetup()

	const runSecret = randomBytes(32).toString('hex')
	const workDir = await mkdtemp(join(tmpdir(), 'kody-local-'))
	let child: ChildProcess | undefined
	let bridge: LocalRuntimeBridge | undefined
	// SIGTERM makes workerd drain in-flight requests, which a hung module never finishes.
	const stopWorkerd = () => child?.kill('SIGKILL')
	input.signal?.addEventListener('abort', stopWorkerd, { once: true })
	const cancelled = () => finish({ error: cancelledError })
	const releaseSignals = cleanupOnSignal(() => {
		stopWorkerd()
		rmSync(workDir, { recursive: true, force: true })
	})
	const startedAt = new Date()
	const finish = (sandbox: SandboxResponse) =>
		buildLocalExecuteResult({
			sandbox,
			startedAt,
			endedAt: new Date(),
			conversationId: input.conversationId,
		})
	try {
		const mockFetchGateway = await resolveMockFetchGateway({
			target: input.target ?? 'prod',
			packageRoot: input.packageRoot,
			passthroughHosts: input.passthroughHosts,
			allowPrivateNetwork: input.allowPrivateNetwork,
			onStatus: input.onStatus,
		})
		const startFs = input.hostFs?.()
		const hostFs =
			input.hostFs &&
			startFs &&
			(startFs.mounts.length > 0 || startFs.grantRoots.length > 0)
				? input.hostFs
				: undefined
		// One ask per folder per run; a refusal is asked again on the next call.
		const folderAsks = new Map<string, Promise<void>>()
		const authorizeFolder = async (mount: FsMount) => {
			let ask = folderAsks.get(mount.name)
			if (!ask) {
				ask = callCapabilityProxy({
					...client,
					path: ['kody', 'fs', 'authorize'],
					args: [{ capability: mount.name }],
					conversationId: input.conversationId,
					signal: input.signal,
				}).then(
					() => undefined,
					(error: unknown) => {
						folderAsks.delete(mount.name)
						throw new FsAccessError(
							'EACCES',
							error instanceof Error ? error.message : String(error),
						)
					},
				)
				folderAsks.set(mount.name, ask)
			}
			await ask
		}
		bridge = await startLocalRuntimeBridge({
			runSecret,
			forwardCall: async (call, signal) => {
				if (
					call.path.length === 3 &&
					call.path[0] === 'kody' &&
					call.path[1] === 'fs' &&
					call.path[2] === 'authorize'
				) {
					// Only the daemon's own hop (authorizeFolder above) may authorize.
					throw new Error(
						'kody.fs.authorize is internal; use node:fs on the folder and Kody is asked for you. (invalid_request)',
					)
				}
				if (
					call.path.length === 3 &&
					call.path[0] === 'kody' &&
					call.path[1] === 'lan' &&
					call.path[2] === 'authorize'
				) {
					// Only the egress gate's hop (authorizeLan below) may authorize.
					throw new Error(
						'kody.lan.authorize is internal; fetch the address and Kody is asked for you. (invalid_request)',
					)
				}
				if (
					call.path.length === 3 &&
					call.path[0] === 'kody' &&
					call.path[1] === 'command' &&
					call.path[2] === 'authorize'
				) {
					// Only the daemon's own hop (below) may authorize, so run code
					// cannot write command_started rows for commands that never ran.
					throw new Error(
						'kody.command.authorize is internal; call kody.command.run or kody.command.start. (invalid_request)',
					)
				}
				const hostCommands = input.hostCommands
				if (
					hostCommands &&
					call.path.length === 3 &&
					call.path[0] === 'kody' &&
					call.path[1] === 'command' &&
					call.path[2] !== 'authorize'
				) {
					return await hostCommands({
						name: call.path[2] as string,
						args: call.args[0],
						signal,
						authorize: async (authorizeInput) => {
							await callCapabilityProxy({
								...client,
								path: ['kody', 'command', 'authorize'],
								args: [authorizeInput],
								conversationId: input.conversationId,
								signal,
							})
						},
					})
				}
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
					conversationId: input.conversationId,
					...(credentials !== undefined ? { credentials } : {}),
					signal,
				})
			},
			...(input.egress?.lan?.length || input.egress?.askWholeLan
				? {
						authorizeLan: async (lan: {
							capability: string
							host: string
							port: number
						}) => {
							if (
								lan.capability !== wholeLanCapabilityName &&
								input.lanStillCovers &&
								!(await input.lanStillCovers(lan))
							) {
								throw new Error(
									`This machine no longer allows ${lan.host}:${lan.port} for local network destination "${lan.capability}". (machine_capability_off)`,
								)
							}
							await callCapabilityProxy({
								...client,
								path: ['kody', 'lan', 'authorize'],
								args: [lan],
								conversationId: input.conversationId,
								signal: input.signal,
							})
						},
					}
				: {}),
			...(hostFs
				? {
						forwardHostFs: async (body: unknown) =>
							await handleHostFsRequest(
								{ ...hostFs(), authorize: authorizeFolder },
								body as HostFsRequest,
							),
					}
				: {}),
			forwardGatewayFetchStream: async ({ request, response, signal }) => {
				await forwardLocalGatewayFetchStream({
					request,
					response,
					signal,
					client,
					...(input.credentials
						? { credentialSelections: input.credentials }
						: {}),
					...(pinnedCredentials ? { pinnedCredentials } : {}),
					...(mockFetchGateway ? { mockFetchGateway } : {}),
				})
			},
		})
		const files = { entry: 'entry.js', user: 'main.js', runtime: 'runtime.js' }
		let packageModules = await writePackageModuleFiles(workDir, packageGraph)
		let gatewayFetchShimModules: Array<string> = packageGraph.modules
			.map((module) => module.name)
			.filter((name) => name === localExecuteGatewayFetchShimModuleName)
		if (mockFetchGateway) {
			const installed = await installMockFetchShimModules({
				workDir,
				packageModules,
			})
			packageModules = installed.packageModules
			gatewayFetchShimModules = installed.sideEffectModules
		}
		if (hostFs) {
			const routeRoots = [
				...new Set([
					...startFs!.mounts.map((mount) => mount.path),
					...startFs!.grantRoots,
				]),
			]
			await writeFile(
				join(workDir, hostFsShimModules[0].file),
				createHostFsSource(),
			)
			await writeFile(
				join(workDir, hostFsShimModules[1].file),
				createHostFsPromisesSource({ routeRoots }),
			)
			packageModules = [...packageModules, ...hostFsShimModules]
		}
		await writeFile(
			join(workDir, files.entry),
			createLocalEntrySource({
				sideEffectModules: gatewayFetchShimModules,
				...(hostFs ? { hostFsModule: hostFsShimModules[1].name } : {}),
				...(packageGraph.modules.some(
					(module) => module.name === localExecuteGatewayFetchShimModuleName,
				)
					? { packageRuntimeModule: localExecuteGatewayFetchShimModuleName }
					: {}),
			}),
		)
		await writeFile(join(workDir, files.user), code)
		await writeFile(
			join(workDir, files.runtime),
			createLocalRuntimeModuleSource(),
		)
		await writeFile(
			join(workDir, localWorkerModuleNames.runtimeFlatAlias),
			createRuntimeFlatAliasSource(),
		)
		const egressPolicy =
			input.egress ?? localExecuteEgressPolicy(input.allowPrivateNetwork)
		await writeFile(
			join(workDir, egressGateModuleName),
			createEgressGateSource(),
		)
		const configPath = join(workDir, 'config.capnp')
		await writeFile(
			configPath,
			createWorkerdConfig({
				bridgePort: bridge.port,
				files,
				packageModules,
				allowPrivateNetwork: egressNeedsPrivateNetwork(egressPolicy),
				egress: { policy: egressPolicy, gateFile: egressGateModuleName },
			}),
		)

		const env: NodeJS.ProcessEnv = {
			...process.env,
			[runSecretEnvVar]: runSecret,
		}
		delete env[apiTokenEnvVar]
		if (input.signal?.aborted) return cancelled()
		child = spawn(workerdPath, ['serve', configPath, '--control-fd=3'], {
			cwd: workDir,
			env,
			stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
			windowsHide: true,
		})
		const workerdPid = child.pid
		if (workerdPid !== undefined && input.workerTracker) {
			const tracker = input.workerTracker
			tracker.started({ pid: workerdPid, configPath })
			child.once('exit', () => tracker.exited(workerdPid))
		}
		const workerd = watchWorkerd(child)
		const started = await workerd.listening
		if (input.signal?.aborted) return cancelled()
		if ('exitDetail' in started) {
			return finish({
				error: `Local execute could not load the module${started.exitDetail}`,
			})
		}
		let response: { status: number; body: string }
		const executeStartedMs = performance.now()
		try {
			response = await postToWorkerd({
				port: started.port,
				runSecret,
				body: JSON.stringify(
					input.params === undefined ? {} : { params: input.params },
				),
			})
		} catch (error) {
			if (input.signal?.aborted) return cancelled()
			const exitDetail = await Promise.race([
				workerd.exited,
				delay(workerdExitGraceMs, null),
			])
			if (exitDetail !== null)
				throw new Error(`workerd exited during the run${exitDetail}`)
			const reason = error instanceof Error ? error.message : String(error)
			throw new Error(
				`Local execute run failed (${reason}).${workerd.stderr()}`,
			)
		}
		input.onTiming?.({
			packageGraphMs: Math.round(packageGraphMs),
			packageGraphCached: packageGraph.reused === true,
			packageGraphCacheMiss,
			setupMs: Math.round(executeStartedMs - setupStartedMs),
			executeMs: Math.round(performance.now() - executeStartedMs),
		})
		if (response.status !== 200) {
			throw new Error(
				`Local execute runtime returned HTTP ${response.status}.${workerd.stderr()}`,
			)
		}
		return finish(JSON.parse(response.body) as SandboxResponse)
	} finally {
		input.signal?.removeEventListener('abort', stopWorkerd)
		releaseSignals()
		stopWorkerd()
		await bridge?.close()
		// Windows keeps a dead process's files locked until it has exited.
		if (child && child.exitCode === null && child.signalCode === null) {
			await new Promise((resolve) => child?.once('exit', resolve))
		}
		await rm(workDir, {
			recursive: true,
			force: true,
			maxRetries: 10,
			retryDelay: 100,
		})
	}
}

async function writePackageModuleFiles(
	workDir: string,
	graph: LocalPackageGraph,
): Promise<Array<WorkerdPackageModuleFile>> {
	return await writeGraphModuleFiles(workDir, graph, writeFile, join)
}

/** Same envelope as cloud execute so `formatToolResult` and `--json` behave identically. */
export function buildLocalExecuteResult(input: {
	sandbox: SandboxResponse
	startedAt: Date
	endedAt: Date
	conversationId?: string
}): ToolCallResult {
	const { sandbox } = input
	const logs = sandbox.logs ?? []
	const base = {
		...(input.conversationId !== undefined
			? { conversationId: input.conversationId }
			: {}),
		timing: {
			startedAt: input.startedAt.toISOString(),
			endedAt: input.endedAt.toISOString(),
			durationMs: input.endedAt.getTime() - input.startedAt.getTime(),
		},
	}
	if (sandbox.error !== undefined) {
		const message =
			typeof sandbox.error === 'string' ? sandbox.error : sandbox.error.message
		return {
			content: [{ type: 'text', text: `Error: ${message}` }],
			structuredContent: {
				...base,
				returnedBytes: 0,
				error: sandbox.error,
				logs,
			},
			isError: true,
		}
	}
	const text =
		typeof sandbox.result === 'string'
			? sandbox.result
			: (JSON.stringify(sandbox.result, null, 2) ?? 'undefined')
	const serialized =
		typeof sandbox.result === 'string'
			? sandbox.result
			: (JSON.stringify(sandbox.result) ?? 'undefined')
	return {
		content: [{ type: 'text', text }],
		structuredContent: {
			...base,
			returnedBytes: Buffer.byteLength(serialized),
			result: sandbox.result,
			logs,
		},
		isError: false,
	}
}

/**
 * `finally` does not run when the CLI is killed by a signal; without this,
 * workerd is orphaned and the user's module stays in the temp dir.
 */
function cleanupOnSignal(cleanup: () => void): () => void {
	const signals: Array<NodeJS.Signals> = ['SIGINT', 'SIGTERM', 'SIGHUP']
	const release = () => {
		for (const signal of signals) process.off(signal, handler)
	}
	const handler = (signal: NodeJS.Signals) => {
		release()
		cleanup()
		raiseSignal(signal)
	}
	for (const signal of signals) process.once(signal, handler)
	return release
}

function watchWorkerd(child: ChildProcess) {
	let stderrText = ''
	child.stderr?.on('data', (chunk: Buffer) => {
		stderrText += chunk.toString('utf8')
	})
	child.stdout?.resume()
	const stderr = () => {
		const trimmed = redact(stderrText.trim())
		return trimmed ? `\n${trimmed}` : ''
	}
	const exited = new Promise<string>((resolve) => {
		child.once('exit', (code, signal) => {
			resolve(` (workerd exit ${signal ?? code})${stderr()}`)
		})
	})
	const listening = new Promise<{ port: number } | { exitDetail: string }>(
		(resolve, reject) => {
			const control = child.stdio[3] as Readable | null
			let buffered = ''
			const timer = setTimeout(() => {
				reject(
					new WorkerdEnvironmentError(
						`workerd did not start within ${workerdStartTimeoutMs / 1000}s.${stderr()}`,
					),
				)
			}, workerdStartTimeoutMs)
			control?.on('data', (chunk: Buffer) => {
				buffered += chunk.toString('utf8')
				for (const line of buffered.split('\n')) {
					const port = parseListenPort(line)
					if (port !== null) {
						clearTimeout(timer)
						resolve({ port })
					}
				}
			})
			child.once('error', (error) => {
				clearTimeout(timer)
				reject(
					new WorkerdEnvironmentError(
						`Could not start workerd: ${error.message}`,
						{ cause: error },
					),
				)
			})
			void exited.then((exitDetail) => {
				clearTimeout(timer)
				resolve({ exitDetail })
			})
		},
	)
	return { listening, exited, stderr }
}

function parseListenPort(line: string): number | null {
	if (!line.trim()) return null
	try {
		const event = JSON.parse(line) as {
			event?: string
			socket?: string
			port?: number
		}
		return event.event === 'listen' &&
			event.socket === 'http' &&
			typeof event.port === 'number'
			? event.port
			: null
	} catch {
		return null
	}
}

/** node:http rather than fetch: local runs have no time limit, and fetch gives up after 300s. */
function postToWorkerd(input: {
	port: number
	runSecret: string
	body: string
}): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const request = httpRequest(
			{
				host: '127.0.0.1',
				port: input.port,
				method: 'POST',
				path: '/',
				headers: {
					'content-type': 'application/json',
					'content-length': Buffer.byteLength(input.body),
					[runSecretHeader]: input.runSecret,
				},
			},
			(response) => {
				readBody(response).then(
					(body) => resolve({ status: response.statusCode ?? 0, body }),
					reject,
				)
			},
		)
		request.on('error', reject)
		request.end(input.body)
	})
}

function assertCredentialCallMapSupported(
	session: CapabilityProxySession,
	input: LocalExecuteInput,
): void {
	if (!input.credentials) return
	if (sessionSupportsCredentialCallMap(session.features)) return
	throw new Error(missingCredentialCallMapFeatureMessage())
}

async function readBody(stream: IncomingMessage): Promise<string> {
	const chunks: Array<Buffer> = []
	for await (const chunk of stream) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
	}
	return Buffer.concat(chunks).toString('utf8')
}
