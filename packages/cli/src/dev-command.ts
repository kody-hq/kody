/**
 * `kody dev` and its agent-facing subcommands: serve, fetch, job, webhook,
 * emit, check. Covers the four package surfaces: exports (via execute/invoke
 * against the local package), webhooks, schedules (job once), and subscriptions.
 */

import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
	detectCredentialedFetchInSource,
	mocksSuggestionDetail,
	type CredentialedFetchSignal,
} from './credentialed-fetch-scan.js'
import { formatFetchBodySecretResolutionWarning } from './fetch-body-secret-resolution.js'
import { publishOutsideCloudAdvice } from './publish-limit-advice.js'
import { findPackageFetchBodyWarnings } from './fetch-body-package-scan.js'
import {
	buildLocalPackageContext,
	runLocalPackageModule,
} from './local-package-run.js'
import { ensureMockTarget, type MockServer } from './mock/mock-server.js'
import { packageMocksRelativePath } from './mock/load-package-mocks.js'
import {
	startPackageAppDev,
	type LocalKodyUpstream,
	type PackageAppDevServer,
} from './package-app-dev.js'
import {
	loadPackageManifest,
	resolveExportModulePath,
	resolvePackagePath,
	type KodyPackageManifest,
} from './package-manifest.js'
import { StructuredCliError } from './structured-error.js'
import type { KodyTarget } from './target.js'
import { formatToolResult } from './tool-result.js'
import { bundleLocalUserModuleWithInputs } from './local-bundle.js'
import {
	collectPackageCheckFiles,
	formatUnpublishedBundleInputMessage,
	type PackageCheckFiles,
	listPackageCheckPaths,
	unpublishedBundleInputPaths,
} from './package-check-files.js'
import { formatDevEvent, type DevEvent } from './dev/dev-events.js'
import { defaultDevPort, reserveDevPort } from './dev/dev-port.js'
import {
	devCallUnavailable,
	resolveLocalKodySession,
} from './dev/local-kody-session.js'
import {
	assertDevHostAllowed,
	defaultDevHost,
	devHostExposureWarning,
} from './dev/dev-host.js'
import {
	devStatusPath,
	findRunningDevServer,
	removeDevRegistration,
	writeDevRegistration,
} from './dev/dev-registry.js'

export { parseDevPort } from './dev/dev-port.js'
export { parseDevHost } from './dev/dev-host.js'

export type DevIo = {
	stdout: (text: string) => void
	stderr: (text: string) => void
}

export type DevAuth = {
	token: string
	apiUrl: string
	/** User-owned token org selection (`?org=`) for --target prod hops. */
	org?: string
	/**
	 * When target is mock: fetch stamped `kody:@` modules from prod while
	 * CapabilityProxy stays on the mock.
	 */
	depResolve?: {
		apiUrl: string
		token: string
		org?: string
	}
	/** Hosts allowed for real network when `.kody/mocks.ts` is active (mock only). */
	passthroughHosts?: ReadonlyArray<string>
	/** Present when target is mock and this command started (or reused) it. */
	mockServer?: MockServer
	closeMock?: () => Promise<void>
}

export async function resolveDevAuth(input: {
	target: KodyTarget
	token: string
	apiUrl: string
	org?: string
	/** Mock identity org slug (`--org`); defaults to mock-org. */
	orgSlug?: string
	resetStorage?: boolean
	onStatus?: (message: string) => void
	sessionId?: string
	packageId?: string
	depResolve?: DevAuth['depResolve']
	passthroughHosts?: ReadonlyArray<string>
}): Promise<DevAuth> {
	if (input.target !== 'mock') {
		return {
			token: input.token,
			apiUrl: input.apiUrl,
			...(input.org ? { org: input.org } : {}),
			...(input.passthroughHosts?.length
				? { passthroughHosts: input.passthroughHosts }
				: {}),
		}
	}
	const ensured = await ensureMockTarget({
		sessionId: input.sessionId,
		resetStorage: input.resetStorage,
		onStatus: input.onStatus,
		packageId: input.packageId,
		orgSlug: input.orgSlug ?? input.org,
	})
	let mockClosed = false
	return {
		token: ensured.token,
		apiUrl: ensured.apiUrl,
		...(input.org ? { org: input.org } : {}),
		...(input.depResolve ? { depResolve: input.depResolve } : {}),
		...(input.passthroughHosts?.length
			? { passthroughHosts: input.passthroughHosts }
			: {}),
		mockServer: ensured.server,
		closeMock: ensured.started
			? async () => {
					if (mockClosed) return
					mockClosed = true
					await ensured.server.close()
				}
			: undefined,
	}
}

export async function runDevServe(input: {
	target: KodyTarget
	auth: DevAuth
	/** Proxy listen address (`--host`); default 127.0.0.1. */
	host?: string
	/** `--expose-prod`: allow a non-loopback `--host` with `--target prod`. */
	exposeProd?: boolean
	port?: number
	appBasePath?: string
	allowPrivateNetwork?: boolean
	passthroughHosts?: ReadonlyArray<string>
	/** Inject the live-reload client into HTML responses (default true). */
	liveReload?: boolean
	/** Warn when one request runs longer than this (ms); 0 turns it off. */
	cpuLimitMs?: number
	/** NDJSON events on stdout instead of human output. */
	json?: boolean
	/** Write `{ url, localUrl, port, basePath, pid, statusUrl }` here once the first build settles. */
	readyFile?: string
	cwd?: string
	io: DevIo
	/** Injected for tests — when set, serve returns immediately after start. */
	serveOnce?: boolean
	/** Start the real local Kody workers (`@kodycodes/dev-runtime`) for this package. */
	startLocalKody?: (
		manifest: Awaited<ReturnType<typeof loadPackageManifest>>,
		/** Port the app will be served on; local Kody builds its origin from it. */
		packageAppPort: number,
		/** Dev events from the local workers (their `console.error` lines). */
		onEvent: (event: DevEvent) => void,
	) => Promise<{
		upstream: LocalKodyUpstream
		close: () => Promise<void>
		api?: { origin: string; apiToken: string }
	}>
}): Promise<number> {
	if (input.host !== undefined) {
		assertDevHostAllowed({
			bindHost: input.host,
			target: input.target,
			exposeProd: input.exposeProd === true,
		})
	}
	const manifest = await loadPackageManifest(input.cwd)
	const running = await findRunningDevServer({
		root: manifest.root,
		target: input.target,
	})
	if (running && (input.port === undefined || input.target === 'mock')) {
		const { registration } = running
		throw new StructuredCliError({
			code: 'dev_already_running',
			target: input.target,
			message: `kody dev is already running for ${manifest.name} at ${registration.origin}${registration.basePath || '/'} (pid ${registration.pid}).`,
			fix:
				input.target === 'mock'
					? `Reuse it (\`kody dev fetch <path>\` and \`kody execute --target mock\` attach automatically), or stop it with \`kill ${registration.pid}\`. A second mock server cannot share this package's local state.`
					: `Reuse it (\`kody dev fetch <path>\` attaches automatically), stop it with \`kill ${registration.pid}\`, or pass --port to start a second server.`,
		})
	}
	const onEvent = input.json
		? (event: DevEvent) => writeJsonEvent(input.io, event)
		: (event: DevEvent) => writeDevEvent(input.io, event)
	let registered = false
	let server: Awaited<ReturnType<typeof startPackageAppDev>>
	// Until the dev server is up, local Kody events go straight to the terminal;
	// after that they also land in its status for `kody app check` to read.
	let localKodyEvent = onEvent
	// Local Kody is configured with the app's origin, so the port is settled
	// before it starts and the dev server then binds exactly that port.
	const localKodyPort = input.startLocalKody
		? await reserveDevPort({
				host: input.host ?? defaultDevHost,
				port: input.port ?? defaultDevPort(manifest.kodyId),
				explicit: input.port !== undefined,
			})
		: undefined
	const localKody =
		input.startLocalKody && localKodyPort !== undefined
			? await input.startLocalKody(manifest, localKodyPort, (event) =>
					localKodyEvent(event),
				)
			: null
	try {
		server = await startPackageAppDev({
			manifest,
			...(localKody ? { localKody: localKody.upstream } : {}),
			token: input.auth.token,
			apiUrl: input.auth.apiUrl,
			target: input.target,
			...(input.host !== undefined ? { host: input.host } : {}),
			port: localKodyPort ?? input.port,
			defaultPort: defaultDevPort(manifest.kodyId),
			appBasePath: input.appBasePath,
			...(input.auth.org ? { org: input.auth.org } : {}),
			...(input.auth.depResolve ? { depResolve: input.auth.depResolve } : {}),
			...(input.passthroughHosts?.length
				? { passthroughHosts: input.passthroughHosts }
				: input.auth.passthroughHosts?.length
					? { passthroughHosts: input.auth.passthroughHosts }
					: {}),
			allowPrivateNetwork: input.allowPrivateNetwork,
			liveReload: input.liveReload ?? true,
			...(input.cpuLimitMs !== undefined
				? { cpuLimitMs: input.cpuLimitMs }
				: {}),
			onStatus: (message) => input.io.stderr(`${message}\n`),
			onError: (message) => input.io.stderr(`${message}\n`),
			onEvent,
			// Register as soon as the port is bound so a second `kody dev`
			// during the first build hits `dev_already_running` instead of
			// stealing the next free port and overwriting the registry.
			// A `--port` server beside a running one leaves its registration
			// alone so attaching commands keep talking to the first server.
			onListening: async ({ port, localUrl, appBasePath }) => {
				if (running) return
				await writeDevRegistration({
					pid: process.pid,
					origin: localUrl,
					port,
					basePath: appBasePath,
					target: input.target,
					root: manifest.root,
					...(input.auth.org ? { org: input.auth.org } : {}),
					...(manifest.appId && manifest.appId !== 'default'
						? { appId: manifest.appId }
						: {}),
					...(localKody?.api ? { localKody: localKody.api } : {}),
				})
				registered = true
			},
		})
		localKodyEvent = server.emit
	} catch (error) {
		if (registered) {
			await removeDevRegistration(
				manifest.root,
				process.pid,
				input.target,
			).catch(() => {})
		}
		await input.auth.closeMock?.()
		await localKody?.close()
		throw error
	}
	const shutdown = async () => {
		await server.close()
		await localKody?.close()
		await removeDevRegistration(manifest.root, process.pid, input.target).catch(
			() => {},
		)
		if (input.readyFile)
			await removeOwnedReadyFile(input.readyFile, process.pid)
		await input.auth.closeMock?.()
	}
	try {
		const status = server.status()
		const statusUrl = `${server.localUrl}${devStatusPath}`
		const networkUrls = server.networkUrls.map(
			(origin) => `${origin}${server.appBasePath || '/'}`,
		)
		const ready = {
			url: status.url,
			localUrl: `${server.localUrl}${server.appBasePath || '/'}`,
			port: server.port,
			basePath: server.appBasePath,
			pid: process.pid,
			statusUrl,
			...(input.host !== undefined ? { networkUrls } : {}),
		}
		const exposure =
			input.host !== undefined
				? devHostExposureWarning({ bindHost: input.host, target: input.target })
				: null
		if (exposure) {
			input.io.stderr(exposure)
			if (networkUrls.length === 0) {
				input.io.stderr(
					'warning: no non-internal network address found on this machine; other devices cannot reach kody dev yet.\n',
				)
			}
		}
		if (input.readyFile) {
			await mkdir(dirname(input.readyFile), { recursive: true })
			await writeFile(input.readyFile, `${JSON.stringify(ready, null, 2)}\n`)
		}
		if (input.json) {
			input.io.stdout(
				`${JSON.stringify({
					type: 'ready',
					ts: new Date().toISOString(),
					...ready,
					target: input.target,
					package: status.package,
					buildId: status.buildId,
					state: status.state,
				})}\n`,
			)
		} else {
			input.io.stdout(
				`kody dev listening on ${status.url}\n` +
					(server.localUrl !== server.hostedUrl
						? `local: ${server.localUrl}${server.appBasePath || '/'}\n`
						: '') +
					networkUrls
						.filter((url) => url !== status.url)
						.map((url) => `network: ${url}\n`)
						.join('') +
					`target: ${input.target}\n` +
					`package: ${manifest.name} (${manifest.kodyId})\n` +
					`status: ${statusUrl}\n` +
					`Agents: kody dev fetch /path | job <name> | webhook <name> --body file.json | emit <event> --body file.json | check\n`,
			)
		}
	} catch (error) {
		// Ready-file failures must not leave the listen handles up.
		await shutdown().catch(() => {})
		throw error
	}
	if (input.serveOnce) {
		await shutdown()
		return 0
	}
	await new Promise<void>((resolveWait) => {
		const signals: Array<NodeJS.Signals> = ['SIGINT', 'SIGTERM', 'SIGHUP']
		const stop = async () => {
			for (const signal of signals) process.off(signal, onSig)
			await shutdown()
			resolveWait()
		}
		const onSig = () => {
			void stop()
		}
		for (const signal of signals) process.on(signal, onSig)
	})
	return 0
}

/**
 * `kody dev fetch` against an already running `kody dev` for this package and
 * target, if there is one. Returns null when nothing is running so the caller
 * can boot a one-shot server.
 */
export async function tryAttachedDevFetch(input: {
	target: KodyTarget
	path: string
	method?: string
	body?: string
	cwd?: string
	json?: boolean
	io: DevIo
}): Promise<number | null> {
	let root: string
	let appId: string
	try {
		const manifest = await loadPackageManifest(input.cwd)
		root = manifest.root
		appId = manifest.appId ?? 'default'
	} catch {
		return null
	}
	const running = await findRunningDevServer({
		root,
		target: input.target,
		appId,
	})
	if (!running) return null
	const { registration } = running
	const rest = input.path.startsWith('/') ? input.path : `/${input.path}`
	const url = new URL(
		`${registration.basePath}${rest === '/' && registration.basePath ? '' : rest}` ||
			'/',
		registration.origin,
	)
	input.io.stderr(
		`Attached to running kody dev (pid ${registration.pid}) at ${registration.origin}\n`,
	)
	const response = await fetch(url, {
		method: input.method ?? 'GET',
		headers: input.body ? { 'content-type': 'application/json' } : undefined,
		body: input.body,
	})
	const body = await response.text()
	const headers: Record<string, string> = {}
	response.headers.forEach((value, key) => {
		headers[key] = value
	})
	const result = { status: response.status, headers, body }
	if (input.json) {
		input.io.stdout(`${JSON.stringify(result, null, 2)}\n`)
	} else {
		input.io.stdout(`HTTP ${result.status}\n${result.body}\n`)
	}
	return result.status >= 400 ? 1 : 0
}

export async function runDevFetch(input: {
	target: KodyTarget
	auth: DevAuth
	path: string
	method?: string
	body?: string
	port?: number
	appBasePath?: string
	allowPrivateNetwork?: boolean
	cwd?: string
	json?: boolean
	io: DevIo
}): Promise<number> {
	let server: PackageAppDevServer
	try {
		const manifest = await loadPackageManifest(input.cwd)
		server = await startPackageAppDev({
			manifest,
			token: input.auth.token,
			apiUrl: input.auth.apiUrl,
			target: input.target,
			port: input.port,
			appBasePath: input.appBasePath,
			...(input.auth.org ? { org: input.auth.org } : {}),
			...(input.auth.depResolve ? { depResolve: input.auth.depResolve } : {}),
			...(input.auth.passthroughHosts?.length
				? { passthroughHosts: input.auth.passthroughHosts }
				: {}),
			allowPrivateNetwork: input.allowPrivateNetwork,
			watch: false,
			onStatus: (message) => input.io.stderr(`${message}\n`),
			onError: (message) => input.io.stderr(`${message}\n`),
			onEvent: (event) => {
				// stdout is reserved for the fetch result; logs and errors go to stderr.
				// Without a watcher a build error rejects startup, and the CLI prints that.
				if (event.type === 'log' || event.type === 'runtime_error') {
					input.io.stderr(`${formatDevEvent(event).text}\n`)
				}
			},
		})
	} catch (error) {
		await input.auth.closeMock?.()
		if (input.json) {
			const message = error instanceof Error ? error.message : String(error)
			input.io.stdout(
				`${JSON.stringify({ type: 'build_error', message, ts: new Date().toISOString() }, null, 2)}\n`,
			)
		}
		throw error
	}
	try {
		const result = await server.fetchPath(input.path, {
			method: input.method,
			body: input.body,
			headers: input.body ? { 'content-type': 'application/json' } : undefined,
		})
		if (input.json) {
			input.io.stdout(`${JSON.stringify(result, null, 2)}\n`)
		} else {
			input.io.stdout(`HTTP ${result.status}\n${result.body}\n`)
		}
		return result.status >= 400 ? 1 : 0
	} finally {
		await server.close()
		await input.auth.closeMock?.()
	}
}

/**
 * On `--target mock`, a running `kody dev` hosts real local Kody. Jobs,
 * webhooks and events then go through the real local capability (scheduler,
 * webhook dispatch, subscription dispatch) instead of a one-off module run.
 * Returns null when no such server is attached.
 */
async function tryAttachedDevCall(input: {
	target: KodyTarget
	cwd?: string
	requireRunningServer?: boolean
	waitForJobCompletion?: boolean
	steps: (
		call: (
			operation: string,
			args: Record<string, unknown>,
		) => Promise<unknown>,
		kind: 'attached' | 'one-shot',
	) => Promise<unknown>
	isFailure?: (result: unknown, kind: 'attached' | 'one-shot') => boolean
	io: DevIo
	/** Closed once the running server handled the call (no fallback needed). */
	closeMock?: () => Promise<void>
}): Promise<number | null> {
	if (input.target !== 'mock') return null
	let manifest: Awaited<ReturnType<typeof loadPackageManifest>>
	try {
		manifest = await loadPackageManifest(input.cwd)
	} catch {
		return null
	}
	const session = await resolveLocalKodySession({
		manifest,
		requireRunningServer: input.requireRunningServer,
		waitForJobCompletion: input.waitForJobCompletion,
		onStatus: (message) => input.io.stderr(`${message}\n`),
	}).catch(async (error: unknown) => {
		await input.closeMock?.()
		throw error
	})
	if (!session) return null
	let first: unknown
	try {
		first = await input.steps(session.call, session.kind)
	} catch (error) {
		await input.closeMock?.()
		throw error
	} finally {
		await session.close()
	}
	if (first === devCallUnavailable) return null
	await input.closeMock?.()
	input.io.stderr(`Ran on local Kody via ${session.ranOn}\n`)
	input.io.stdout(`${JSON.stringify(first, null, 2)}\n`)
	const failed =
		first &&
		typeof first === 'object' &&
		'status' in first &&
		typeof first.status === 'number' &&
		first.status >= 400
	return failed || input.isFailure?.(first, session.kind) ? 1 : 0
}

export async function runDevJob(input: {
	target: KodyTarget
	auth: DevAuth
	jobName: string
	cwd?: string
	json?: boolean
	dryRun?: boolean
	wait?: false
	allowPrivateNetwork?: boolean
	io: DevIo
}): Promise<number> {
	const manifest = await loadPackageManifest(input.cwd)
	const job = manifest.jobs[input.jobName]
	if (!job) {
		throw new StructuredCliError({
			code: 'dev_surface_missing',
			message: `No job named ${JSON.stringify(input.jobName)}.`,
			where: manifest.packageJsonPath,
			fix: `Known jobs: ${Object.keys(manifest.jobs).join(', ') || '(none)'}.`,
			target: input.target,
		})
	}
	const modulePath = resolvePackagePath(manifest, job.entry)
	if (input.dryRun) {
		return printDevDryRun({
			target: input.target,
			surface: `job:${input.jobName}`,
			modulePath,
			params: undefined,
			extra: {
				schedule: job.schedule,
				scheduleRaw: job.scheduleRaw,
				timezone: job.timezone ?? null,
				enabled: job.enabled ?? null,
			},
			json: input.json,
			io: input.io,
			closeMock: input.auth.closeMock,
		})
	}
	const attached = await tryAttachedDevCall({
		target: input.target,
		cwd: input.cwd,
		requireRunningServer: input.wait === false,
		waitForJobCompletion: true,
		io: input.io,
		closeMock: input.auth.closeMock,
		isFailure: (result, kind) => {
			const job = result as { execution?: { ok?: boolean } } | undefined
			return kind === 'one-shot' && job?.execution?.ok === false
		},
		steps: async (call, kind) => {
			const listed = await call('jobList', {})
			if (listed === devCallUnavailable) return listed
			const jobs =
				(listed as { jobs?: Array<{ id: string; name: string }> }).jobs ?? []
			const match = jobs.find((entry) => entry.name === input.jobName)
			if (!match) {
				throw new StructuredCliError({
					code: 'dev_surface_missing',
					message: `Local Kody has no job named ${JSON.stringify(input.jobName)} yet.`,
					fix: 'Wait for the next kody dev rebuild to sync package jobs, then retry.',
					target: input.target,
				})
			}
			const started = await call('jobRunNow', {
				id: match.id,
				wait: input.wait !== false,
			})
			if (
				kind === 'one-shot' &&
				(started as { status?: string } | undefined)?.status === 'in_progress'
			) {
				throw new StructuredCliError({
					code: 'dev_local_call_failed',
					message: 'Local Kody returned before the standalone job finished.',
					target: input.target,
				})
			}
			return started
		},
	})
	if (attached !== null) return attached
	if (input.wait === false) {
		await input.auth.closeMock?.()
		throw new StructuredCliError({
			code: 'dev_local_call_failed',
			message:
				'`--no-wait` requires a running `kody dev` with `--target mock`.',
			target: input.target,
		})
	}
	// Runs without the job's params. Without a running kody dev this runs once.
	return await runPackageModuleOnce({
		manifest,
		modulePath,
		params: undefined,
		target: input.target,
		auth: input.auth,
		json: input.json,
		allowPrivateNetwork: input.allowPrivateNetwork,
		io: input.io,
		surface: `job:${input.jobName}`,
	})
}

export async function runDevWebhook(input: {
	target: KodyTarget
	auth: DevAuth
	webhookName: string
	bodyPath: string
	cwd?: string
	json?: boolean
	dryRun?: boolean
	allowPrivateNetwork?: boolean
	io: DevIo
}): Promise<number> {
	const manifest = await loadPackageManifest(input.cwd)
	const webhook = manifest.webhooks[input.webhookName]
	if (!webhook) {
		throw new StructuredCliError({
			code: 'dev_surface_missing',
			message: `No webhook named ${JSON.stringify(input.webhookName)}.`,
			where: manifest.packageJsonPath,
			fix: `Known webhooks: ${Object.keys(manifest.webhooks).join(', ') || '(none)'}.`,
			target: input.target,
		})
	}
	const rawBody = await readFile(
		resolve(input.cwd ?? process.cwd(), input.bodyPath),
		'utf8',
	)
	let jsonBody: unknown = null
	try {
		jsonBody = JSON.parse(rawBody)
	} catch {
		jsonBody = null
	}
	const params =
		webhook.inputMode === 'params'
			? (jsonBody ?? {})
			: {
					webhook: {
						packageKodyId: manifest.kodyId,
						name: input.webhookName,
						receivedAt: new Date().toISOString(),
					},
					request: {
						method: 'POST',
						contentType: 'application/json',
						headers: { 'content-type': 'application/json' },
						body: rawBody,
						json: jsonBody,
					},
					synthetic: true as const,
				}
	const modulePath = resolveExportModulePath(manifest, webhook.export)
	if (input.dryRun) {
		return printDevDryRun({
			target: input.target,
			surface: `webhook:${input.webhookName}`,
			modulePath,
			params,
			extra: { export: webhook.export, bodyPath: input.bodyPath },
			json: input.json,
			io: input.io,
			closeMock: input.auth.closeMock,
		})
	}
	const attachedWebhook = await tryAttachedDevCall({
		target: input.target,
		cwd: input.cwd,
		io: input.io,
		closeMock: input.auth.closeMock,
		steps: async (call) =>
			await call('webhookSyntheticDispatch', {
				webhookName: input.webhookName,
				...(webhook.inputMode === 'params'
					? { params: (jsonBody ?? {}) as Record<string, unknown> }
					: {
							request: {
								method: 'POST',
								headers: { 'content-type': 'application/json' },
								body: rawBody,
							},
						}),
			}),
	})
	if (attachedWebhook !== null) return attachedWebhook
	return await runPackageModuleOnce({
		manifest,
		modulePath,
		params,
		target: input.target,
		auth: input.auth,
		json: input.json,
		allowPrivateNetwork: input.allowPrivateNetwork,
		io: input.io,
		surface: `webhook:${input.webhookName}`,
	})
}

/**
 * Deliver an event to the local subscription handler in the platform's delivery
 * shape. With a running `kody dev`, the real local subscription dispatch checks
 * the topic against the local catalog before the handler runs.
 */
export async function runDevEmit(input: {
	target: KodyTarget
	auth: DevAuth
	event: string
	bodyPath: string
	cwd?: string
	json?: boolean
	dryRun?: boolean
	allowPrivateNetwork?: boolean
	io: DevIo
}): Promise<number> {
	const manifest = await loadPackageManifest(input.cwd)
	const subscription = manifest.subscriptions[input.event]
	if (!subscription) {
		if (input.target !== 'mock') {
			throw new StructuredCliError({
				code: 'dev_surface_missing',
				message: `No subscription for event ${JSON.stringify(input.event)}.`,
				where: manifest.packageJsonPath,
				fix: `Known subscriptions: ${Object.keys(manifest.subscriptions).join(', ') || '(none)'}. On --target mock you can still declare the handler first.`,
				target: input.target,
			})
		}
		throw new StructuredCliError({
			code: 'dev_surface_missing',
			message: `No subscription for event ${JSON.stringify(input.event)} in package.json#kody.subscriptions.`,
			where: manifest.packageJsonPath,
			fix: `Add a handler under kody.subscriptions[${JSON.stringify(input.event)}], then retry. A running kody dev checks the topic against the local event catalog.`,
			target: input.target,
		})
	}
	const rawBody = await readFile(
		resolve(input.cwd ?? process.cwd(), input.bodyPath),
		'utf8',
	)
	let envelope: Record<string, unknown>
	try {
		const parsed = JSON.parse(rawBody) as unknown
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error('body must be a JSON object')
		}
		envelope = { ...(parsed as Record<string, unknown>) }
	} catch (error) {
		throw new StructuredCliError({
			code: 'package_manifest_invalid',
			message: `Could not parse event body ${input.bodyPath} as a JSON object.`,
			fix: 'Pass --body event.json with the platform delivery envelope fields.',
			details: {
				cause: error instanceof Error ? error.message : String(error),
			},
			target: input.target,
		})
	}
	// Platform delivery shape: caller body is the handler params; mark synthetic.
	if (typeof envelope.event !== 'string') {
		envelope.event = input.event
	}
	envelope.synthetic = true
	if (envelope.idempotency_key === undefined) {
		envelope.idempotency_key = `synthetic:local:${Date.now()}`
	}
	const modulePath = resolvePackagePath(manifest, subscription.handler)
	if (input.dryRun) {
		return printDevDryRun({
			target: input.target,
			surface: `subscription:${input.event}`,
			modulePath,
			params: envelope,
			extra: { handler: subscription.handler, bodyPath: input.bodyPath },
			json: input.json,
			io: input.io,
			closeMock: input.auth.closeMock,
		})
	}
	const attachedEmit = await tryAttachedDevCall({
		target: input.target,
		cwd: input.cwd,
		io: input.io,
		closeMock: input.auth.closeMock,
		steps: async (call) =>
			await call('packageSubscriptionDispatch', {
				topic: input.event,
				params: envelope,
			}),
	})
	if (attachedEmit !== null) return attachedEmit
	return await runPackageModuleOnce({
		manifest,
		modulePath,
		params: envelope,
		target: input.target,
		auth: input.auth,
		json: input.json,
		allowPrivateNetwork: input.allowPrivateNetwork,
		io: input.io,
		surface: `subscription:${input.event}`,
	})
}

export type PackageCheckResult = {
	ok: boolean
	checks: Array<{ kind: string; ok: boolean; message: string }>
	/** Non-failing notices, e.g. the package's unmappable-credential lock. */
	notices?: Array<string>
}

type RunPublishChecksOptions = {
	/** Skip the cloud artifact rebuild when `--build local` already built locally. */
	skipArtifactBuild?: boolean
}

/**
 * Runs the server publish checks (`packageCheck`) on a local package tree.
 * Those are the same checks, with the same options, that publish runs.
 */
export type RunPublishChecks = (
	tree: PackageCheckFiles,
	options?: RunPublishChecksOptions,
) => Promise<PackageCheckResult>

/**
 * Thrown by a {@link RunPublishChecks} runner when it could not get a usable
 * login (no stored session, expired login, no token). Only these failures,
 * and HTTP 401 / insufficient-scope answers, get the `kody login` hint.
 */
export class PublishChecksAuthError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options)
		this.name = 'PublishChecksAuthError'
	}
}

type PublishChecksFailureMeta = {
	status: number | null
	code: string | null
	reason: string | null
	requestId: string | null
}

function readPublishChecksFailureMeta(
	error: unknown,
): PublishChecksFailureMeta {
	const record =
		error && typeof error === 'object' ? (error as Record<string, unknown>) : {}
	const text = (key: string) =>
		typeof record[key] === 'string' ? (record[key] as string) : null
	return {
		status: typeof record.status === 'number' ? record.status : null,
		code: text('code'),
		reason: text('reason'),
		requestId: text('requestId'),
	}
}

/** True when the publish checks could not run because of the login. */
function isPublishChecksAuthFailure(error: unknown): boolean {
	if (error instanceof PublishChecksAuthError) return true
	const meta = readPublishChecksFailureMeta(error)
	return (
		meta.status === 401 ||
		meta.code === 'unauthorized' ||
		meta.code === 'insufficient_scope'
	)
}

/**
 * Detail for a publish-checks run that could not finish. The login hint is
 * only for auth failures; every other failure names the server status, error
 * code and request id so it can be reported.
 */
function formatPublishChecksRunFailure(error: unknown): string {
	const message = (
		error instanceof Error ? error.message : String(error)
	).replace(/\.+$/, '')
	if (isPublishChecksAuthFailure(error)) {
		return `could not run: ${message}. Sign in with \`kody login\` (or pass --token), or pass --offline to run only the local checks.`
	}
	const meta = readPublishChecksFailureMeta(error)
	const facts = [
		...(meta.status !== null ? [`HTTP ${meta.status}`] : []),
		...(meta.code ? [`code ${meta.code}`] : []),
		...(meta.reason ? [`reason ${meta.reason}`] : []),
		...(meta.requestId && !message.includes(meta.requestId)
			? [`request id ${meta.requestId}`]
			: []),
	]
	return `could not run: ${message}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}. Pass --debug for the HTTP details, or --offline to run only the local checks.`
}

const devCheckSnapshotDetail =
	'checked the working tree as a git-push publish snapshot. Git push, remote commit and history checks, and asset uploads only run when pushing or publishing. Rebuilt artifacts are not saved.'

const devCheckLocalBuildSnapshotDetail =
	'checked the working tree as a local-build publish snapshot (cloud artifact rebuild skipped). Git push, remote commit and history checks, build upload verification, and asset uploads only run when pushing or publishing.'

const devCheckOfflineDetail =
	'skipped (--offline). Only local checks ran; publish runs the full publish checks and can still refuse this package.'

/**
 * Attempts the server publish checks get for transient HTTP 502/503/504 or
 * timeout failures. Deterministic isolate resource-limit check failures are
 * not retried: the server already ran the failing phase or target in its own
 * throwaway isolate.
 */
const publishChecksMaxAttempts = 3

const computeLimitCheckPatterns = [
	/ran out of (?:memory or CPU time|memory|CPU time) in the check runner/,
	/exceeded the isolated (?:check |rebuild )?runner's (?:memory or CPU limits|memory limit|CPU time limit)/,
]

function isComputeLimitedCheck(check: PackageCheckResult['checks'][number]) {
	return (
		!check.ok &&
		computeLimitCheckPatterns.some((pattern) => pattern.test(check.message))
	)
}

/** Why an attempt is worth repeating, or null when its answer is final. */
function publishChecksRetryReason(
	attempt:
		| { ok: true; value: PackageCheckResult }
		| { ok: false; error: unknown },
): string | null {
	if (attempt.ok) return null
	const error = attempt.error
	if (error instanceof PublishChecksAuthError) return null
	const meta = readPublishChecksFailureMeta(error)
	if (meta.status === 502 || meta.status === 503 || meta.status === 504) {
		const requestId = meta.requestId?.trim()
		return requestId
			? `failed with HTTP ${meta.status}, request id ${requestId}`
			: `failed with HTTP ${meta.status}`
	}
	const message = error instanceof Error ? error.message : String(error)
	if (/UND_ERR_(HEADERS|BODY)_TIMEOUT/.test(message)) {
		return 'got no answer before the request timed out'
	}
	return null
}

async function runPublishChecksWithRetry(input: {
	run: () => Promise<PackageCheckResult>
	stderr: (text: string) => void
	delayMs?: number
	/** Called when the last attempt still needs advice about offloading the build. */
	onBuildOffloadAdvice?: () => void
}): Promise<PackageCheckResult> {
	for (let attempt = 1; ; attempt += 1) {
		const settled = await input.run().then(
			(value) => ({ ok: true as const, value }),
			(error: unknown) => ({ ok: false as const, error }),
		)
		const reason = publishChecksRetryReason(settled)
		if (reason === null || attempt >= publishChecksMaxAttempts) {
			const hitComputeLimitCheck =
				settled.ok &&
				settled.value.checks.some(
					(check) =>
						check.kind !== 'credentials' && isComputeLimitedCheck(check),
				)
			if (hitComputeLimitCheck || (reason !== null && !settled.ok)) {
				input.onBuildOffloadAdvice?.()
			}
			if (settled.ok) return settled.value
			throw settled.error
		}
		input.stderr(
			`kody dev check: the server publish checks ${reason} (attempt ${attempt} of ${publishChecksMaxAttempts}). CPU and memory use vary between runs, so a retry can pass; retrying, as publish does.\n`,
		)
		await new Promise((resolve) =>
			setTimeout(resolve, input.delayMs ?? 2_000 * attempt),
		)
	}
}

/** Parse a `packageCheck` response body (Open API structured result). */
export function parsePackageCheckResult(value: unknown): PackageCheckResult {
	const body =
		value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null
	const checks = Array.isArray(body?.checks) ? body.checks : null
	if (!body || typeof body.ok !== 'boolean' || !checks) {
		throw new Error('packageCheck returned an unexpected response.')
	}
	return {
		ok: body.ok,
		...(Array.isArray(body.notices)
			? {
					notices: body.notices.filter(
						(notice): notice is string => typeof notice === 'string',
					),
				}
			: {}),
		checks: checks.map((entry) => {
			const check = (entry ?? {}) as Record<string, unknown>
			return {
				kind: typeof check.kind === 'string' ? check.kind : 'unknown',
				ok: check.ok === true,
				message: typeof check.message === 'string' ? check.message : '',
			}
		}),
	}
}

/**
 * Local bundles + light validations, then the server publish checks on the
 * same tree (`packageCheck`, the exact `runRepoChecks` call publish makes).
 * Local bundles also fail when an input is not in the publish snapshot file
 * set (gitignored / untracked-ignored), so `--offline` cannot green-pass a
 * tree publish will not have. Soft-suggests `.kody/mocks.ts` when credentialed
 * fetch is detected. `offline` skips the server checks and says so.
 */
const devCheckAppCheckHint =
	"Run `kody app check` while you develop to see your app on desktop and mobile, in light and dark. See guide:agent_wiki_building_apps. Resolve report failures, investigate checks that couldn't run, and use judgment on advisory suggestions."

export async function runDevCheck(input: {
	target: KodyTarget
	cwd?: string
	json?: boolean
	io: DevIo
	/** Skip the server publish checks (no network). Reported as a warning. */
	offline?: boolean
	/** Required unless `offline`; a missing runner fails the check. */
	runPublishChecks?: RunPublishChecks
	/** `--build local`: also run the publish-offload builder on the tree. */
	localBuild?: { apiUrl: string }
	/** Test seam: wait between publish-check attempts. */
	publishChecksRetryDelayMs?: number
}): Promise<number> {
	const manifest = await loadPackageManifest(input.cwd)
	const checks: Array<{
		name: string
		ok: boolean
		detail?: string
		level?: 'warning'
	}> = []
	const credentialSignals: Array<CredentialedFetchSignal> = []
	const fetchBodyHits: Array<{ path: string; line: number }> = []
	const snapshotPaths = new Set(await listPackageCheckPaths(manifest.root))
	const hasPrebuild = Boolean(manifest.dev?.prebuild)

	const push = (
		name: string,
		ok: boolean,
		detail?: string,
		level?: 'warning',
	) => {
		checks.push({
			name,
			ok,
			...(detail !== undefined ? { detail } : {}),
			...(level !== undefined ? { level } : {}),
		})
	}

	const bundleAndScan = async (
		label: string,
		modulePath: string,
	): Promise<void> => {
		try {
			// Publish resolves a tracked file link into the snapshot at the
			// link's own path, even if its target is excluded by .kodyignore.
			const bundled = await bundleLocalUserModuleWithInputs(modulePath, {
				preserveSymlinks: true,
			})
			const unpublished = unpublishedBundleInputPaths({
				absoluteInputs: bundled.inputs,
				packageRoot: manifest.root,
				snapshotPaths,
			})
			if (unpublished.length > 0) {
				push(
					label,
					false,
					unpublished
						.map((path) =>
							formatUnpublishedBundleInputMessage(path, { hasPrebuild }),
						)
						.join('\n'),
				)
				return
			}
			push(label, true, label.startsWith('app.entry') ? modulePath : undefined)
			credentialSignals.push(
				...(await detectCredentialedFetchInSource(bundled.code, label)),
			)
			fetchBodyHits.push(
				...(await findPackageFetchBodyWarnings({
					entryPath: modulePath,
					packageRoot: manifest.root,
				})),
			)
		} catch (error) {
			push(label, false, error instanceof Error ? error.message : String(error))
		}
	}

	push('package.json', true, manifest.name)
	push('kody.id', Boolean(manifest.kodyId), manifest.kodyId)

	if (input.localBuild) {
		try {
			const { buildWorkingTreeLocally } =
				await import('./local-publish-build.js')
			const built = await buildWorkingTreeLocally({
				dir: manifest.root,
				packageId: manifest.kodyId ?? '',
				apiUrl: input.localBuild.apiUrl,
				offline: input.offline === true,
			})
			push(
				'local publish build',
				true,
				`${built.targets} targets in ${built.buildMs} ms`,
			)
		} catch (error) {
			push(
				'local publish build',
				false,
				error instanceof Error ? error.message : String(error),
			)
		}
	}

	try {
		await readFile(resolve(manifest.root, 'README.md'))
		push('README.md', true)
	} catch {
		push('README.md', false, 'Publish requires README.md')
	}
	try {
		await readFile(resolve(manifest.root, 'AGENTS.md'))
		push('AGENTS.md', true)
	} catch {
		push('AGENTS.md', false, 'Publish requires AGENTS.md')
	}

	if (manifest.app?.entry) {
		await bundleAndScan(
			'app.entry bundle',
			resolvePackagePath(manifest, manifest.app.entry),
		)
	} else {
		push('app.entry', true, 'none (ok)')
	}

	for (const [name, job] of Object.entries(manifest.jobs)) {
		await bundleAndScan(`job:${name}`, resolvePackagePath(manifest, job.entry))
	}
	for (const [name, webhook] of Object.entries(manifest.webhooks)) {
		await bundleAndScan(
			`webhook:${name}`,
			resolveExportModulePath(manifest, webhook.export),
		)
	}
	for (const [topic, sub] of Object.entries(manifest.subscriptions)) {
		await bundleAndScan(
			`subscription:${topic}`,
			resolvePackagePath(manifest, sub.handler),
		)
	}
	for (const [key, rel] of Object.entries(manifest.exports)) {
		await bundleAndScan(`export:${key}`, resolvePackagePath(manifest, rel))
	}

	let hasMocksFile = false
	try {
		await access(join(manifest.root, packageMocksRelativePath))
		hasMocksFile = true
	} catch {
		hasMocksFile = false
	}
	const mocksDetail = mocksSuggestionDetail({
		signals: credentialSignals,
		hasMocksFile,
	})
	if (mocksDetail) {
		// Soft tip — never fails the check; agents learn before unmocked_request.
		push(packageMocksRelativePath, true, mocksDetail)
	}
	const fetchBodyWarning = formatFetchBodySecretResolutionWarning(
		dedupeFetchBodyHits(fetchBodyHits),
	)
	if (fetchBodyWarning) {
		// Advisory — a forwarded body can quote {{secret:name}}. Never fails.
		push('secret-resolution', true, fetchBodyWarning, 'warning')
	}

	let publishChecksOk: boolean | null = null
	let hitComputeLimit = false
	let publishChecksError:
		| ({ message: string } & PublishChecksFailureMeta)
		| null = null
	let externalAssets: PackageCheckFiles['externalAssets']
	if (manifest.app?.assets) {
		try {
			const { discoverCheckAssets } = await import('./publish-assets.js')
			externalAssets = await discoverCheckAssets(manifest.root, snapshotPaths)
			if (externalAssets)
				push(
					'app.assets',
					true,
					`${externalAssets.files.length} generated ${externalAssets.files.length === 1 ? 'file' : 'files'} in ${externalAssets.directory}`,
				)
		} catch (error) {
			push(
				'app.assets',
				false,
				error instanceof Error ? error.message : String(error),
			)
		}
	}
	if (input.offline) {
		push('publish checks', true, devCheckOfflineDetail, 'warning')
	} else if (checks.some((check) => check.name === 'app.assets' && !check.ok)) {
		push('publish checks', false, 'skipped until the app assets are ready.')
	} else if (!input.runPublishChecks) {
		push(
			'publish checks',
			false,
			'not run. Sign in with `kody login` (or pass --token), or pass --offline to run only the local checks.',
		)
	} else {
		try {
			const tree = await collectPackageCheckFiles(manifest.root)
			if (externalAssets) tree.externalAssets = externalAssets
			const outcome = await runPublishChecksWithRetry({
				run: () =>
					input.runPublishChecks!(
						tree,
						input.localBuild ? { skipArtifactBuild: true } : undefined,
					),
				stderr: input.io.stderr,
				onBuildOffloadAdvice: () => {
					if (!input.localBuild) hitComputeLimit = true
				},
				...(input.publishChecksRetryDelayMs !== undefined
					? { delayMs: input.publishChecksRetryDelayMs }
					: {}),
			})
			publishChecksOk = outcome.ok
			for (const check of outcome.checks) {
				push(`publish:${check.kind}`, check.ok, check.message || undefined)
			}
			if (!outcome.ok && !outcome.checks.some((check) => !check.ok)) {
				push('publish checks', false, 'publish checks failed')
			}
			for (const notice of outcome.notices ?? []) {
				push('unmappable credentials', true, notice, 'warning')
			}
			push(
				'publish checks',
				true,
				input.localBuild
					? devCheckLocalBuildSnapshotDetail
					: devCheckSnapshotDetail,
			)
		} catch (error) {
			publishChecksError = {
				message: error instanceof Error ? error.message : String(error),
				...readPublishChecksFailureMeta(error),
			}
			push('publish checks', false, formatPublishChecksRunFailure(error))
		}
		if (hitComputeLimit) {
			push('build outside Kody cloud', false, publishOutsideCloudAdvice)
		}
	}

	const failed = checks.filter((check) => !check.ok)
	// Optional and never counted as a check: it only recommends the browser check.
	const appCheckHint = manifest.app?.entry ? devCheckAppCheckHint : null
	if (input.json) {
		input.io.stdout(
			`${JSON.stringify(
				{
					target: input.target,
					checks,
					ok: failed.length === 0,
					publishChecks: input.offline
						? { ran: false, skipped: 'offline' }
						: {
								ran: publishChecksOk !== null,
								ok: publishChecksOk,
								...(publishChecksError ? { error: publishChecksError } : {}),
							},
					...(appCheckHint ? { hints: [appCheckHint] } : {}),
					...(credentialSignals.length > 0
						? {
								credentialedFetch: {
									detected: true,
									hasMocksFile,
									signals: credentialSignals,
								},
							}
						: {}),
				},
				null,
				2,
			)}\n`,
		)
	} else {
		for (const check of checks) {
			const mark = !check.ok
				? 'FAIL'
				: check.level === 'warning'
					? 'WARN'
					: 'ok'
			input.io.stdout(
				`${mark.padEnd(4)} ${check.name}${check.detail ? ` — ${check.detail}` : ''}\n`,
			)
		}
		input.io.stdout(
			failed.length === 0
				? `kody dev check passed (${checks.length} checks, target ${input.target})\n`
				: `kody dev check failed: ${failed.length}/${checks.length}\n`,
		)
		if (appCheckHint) input.io.stdout(`Tip: ${appCheckHint}\n`)
	}
	return failed.length === 0 ? 0 : 1
}

function dedupeFetchBodyHits(
	hits: ReadonlyArray<{ path: string; line: number }>,
): Array<{ path: string; line: number }> {
	const seen = new Set<string>()
	const unique: Array<{ path: string; line: number }> = []
	for (const hit of hits) {
		const key = `${hit.path}:${hit.line}`
		if (seen.has(key)) continue
		seen.add(key)
		unique.push(hit)
	}
	return unique
}

async function runPackageModuleOnce(input: {
	manifest: KodyPackageManifest
	modulePath: string
	params: unknown
	target: KodyTarget
	auth: DevAuth
	json?: boolean
	allowPrivateNetwork?: boolean
	io: DevIo
	surface: string
}): Promise<number> {
	const packageContext = buildLocalPackageContext({
		kodyId: input.manifest.kodyId,
		hostedUrl: 'http://127.0.0.1:0',
		appBasePath: '',
	})
	try {
		const result = await runLocalPackageModule({
			modulePath: input.modulePath,
			params: input.params,
			token: input.auth.token,
			apiUrl: input.auth.apiUrl,
			target: input.target,
			packageContext,
			packageRoot: input.manifest.root,
			...(input.auth.org ? { org: input.auth.org } : {}),
			...(input.auth.depResolve ? { depResolve: input.auth.depResolve } : {}),
			...(input.auth.passthroughHosts?.length
				? { passthroughHosts: input.auth.passthroughHosts }
				: {}),
			allowPrivateNetwork: input.allowPrivateNetwork,
			onStatus: (message) => input.io.stderr(`${message}\n`),
		})
		input.io.stdout(formatToolResult(result, input.json === true))
		return result.isError ? 1 : 0
	} finally {
		await input.auth.closeMock?.()
	}
}

/**
 * Show what `kody dev job|webhook|emit` would run without invoking the module
 * (safe against prod side effects).
 */
async function printDevDryRun(input: {
	target: KodyTarget
	surface: string
	modulePath: string
	params: unknown
	extra?: Record<string, unknown>
	json?: boolean
	io: DevIo
	closeMock?: () => Promise<void>
}): Promise<number> {
	try {
		const plan = {
			dryRun: true,
			wouldInvoke: true,
			target: input.target,
			surface: input.surface,
			modulePath: input.modulePath,
			params: input.params ?? null,
			...input.extra,
			note:
				input.target === 'prod'
					? 'No module run and no prod side effects. Drop --dry-run to invoke once against prod CapabilityProxy.'
					: 'No module run. Drop --dry-run to invoke against the selected target.',
		}
		if (input.json) {
			input.io.stdout(`${JSON.stringify(plan, null, 2)}\n`)
		} else {
			input.io.stdout(
				`dry-run: would invoke ${input.surface} on --target ${input.target}\n` +
					`module: ${input.modulePath}\n` +
					`params: ${JSON.stringify(input.params ?? null, null, 2)}\n` +
					(input.extra
						? `detail: ${JSON.stringify(input.extra, null, 2)}\n`
						: '') +
					`${plan.note}\n`,
			)
		}
		return 0
	} finally {
		await input.closeMock?.()
	}
}

function writeJsonEvent(io: DevIo, event: DevEvent): void {
	io.stdout(`${JSON.stringify({ ...event, ts: new Date().toISOString() })}\n`)
}

function writeDevEvent(io: DevIo, event: DevEvent): void {
	const { stream, text } = formatDevEvent(event)
	io[stream](`${text}\n`)
}

/** Parse `kody dev` argv after the `dev` token. */
export function parseDevSubcommand(positionals: Array<string>): {
	subcommand: 'serve' | 'fetch' | 'job' | 'webhook' | 'emit' | 'check'
	rest: Array<string>
} {
	const raw = positionals[0]
	if (!raw || raw.startsWith('-')) {
		return { subcommand: 'serve', rest: positionals }
	}
	switch (raw) {
		case 'serve':
		case 'fetch':
		case 'job':
		case 'webhook':
		case 'emit':
		case 'check':
			return { subcommand: raw, rest: positionals.slice(1) }
		default:
			throw new Error(
				`Unknown kody dev subcommand ${JSON.stringify(raw)}. Use serve | fetch | job | webhook | emit | check.`,
			)
	}
}

/**
 * Remove `--ready-file` only when it still names this process. A successor
 * `kody dev` may have rewritten the same path before our shutdown finishes.
 */
export async function removeOwnedReadyFile(
	path: string,
	ownerPid: number,
): Promise<void> {
	try {
		const parsed = JSON.parse(await readFile(path, 'utf8')) as {
			pid?: unknown
		}
		if (parsed.pid !== ownerPid) return
		await rm(path, { force: true })
	} catch {
		// Missing or unreadable — nothing to clean up.
	}
}

void (null as unknown as PackageAppDevServer)
