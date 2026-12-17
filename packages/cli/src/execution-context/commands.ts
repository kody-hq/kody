import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import {
	appendFileSync,
	existsSync,
	readFileSync,
	rmSync,
	unwatchFile,
	watchFile,
} from 'node:fs'
import { cpus, platform, totalmem } from 'node:os'
import {
	ed25519JwkThumbprint,
	ecpPublishBuildFeature,
	ecpAssetBuildFeature,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	apiJson,
	listAllExecutionContexts,
	fetchServerKeys,
	generateContextKey,
	importContextKey,
	registerContext,
	checkContextLogin,
	readContextOperator,
	setContextCommands,
	syncContextCapabilities,
	experimentOffError,
	isExperimentOffError,
	isPermanentContextRefusal,
} from './client.js'
import {
	type CurrentVersion,
	autoUpdateProblem,
	autoUpdateSetting,
	autoUpdateSnapshot,
	isSourceBuild,
	readUpdateState,
	checkForUpdate,
	newerInstalledVersion,
	relaunchExitCode,
	startupRefusedExitCode,
	startDaemonUpdater,
	sourceBuildLine,
	superviseNewerVersion,
	supervisedEnvVar,
} from './auto-update.js'
import {
	formatHopRecording,
	isRemoteDaemonCommand,
	runRemoteDaemonCommand,
	type HopRecordingState,
} from './daemon-remote.js'
import {
	DaemonControlError,
	type DaemonPause,
	daemonConnection,
	restartWhenOfflineMs,
	runDaemon,
} from './daemon.js'
import { connectionState, healthWriteMs, startLoopWatchdog } from './health.js'
import {
	type RunnerLauncher,
	acquireRunnerLock,
	describeHolder,
	launcherEnvVar,
	lockPathFor,
	otherLocalDaemons,
} from './runner-lock.js'
import { HostCommands } from './host-commands.js'
import { createPackageGraphCache } from './package-graph-cache.js'
import {
	type HostAccessContext,
	describeMachineGrantNotes,
	hostAccessNotes,
	lanState,
	machineGrantNotes,
	runGrantCommand,
} from './host-access.js'
import {
	type FsMode,
	type LocalFsPolicy,
	allowLocalPath,
	effectiveFs,
	folderCapabilityNames,
	localPolicyPath,
	readLocalCommandsEnabled,
	readLocalPolicy,
	removeLocalCapability,
	removeLocalPath,
	setLocalAutoUpdateEnabled,
	setLocalCapability,
	setLocalCommandsEnabled,
} from './fs-access.js'
import {
	describeMachineCommandArgs,
	parseMachineCommandDefinition,
	type MachineCommandDefinition,
	parseMachineLanDefinition,
	advertisedMachineCapabilities,
	machineLanCovers,
} from './machine-capabilities.js'
import {
	contextWorkersDir,
	loadContext,
	fileWrappingKey,
	readStoredContext,
	type StoredContext,
	resolveWrappingKey,
	saveContext,
	wrappingKeyForStoredContext,
} from './keystore.js'
import {
	type ServiceCommandEnv,
	forgetGoneContextsNamed,
	liveStoredContextIds,
	localContextId,
	offerInstall,
	offerUninstallAfterRevoke,
	repairServiceProgram,
	runAutoUpdateCommand,
	runDaemonEnvCommand,
	runDaemonServiceCommand,
	runUpdate,
	storedContextIds,
	terminalConfirm,
} from './service-commands.js'
import {
	disableOwnService,
	isServiceManager,
	rotateLog,
	serviceEnvVar,
	serviceManagerFor,
	isContextGoneForGood,
	markContextGoneForGood,
	missingProgram,
	servicePaths,
	stayStoppedExitCode,
	writeJson,
	type ServiceProblem,
} from './service.js'
import { unsupportedNodeMessage } from '../node-engine.js'
import {
	createLocalWorkerTracker,
	reapLeftoverWorkers,
} from './worker-tracker.js'
import { saveServiceEnvAssignments } from './service-env.js'

export type ExecutionContextCommandInput = {
	command: 'context' | 'chain' | 'daemon' | 'connect' | 'update'
	positionals: Array<string>
	values: {
		name?: string
		context?: string
		mode?: string
		json?: boolean
		maxConcurrent?: string
		/** `kody daemon install --env KEY=VALUE` (repeatable). */
		env?: Array<string>
		yes?: boolean
		/** true: --install, false: --no-install, undefined: ask. */
		install?: boolean
		keyStorage?: string
		lines?: string
		maxAge?: string
		follow?: boolean
		unregister?: boolean
		reason?: string
		cancelRuns?: boolean
		remote?: boolean
		/** `kody context sandbox exec --file <sandbox.json>`. */
		file?: string
	}
	apiUrl: string
	org?: string
	token: () => Promise<string>
	registrationToken?: () => Promise<{
		token: string
		credentialAccount?: string
	}>
	runnerLoginToken?: (
		context: StoredContext,
		readOperator: () => Promise<string | null>,
	) => Promise<string | undefined>
	clientVersion: string
	write: (text: string) => void
	fetchFn?: typeof fetch
	/** Overrides for tests: prompts, service manager commands, platform. */
	service?: Partial<ServiceCommandEnv>
}

const loginCheckIntervalMs = 6 * 60 * 60_000

/** Publish builds clone with `git`, so only a machine that has it takes them. */
async function hasGit() {
	try {
		await promisify(execFile)('git', ['--version'], { timeout: 10_000 })
		return true
	} catch {
		return false
	}
}

async function localCapabilities() {
	const features: Array<string> = []
	if (await hasGit()) {
		features.push(ecpPublishBuildFeature)
		if (
			platform() === 'darwin' &&
			process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID &&
			(await import('./command-sandbox.js')).availableSandbox()?.kind ===
				'seatbelt'
		)
			features.push(ecpAssetBuildFeature)
	}
	return {
		runtime: 'workerd',
		...(features.includes(ecpAssetBuildFeature)
			? {
					assetBuildPackageId: process.env.KODY_CONTEXT_ASSET_BUILD_PACKAGE_ID!,
				}
			: {}),
		node: process.versions.node,
		os: platform(),
		cpuCount: cpus().length,
		memoryMb: Math.round(totalmem() / (1024 * 1024)),
		features,
	}
}

function out(
	input: ExecutionContextCommandInput,
	value: unknown,
	text: string,
) {
	input.write(
		input.values.json ? `${JSON.stringify(value, null, 2)}\n` : `${text}\n`,
	)
}

export async function runExecutionContextCommand(
	input: ExecutionContextCommandInput,
): Promise<number> {
	try {
		return await runCommand(input)
	} catch (error) {
		if (isExperimentOffError(error)) throw experimentOffError(input.apiUrl)
		throw error
	}
}

async function runCommand(
	input: ExecutionContextCommandInput,
): Promise<number> {
	const [sub, ...rest] = input.positionals
	const base = {
		apiUrl: input.apiUrl,
		...(input.org ? { org: input.org } : {}),
		...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
	}
	if (input.command === 'context' && sub === 'commands') {
		return await runCommandsOptInCommand(input, rest)
	}
	if (input.command === 'context' && sub === 'capability') {
		return await runCapabilityCommand(input, rest)
	}
	if (input.command === 'context' && sub === 'sandbox') {
		const { runSandboxCommand } = await import('./sandbox-command.js')
		return await runSandboxCommand(
			{
				values: {
					...(input.values.name ? { name: input.values.name } : {}),
					...(input.values.file ? { file: input.values.file } : {}),
				},
			},
			rest,
		)
	}
	if (input.command === 'context' && sub === 'policy') {
		return await runPolicyCommand(input, rest)
	}
	if (input.command === 'context' && sub === 'grant') {
		return await runGrantCommand({ ...input, ...base, positionals: rest })
	}
	const serviceEnv: ServiceCommandEnv = {
		apiUrl: input.apiUrl,
		clientVersion: input.clientVersion,
		write: input.write,
		...(input.values.json ? { json: true } : {}),
		...(input.values.yes ? { yes: true } : {}),
		confirm: input.values.json ? null : terminalConfirm(),
		...input.service,
	}
	// Remove when: nothing still passes --max-concurrent to `kody daemon`:
	// service units from CLI 3.57.0 and older (`kody daemon install` rewrites
	// them) and 3.57.0-or-older supervisors relaunching an updated CLI.
	const ignoredMaxConcurrent = input.values.maxConcurrent !== undefined
	if (ignoredMaxConcurrent && !(input.command === 'daemon' && !sub)) {
		throw new Error(
			'--max-concurrent was removed. Kody sets how many runs a daemon takes at once: kody daemon config set max-concurrent <n> [--context <name>]',
		)
	}
	if (input.command === 'update') return await runUpdate(serviceEnv)
	if (input.command === 'daemon' && sub === 'env') {
		return await runDaemonEnvCommand(serviceEnv, {
			action: rest[0],
			args: rest.slice(1),
			...(input.values.context ? { context: input.values.context } : {}),
		})
	}
	if (
		input.command === 'daemon' &&
		sub === 'install' &&
		input.values.env?.length
	) {
		await saveServiceEnvAssignments(input.values.env)
	}
	if (input.command === 'daemon' && sub === 'auto-update') {
		return await runAutoUpdateCommand(serviceEnv, rest[0])
	}
	if (
		input.command === 'daemon' &&
		isRemoteDaemonCommand({
			sub,
			apiUrl: input.apiUrl,
			...(input.values.context ? { context: input.values.context } : {}),
			...(input.values.remote ? { remote: true } : {}),
		})
	) {
		return await runRemoteDaemonCommand({
			...base,
			sub: sub!,
			args: rest,
			token: input.token,
			write: input.write,
			...(input.values.context ? { context: input.values.context } : {}),
			...(input.values.reason ? { reason: input.values.reason } : {}),
			...(input.values.cancelRuns ? { cancelRuns: true } : {}),
			...(input.values.lines ? { lines: input.values.lines } : {}),
			...(input.values.json ? { json: true } : {}),
		})
	}
	if (input.command === 'daemon' && sub === 'update') {
		return await runUpdate(serviceEnv)
	}
	if (input.command === 'daemon' && sub !== undefined) {
		return await runDaemonServiceCommand(serviceEnv, {
			sub,
			...(input.values.context ? { context: input.values.context } : {}),
			...(input.values.keyStorage
				? { keyStorage: input.values.keyStorage }
				: {}),
			...(input.values.lines ? { lines: input.values.lines } : {}),
			...(input.values.maxAge ? { maxAge: input.values.maxAge } : {}),
			...(input.values.follow ? { follow: true } : {}),
			...(input.values.unregister === undefined
				? {}
				: { unregister: input.values.unregister }),
			revoke: async (ecid) => {
				await apiJson({
					...base,
					token: await input.token(),
					method: 'DELETE',
					path: `/v1/execution-contexts/${encodeURIComponent(ecid)}`,
				})
			},
		})
	}
	if (
		input.command === 'connect' &&
		!input.values.name &&
		!sub &&
		localContextId(input.apiUrl, input.values.context)
	) {
		const ecid = localContextId(input.apiUrl, input.values.context)!
		input.write(`This machine is already registered as ${ecid}.\n`)
		await offerInstall(serviceEnv, {
			ecid,
			install: input.values.install ?? true,
			...(input.values.keyStorage
				? { keyStorage: input.values.keyStorage }
				: {}),
		})
		return 0
	}
	if (
		(input.command === 'context' && sub === 'register') ||
		input.command === 'connect'
	) {
		const connect = input.command === 'connect'
		const name = input.values.name ?? (connect ? sub : rest[0])
		if (!name) throw new Error('Pass --name <name> for this machine.')
		if (
			input.values.keyStorage !== undefined &&
			input.values.keyStorage !== 'file' &&
			input.values.keyStorage !== 'keyring'
		) {
			throw new Error('--key-storage must be keyring or file.')
		}
		const wrappingFor = async (ecid: string) => {
			if (input.values.keyStorage === 'file') {
				return fileWrappingKey({ apiUrl: input.apiUrl, ecid, create: true })
			}
			try {
				const source = resolveWrappingKey({ ecid, create: true })
				if (source.kind === 'keyring') await source.key(Buffer.alloc(16))
				return source
			} catch (error) {
				if (input.values.keyStorage === 'keyring') throw error
				const question = `No unlocked OS keyring is available (${error instanceof Error ? error.message : String(error)}).\nStore the machine key wrapping key in a file instead (only readable by your user, 600 permissions, in the kody state directory)?`
				const useFile = serviceEnv.yes
					? true
					: serviceEnv.confirm
						? await serviceEnv.confirm(question, true)
						: false
				if (!useFile) {
					throw new Error(
						`${error instanceof Error ? error.message : String(error)} Or re-run with --key-storage file.`,
					)
				}
				return fileWrappingKey({ apiUrl: input.apiUrl, ecid, create: true })
			}
		}
		const { publicKeyJwk, privateKeyJwk } = await generateContextKey()
		const privateKey = await importContextKey(privateKeyJwk)
		const thumbprint = await ed25519JwkThumbprint(publicKeyJwk)
		const { token, credentialAccount } = input.registrationToken
			? await input.registrationToken()
			: { token: await input.token() }
		const registered = await registerContext({
			...base,
			token,
			name,
			publicKeyJwk,
			privateKey,
			thumbprint,
			capabilities: await localCapabilities(),
			client: { name: 'kody-cli', version: input.clientVersion },
		})
		try {
			await saveContext({
				context: {
					version: 1,
					ecid: registered.ecid,
					name: registered.name,
					apiUrl: input.apiUrl,
					orgSlug: registered.owner.orgSlug,
					registeredAt: Date.now(),
					...(credentialAccount ? { credentialAccount } : {}),
					publicKeyJwk,
				},
				privateJwk: privateKeyJwk,
				wrapping: await wrappingFor(registered.ecid),
			})
		} catch (error) {
			// Best effort: never leave a server-side context with no local key.
			const path = `/v1/execution-contexts/${encodeURIComponent(registered.ecid)}`
			await apiJson({ ...base, token, method: 'DELETE', path })
				.then(() =>
					apiJson({ ...base, token, method: 'POST', path: `${path}/delete` }),
				)
				.catch(() => {})
			throw error
		}
		const live = await listAllExecutionContexts({
			...base,
			token,
		})
			.then(
				(body) =>
					new Map(
						(
							(body.contexts ?? []) as Array<{
								id?: unknown
								name?: unknown
								status?: unknown
							}>
						)
							.filter((c) => c.status !== 'revoked')
							.map((c) => [String(c.id), String(c.name)] as const),
					),
			)
			.catch(() => null)
		for (const gone of forgetGoneContextsNamed(serviceEnv, {
			name: registered.name,
			orgSlug: registered.owner.orgSlug,
			credentialAccount,
			keep: registered.ecid,
			live,
		})) {
			if (!input.values.json) {
				input.write(
					`Removed the local files of ${gone}, the revoked context this machine had under the name ${registered.name}.\n`,
				)
			}
		}
		const steps = (registered.nextSteps ?? [])
			.map(
				(step) => `  ${step.text ?? ''}${step.cli ? `\n    ${step.cli}` : ''}`,
			)
			.join('\n')
		out(
			input,
			registered,
			[
				registered.notice ??
					`Registered ${registered.name} (${registered.ecid}).`,
				steps ? `Next steps:\n${steps}` : '',
			]
				.filter(Boolean)
				.join('\n'),
		)
		if (input.values.json && input.values.install === undefined) return 0
		const install = {
			ecid: registered.ecid,
			...(input.values.install !== undefined
				? { install: input.values.install }
				: connect && !serviceEnv.confirm
					? { install: true }
					: {}),
		}
		if (input.values.install === true) {
			// --json keeps stdout a single JSON document; install progress goes to stderr.
			const installEnv = input.values.json
				? {
						...serviceEnv,
						write: (text: string) => {
							process.stderr.write(text)
						},
					}
				: serviceEnv
			return (await offerInstall(installEnv, install)) ? 0 : 1
		}
		// Registration already succeeded: a default install that cannot run
		// (npx, root, no systemd) is a hint, not a failure to retry.
		try {
			await offerInstall(serviceEnv, install)
		} catch (error) {
			input.write(
				`Registered, but the background service was not installed: ${error instanceof Error ? error.message : String(error)}
Run \`kody daemon\` in a terminal, or fix that and run: kody daemon install --context ${registered.ecid}
`,
			)
		}
		return 0
	}
	if (input.command === 'context' && (sub === 'list' || sub === undefined)) {
		const body = await listAllExecutionContexts({
			...base,
			token: await input.token(),
		})
		const contexts = (body.contexts ?? []) as Array<
			HostAccessContext & {
				status: string
				usable: boolean
				unusableReason?: string
				hopRecording?: HopRecordingState
			}
		>
		const local = new Set(storedContextIds(input.apiUrl))
		const policyFs = contexts.some((c) => local.has(c.id))
			? (await readLocalPolicy()).fs
			: []
		const notesFor = (c: HostAccessContext) =>
			local.has(c.id) ? hostAccessNotes(c, policyFs) : []
		out(
			input,
			{
				...body,
				...(local.size > 0
					? {
							thisMachine: {
								localPolicy: policyFs,
								notes: Object.fromEntries(
									contexts
										.filter((c) => local.has(c.id))
										.map((c) => [c.name, notesFor(c)]),
								),
							},
						}
					: {}),
			},
			contexts.length === 0
				? 'No execution contexts yet. Register this machine with `kody context register --name <name>`.'
				: contexts
						.map((c) =>
							[
								`${c.name} (${c.id}) ${c.status}${c.usable ? '' : `, not usable: ${c.unusableReason}`}${c.grantSummary ? `; server grant: ${c.grantSummary.fs} host folder${c.grantSummary.fs === 1 ? '' : 's'}, LAN ${lanState(c.grantSummary.egress.mode)}` : ''}${local.has(c.id) ? ' (this machine)' : ''}`,
								`  ${formatHopRecording(c.hopRecording)}`,
								...notesFor(c).map((note) => `  ${note}`),
							].join('\n'),
						)
						.join('\n'),
		)
		return 0
	}
	if (input.command === 'context' && (sub === 'revoke' || sub === 'delete')) {
		const ref = rest[0]
		if (!ref) throw new Error(`Usage: kody context ${sub} <name|ec id>`)
		const id = encodeURIComponent(ref)
		const body = await apiJson({
			...base,
			token: await input.token(),
			...(sub === 'revoke'
				? { method: 'DELETE', path: `/v1/execution-contexts/${id}` }
				: { method: 'POST', path: `/v1/execution-contexts/${id}/delete` }),
		})
		out(
			input,
			body,
			sub === 'revoke'
				? `Revoked ${ref}. Delete it for good with: kody context delete ${ref}`
				: `Deleted ${ref}.`,
		)
		const revokedId =
			typeof body.id === 'string'
				? body.id
				: typeof (body.context as { id?: unknown } | undefined)?.id === 'string'
					? (body.context as { id: string }).id
					: null
		await offerUninstallAfterRevoke(
			input.values.json ? { ...serviceEnv, write: () => {} } : serviceEnv,
			{
				ref,
				ecid:
					revokedId && localContextId(input.apiUrl, revokedId)
						? revokedId
						: null,
				reason: sub === 'revoke' ? 'revoked' : 'deleted',
			},
		)
		return 0
	}
	if (input.command === 'context' && sub === 'cancel-run') {
		const [ref, runId] = rest
		if (!ref || !runId) {
			throw new Error('Usage: kody context cancel-run <name|ec id> <run id>')
		}
		const body = await apiJson({
			...base,
			token: await input.token(),
			method: 'POST',
			path: `/v1/execution-contexts/${encodeURIComponent(ref)}/runs/${encodeURIComponent(runId)}/cancel`,
		})
		out(
			input,
			body,
			body.cancelled === true
				? `Cancelled run ${runId} on ${ref}.`
				: `Run ${runId} already ended (${typeof body.state === 'string' ? body.state : 'finished'}).`,
		)
		return 0
	}
	if (input.command === 'chain') {
		const token = await input.token()
		const read = await apiJson({
			...base,
			token,
			method: 'GET',
			path: '/v1/execution-chain',
		})
		const current = chainOf(read)
		const contexts = async () =>
			contextsById(await listAllExecutionContexts({ ...base, token }))
		// Names and status are display-only; never fail the chain command on them.
		const contextMetadata = async () => {
			if (input.values.json) return new Map<string, ContextSummary>()
			try {
				return await contexts()
			} catch {
				return new Map<string, ContextSummary>()
			}
		}
		if (sub === 'show' || sub === undefined) {
			out(input, read, describeChain(current, await contextMetadata()))
			return 0
		}
		if (sub !== 'add' && sub !== 'remove') {
			throw new Error('Usage: kody chain show | add <name> | remove <name>')
		}
		const ref = rest[0]
		if (!ref) throw new Error(`Pass the context name: kody chain ${sub} <name>`)
		const id = await resolveContextId({
			...base,
			token,
			ref,
		})
		const entries = (
			(current.entries ?? []) as Array<{ kind: string; id?: string }>
		)
			.map((entry) =>
				entry.kind === 'cloud'
					? { kind: 'cloud' }
					: { kind: 'context', id: entry.id },
			)
			.filter((entry) => !(entry.kind === 'context' && entry.id === id))
		if (sub === 'add') {
			// Kody cloud is always last; an empty chain starts as [context, cloud].
			if (entries.length === 0) entries.push({ kind: 'cloud' })
			const cloudAt = entries.findIndex((entry) => entry.kind === 'cloud')
			entries.splice(cloudAt === -1 ? entries.length : cloudAt, 0, {
				kind: 'context',
				id,
			})
		}
		const updated = await apiJson({
			...base,
			token,
			method: 'PUT',
			path: '/v1/execution-chain',
			body: {
				entries,
				strict: !entries.some((entry) => entry.kind === 'cloud'),
				ifMatch: current.updatedAt ?? null,
			},
		})
		out(
			input,
			updated,
			describeChain(chainOf(updated), await contextMetadata()),
		)
		return 0
	}
	if (input.command === 'daemon') {
		const ecid = input.values.context
			? (localContextId(input.apiUrl, input.values.context) ??
				input.values.context)
			: localContextId(input.apiUrl)
		if (!ecid) {
			throw new Error(
				'This machine has no registered execution context. Run `kody connect --name <name>` first.',
			)
		}
		const asService = process.env[serviceEnvVar]
		const manager = isServiceManager(asService) ? asService : null
		const paths = manager
			? servicePaths({ apiUrl: input.apiUrl, ecid, manager })
			: null
		const supervised = process.env[supervisedEnvVar] === '1'
		if (paths && !supervised) rotateLog(paths.logPath)
		// Task Scheduler has no stdout redirect: the daemon appends its own log.
		if (paths && manager === 'taskscheduler') appendOutputTo(paths.logPath)
		const sourceBuild = isSourceBuild(input.clientVersion)
		const readAutoUpdate = async () =>
			autoUpdateSetting({
				policy: await readLocalPolicy().catch(() => null),
				sourceBuild,
			})
		const relaunchArgs = [
			'daemon',
			'--context',
			ecid,
			'--api-url',
			input.apiUrl,
		]
		const recentLog: Array<string> = []
		const log = (line: string) => {
			const stamped = daemonLogLine(line)
			recentLog.push(stamped)
			if (recentLog.length > daemonLogBufferLines) recentLog.shift()
			input.write(`${stamped}\n`)
		}
		if (ignoredMaxConcurrent || process.env.KODY_CONTEXT_MAX_CONCURRENT) {
			log(
				`Ignoring ${ignoredMaxConcurrent ? '--max-concurrent' : 'KODY_CONTEXT_MAX_CONCURRENT'}: Kody sets how many runs this daemon takes at once (kody daemon config set max-concurrent <n>).${manager ? ' Run `kody daemon install` to rewrite the service without it.' : ''}`,
			)
		}
		if (sourceBuild && !supervised) {
			log(sourceBuildLine(input.clientVersion))
		}
		const nodeProblem = unsupportedNodeMessage({
			version: process.versions.node,
			nodePath: process.execPath,
			cliVersion: input.clientVersion,
		})
		if (nodeProblem) log(`Node.js: ${nodeProblem}`)
		/** What `executionContextDaemonStatus` shows, each with its fix. */
		const daemonProblems = () => {
			const problems: Array<ServiceProblem> = []
			if (nodeProblem) {
				problems.push({
					code: 'node-unsupported',
					message: nodeProblem,
					fix: 'kody daemon install',
				})
			}
			if (manager && paths) {
				let unit: string | null = null
				try {
					unit = readFileSync(paths.unitPath, 'utf8')
				} catch {}
				const missing = unit === null ? null : missingProgram(unit, manager)
				if (missing) problems.push(missing)
			}
			const update = autoUpdateProblem(readUpdateState(), input.clientVersion)
			if (update) problems.push(update)
			return problems
		}
		// A newer verified CLI is installed (by this or another daemon): run it.
		if (!supervised && (await readAutoUpdate()).enabled) {
			const newer = newerInstalledVersion({ selfVersion: input.clientVersion })
			if (newer) {
				const outcome = await superviseNewerVersion({
					first: newer,
					selfVersion: input.clientVersion,
					args: relaunchArgs,
					log,
				})
				if (outcome.kind === 'exit') return outcome.code
			}
		}
		let started: {
			context: Awaited<ReturnType<typeof loadContext>>['context']
			privateKey: Awaited<ReturnType<typeof importContextKey>>
			serverKeys: Awaited<ReturnType<typeof fetchServerKeys>>
		}
		try {
			const { context, privateJwk } = await loadContext({
				apiUrl: input.apiUrl,
				ecid,
				wrapping: wrappingKeyForStoredContext({ apiUrl: input.apiUrl, ecid }),
			})
			started = {
				context,
				privateKey: await importContextKey(privateJwk),
				serverKeys: await fetchServerKeys({ apiUrl: input.apiUrl }),
			}
		} catch (error) {
			if (!supervised) throw error
			// Not this version's fault (offline at boot, say): the supervisor
			// must not count it as a failed update.
			log(
				`Could not start: ${error instanceof Error ? error.message : String(error)}`,
			)
			return startupRefusedExitCode
		}
		const { context, privateKey } = started
		let { serverKeys } = started
		const { runContextRun } = await import('./run-executor.js')
		const hostCommands = new HostCommands({
			localEnabled: await readLocalCommandsEnabled().catch(() => false),
			namedCommand: async (name) =>
				(await readLocalPolicy()).capabilities?.commands.find(
					(command) => command.name === name,
				),
			log,
		})
		const commandsPolicyPath = localPolicyPath()
		const onCommandsPolicyChange = () => {
			void readLocalCommandsEnabled()
				.catch(() => false)
				.then((enabled) => hostCommands.setLocalEnabled(enabled))
		}
		watchFile(commandsPolicyPath, { interval: 2000 }, onCommandsPolicyChange)
		const lockStatePath = servicePaths({
			apiUrl: input.apiUrl,
			ecid,
			manager: serviceManagerFor() ?? 'systemd',
		}).statePath
		const launcher: RunnerLauncher =
			manager ??
			(process.env[launcherEnvVar] === 'desktop' ? 'desktop' : 'terminal')
		const lockInfo = {
			version: input.clientVersion,
			launcher,
			startedAt: new Date().toISOString(),
		}
		let lock = acquireRunnerLock(lockPathFor(lockStatePath), lockInfo)
		if (!lock.ok && manager) {
			// A service waits instead of exiting, so the manager neither restarts
			// it in a loop nor gives up on it: it takes over once the other stops.
			let holder = lock.holder
			log(
				`Another kody daemon already runs ${context.name} (${describeHolder(holder)}). One runner per context: this service waits for it to stop instead of replacing it.`,
			)
			let stopWaiting = false
			const onWaitSignal = () => {
				stopWaiting = true
			}
			process.on('SIGINT', onWaitSignal)
			process.on('SIGTERM', onWaitSignal)
			try {
				while (!lock.ok && !stopWaiting) {
					await new Promise((resolve) => setTimeout(resolve, 15_000))
					lock = acquireRunnerLock(lockPathFor(lockStatePath), lockInfo)
					if (!lock.ok && lock.holder.pid !== holder.pid) {
						holder = lock.holder
						log(
							`The runner for ${context.name} is now ${describeHolder(holder)}. Still waiting.`,
						)
					}
				}
			} finally {
				process.off('SIGINT', onWaitSignal)
				process.off('SIGTERM', onWaitSignal)
			}
			if (!lock.ok) {
				unwatchFile(commandsPolicyPath, onCommandsPolicyChange)
				return stayStoppedExitCode
			}
			log(`The other daemon stopped. Starting ${context.name}.`)
			// Kody may have rotated its signing keys while this service waited.
			serverKeys = await fetchServerKeys({ apiUrl: input.apiUrl })
		}
		if (!lock.ok) {
			unwatchFile(commandsPolicyPath, onCommandsPolicyChange)
			const message = `Another kody daemon already runs ${context.name} (${describeHolder(lock.holder)}). One runner per context on a machine: use that one, or stop it first (\`kody daemon stop\`, or Machine > Stop runner in the desktop app).`
			if (!supervised) throw new Error(message)
			log(message)
			return startupRefusedExitCode
		}
		const releaseLock = lock.release
		const abort = new AbortController()
		const drain = new AbortController()
		let hardStop: NodeJS.Timeout | undefined
		let signalled = false
		let signalledAt = 0
		let updateTo: CurrentVersion | null = null
		let forcedUpdate = false
		let restartRequested = false
		let paused: DaemonPause | null = null
		const startedAt = new Date().toISOString()
		const onSignal = () => {
			if (signalled) {
				// A supervisor forwards the signal the terminal or service manager
				// already sent the whole group: only a later repeat is a hard stop.
				if (Date.now() - signalledAt < 2_000) return
				return abort.abort()
			}
			signalled = true
			signalledAt = Date.now()
			updateTo = null
			if (!drain.signal.aborted) drain.abort()
			hardStop = setTimeout(() => abort.abort(), 80_000)
			hardStop.unref()
		}
		process.on('SIGINT', onSignal)
		process.on('SIGTERM', onSignal)
		log(
			`Starting ${context.name} (${context.ecid}) against ${input.apiUrl}${manager ? ` as a ${manager} service` : ''}.`,
		)
		if (!manager && serviceManagerFor()) {
			log(
				'Tip: keep it running after reboots and crashes with: kody daemon install',
			)
		}
		const statePath = servicePaths({
			apiUrl: input.apiUrl,
			ecid,
			manager: serviceManagerFor() ?? 'systemd',
		}).statePath
		const connection = daemonConnection()
		const writeState = () => {
			try {
				writeJson(statePath, {
					pid: process.pid,
					version: input.clientVersion,
					service: manager,
					startedAt,
					...(supervised ? { supervisorPid: process.ppid } : {}),
					connection: connectionState(connection),
				})
			} catch {
				// A full disk must not stop the daemon; health reports it stale.
			}
		}
		writeState()
		const stateTimer = setInterval(writeState, healthWriteMs)
		stateTimer.unref()
		const stopWatchdog = startLoopWatchdog()
		// Only where something starts the daemon again: a terminal daemon
		// that exits while offline would just be gone, and so would one an
		// update supervisor started from a terminal.
		const restarted =
			Boolean(manager) ||
			process.pid === 1 ||
			(supervised && process.ppid === 1) ||
			existsSync('/.dockerenv') ||
			existsSync('/run/.containerenv')
		if (process.pid === 1) {
			log(
				'kody is PID 1 in this container, so it cannot kill itself if it ever freezes. Run the container with an init process (docker run --init, or init: true in compose) and add a healthcheck: kody daemon health',
			)
		}
		const workersDir = contextWorkersDir(input.apiUrl, context.ecid)
		const reaped = reapLeftoverWorkers(workersDir)
		if (reaped.length > 0) {
			log(
				`Stopped ${reaped.length} local worker(s) left running by an earlier daemon for this context.`,
			)
		}
		const workerTracker = createLocalWorkerTracker(workersDir)
		const packageGraphCache = createPackageGraphCache()
		let stop: Awaited<ReturnType<typeof runDaemon>> = 'shutdown'
		let autoUpdateEnabled = (await readAutoUpdate()).enabled
		let reportedServerFsOff = false
		const activity: { runs: number; maxConcurrent?: number } = { runs: 0 }
		const updater = startDaemonUpdater({
			selfVersion: input.clientVersion,
			setting: async () => {
				const setting = await readAutoUpdate()
				autoUpdateEnabled = setting.enabled
				return setting
			},
			busy: () => ({
				runs: activity.runs,
				background: hostCommands.runningBackground(),
			}),
			log,
			onReady: (current, forced) => {
				if (signalled) return
				updateTo = current
				forcedUpdate = forced
				if (!drain.signal.aborted) drain.abort()
			},
		})
		const checkLogin = async () => {
			try {
				const result = await checkContextLogin({
					apiUrl: input.apiUrl,
					ecid: context.ecid,
					privateKey,
					token:
						(await input.runnerLoginToken?.(context, () =>
							readContextOperator({
								apiUrl: input.apiUrl,
								ecid: context.ecid,
								privateKey,
								fetchFn: input.fetchFn,
							}),
						)) ?? (await input.token()),
					org: context.orgSlug,
					...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
				})
				if (result.changed) {
					log(
						`Recorded this machine's login (${result.login.kind === 'profile' ? 'agent profile' : 'person'}) with Kody.`,
					)
				}
			} catch (error) {
				log(
					`Could not check this machine's login with Kody: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		}
		void checkLogin()
		// Last set of machine access definitions Kody accepted, as JSON.
		let reportedCapabilities: string | null = null
		let capabilitiesRetry: ReturnType<typeof setTimeout> | undefined
		let capabilitiesRetryMs = 60_000
		const reportCapabilities = async () => {
			try {
				const capabilities = advertisedCapabilitiesOf(await readLocalPolicy())
				const next = JSON.stringify(capabilities)
				if (next === reportedCapabilities) return
				const result = await syncContextCapabilities({
					apiUrl: input.apiUrl,
					ecid: context.ecid,
					privateKey,
					capabilities,
					...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
				})
				reportedCapabilities = next
				const changes = result.changes
				if (
					changes &&
					changes.added.length + changes.changed.length + changes.removed.length
				) {
					log(
						`Told Kody about this machine's named commands and local network destinations (${changes.added.length} added, ${changes.changed.length} changed, ${changes.removed.length} removed).`,
					)
				}
			} catch (error) {
				log(
					`Could not tell Kody about this machine's named commands and local network destinations (will retry): ${error instanceof Error ? error.message : String(error)}`,
				)
				// E.g. the daemon started offline. Backs off from a minute to an hour.
				clearTimeout(capabilitiesRetry)
				capabilitiesRetry = setTimeout(
					() => void reportCapabilities(),
					capabilitiesRetryMs,
				)
				capabilitiesRetry.unref()
				capabilitiesRetryMs = Math.min(capabilitiesRetryMs * 2, 60 * 60_000)
				return
			}
			clearTimeout(capabilitiesRetry)
			capabilitiesRetryMs = 60_000
		}
		void reportCapabilities()
		const loginTimer = setInterval(
			() => void checkLogin(),
			loginCheckIntervalMs,
		)
		loginTimer.unref()
		try {
			stop = await runDaemon({
				connection,
				...(restarted ? { maxOfflineMs: restartWhenOfflineMs } : {}),
				apiUrl: input.apiUrl,
				ecid: context.ecid,
				privateKey,
				serverKeys,
				client: { name: 'kody-cli', version: input.clientVersion },
				capabilities: {
					...(await localCapabilities()),
					...(manager ? { service: manager } : {}),
				},
				extraCapabilities: () => ({
					autoUpdate: autoUpdateEnabled ? 'on' : 'off',
				}),
				activity,
				// An update drain also waits for background host commands.
				drainHold: () =>
					updateTo !== null &&
					!signalled &&
					!forcedUpdate &&
					hostCommands.runningBackground() > 0,
				hostCommands,
				execute: async (run) =>
					runContextRun({
						...run,
						// Kody decides per use who may reach a named destination.
						lan:
							(await readLocalPolicy().catch(() => undefined))?.capabilities
								?.lan ?? [],
						lanStillCovers: async (lan) =>
							machineLanCovers(
								(await readLocalPolicy().catch(() => undefined))?.capabilities
									?.lan ?? [],
								lan,
							),
						apiUrl: input.apiUrl,
						workerTracker,
						packageGraphCache,
					}),
				fs: {
					effective: async (grantFs) => {
						const policy = await readLocalPolicy()
						autoUpdateEnabled = autoUpdateSetting({
							policy,
							sourceBuild,
						}).enabled
						const serverOff = grantFs.length === 0 && policy.fs.length > 0
						if (serverOff && !reportedServerFsOff) {
							log(
								"This machine's local policy allows host folders, but this context's server grant (grant.fs) lists none, so runs get no host folders. Someone with Contribute or Manage on the context can turn it on with: kody context grant allow <folder> --mode ro|rw",
							)
						}
						reportedServerFsOff = serverOff
						return await effectiveFs(grantFs, policy.fs)
					},
					onChange: (listener) => {
						const path = localPolicyPath()
						const onEdit = () => {
							listener()
							void reportCapabilities()
						}
						watchFile(path, { interval: 2000 }, onEdit)
						return () => unwatchFile(path, onEdit)
					},
				},
				log,
				onPaused: (next) => {
					if (JSON.stringify(next) === JSON.stringify(paused)) return
					log(
						next
							? `Paused in Kody${next.by ? ` by @${next.by}` : ''}${next.reason ? `: ${next.reason}` : ''}. This daemon stays connected but gets no runs and no host commands until it is resumed (kody daemon resume).`
							: paused
								? 'Resumed in Kody. Taking runs again.'
								: '',
					)
					paused = next
				},
				control: async (op, args) => {
					const restartable = Boolean(manager) || supervised
					const busyDraining = () => {
						if (drain.signal.aborted) {
							throw new DaemonControlError(
								'daemon_busy',
								'This daemon is already stopping for a restart or update.',
							)
						}
					}
					switch (op) {
						case 'status':
							return {
								version: input.clientVersion,
								service: manager,
								supervised,
								pid: process.pid,
								platform: platform(),
								startedAt,
								autoUpdate: autoUpdateEnabled ? 'on' : 'off',
								maxConcurrent: activity.maxConcurrent,
								runs: activity.runs,
								backgroundCommands: hostCommands.runningBackground(),
								draining: drain.signal.aborted,
								paused,
								updates: autoUpdateSnapshot(readUpdateState()),
								problems: daemonProblems(),
							}
						case 'restart': {
							if (!restartable) {
								throw new DaemonControlError(
									'not_service_managed',
									'This daemon runs in a terminal, so nothing would start it again.',
								)
							}
							busyDraining()
							log(
								'Restart requested from Kody. Stopping after runs in flight finish; the service manager starts it again.',
							)
							restartRequested = true
							// Answer first, then drain.
							setTimeout(() => {
								if (!drain.signal.aborted) drain.abort()
							}, 250).unref()
							return { restarting: true, runs: activity.runs }
						}
						case 'update': {
							if (sourceBuild) {
								throw new DaemonControlError(
									'daemon_control_failed',
									sourceBuildLine(input.clientVersion),
								)
							}
							busyDraining()
							const result = await checkForUpdate({
								selfVersion: input.clientVersion,
								enabled: true,
							})
							if (result.kind === 'ready') {
								log(
									`Update requested from Kody: moving kody ${input.clientVersion} to ${result.current.version} after runs in flight finish.`,
								)
								updateTo = result.current
								setTimeout(() => {
									if (!drain.signal.aborted) drain.abort()
								}, 250).unref()
								return {
									version: input.clientVersion,
									updatingTo: result.current.version,
									message: `Updating to kody ${result.current.version} after runs in flight finish.`,
								}
							}
							if (result.kind === 'up-to-date') {
								return {
									version: input.clientVersion,
									latest: result.latest,
									message: `Already on the latest kody (${input.clientVersion}).`,
								}
							}
							throw new DaemonControlError(
								'daemon_control_failed',
								result.kind === 'failed'
									? `Could not update to ${result.version}: ${result.error}`
									: result.kind === 'backoff'
										? `${result.version} failed before; next try after ${result.until}.`
										: 'Another update check is running. Try again shortly.',
							)
						}
						case 'auto-update': {
							const enabled = args.enabled === true
							await setLocalAutoUpdateEnabled({ enabled })
							autoUpdateEnabled = (await readAutoUpdate()).enabled
							log(
								`Auto-update turned ${enabled ? 'on' : 'off'} from Kody (for every kody daemon on this machine).`,
							)
							return { autoUpdate: autoUpdateEnabled ? 'on' : 'off' }
						}
						case 'logs': {
							const lines = Math.max(
								1,
								Math.min(
									daemonLogBufferLines,
									typeof args.lines === 'number' ? Math.floor(args.lines) : 100,
								),
							)
							return {
								lines: recentDaemonLog(paths?.logPath, recentLog, lines),
							}
						}
						default:
							throw new DaemonControlError(
								'daemon_control_failed',
								`Unknown daemon operation ${op}. Update kody on this machine.`,
							)
					}
				},
				signal: abort.signal,
				drainSignal: drain.signal,
			})
		} finally {
			clearInterval(loginTimer)
			clearInterval(stateTimer)
			stopWatchdog()
			clearTimeout(capabilitiesRetry)
			updater.stop()
			unwatchFile(commandsPolicyPath, onCommandsPolicyChange)
			// Background commands are the daemon's children: they stop with it.
			hostCommands.killAll('shutdown')
			workerTracker.killAll()
			workerTracker.dispose()
			if (hardStop) clearTimeout(hardStop)
			process.off('SIGINT', onSignal)
			process.off('SIGTERM', onSignal)
			rmSync(statePath, { force: true })
			releaseLock()
		}
		if (stop === 'replaced') {
			const others = await otherLocalDaemons({ ecid: context.ecid })
			log(
				others.length > 0
					? `Another kody daemon for ${context.name} connected and replaced this one: ${others.map((other) => `pid ${other.pid} (${other.cmd})`).join('; ')}. It predates the one-runner lock. Stopping this daemon instead of reconnecting, so they do not keep replacing each other. Keep one: stop the other, or run \`kody update\` so both use the lock.`
					: `Another kody daemon for ${context.name} connected and replaced this one (not on this machine as far as kody can tell: is the same context key copied to another machine?). Stopping this daemon instead of reconnecting, so they do not keep replacing each other. Restart it with \`kody daemon restart\` once the other is gone.`,
			)
			if (manager) return stayStoppedExitCode
			// Being replaced says nothing about this version's health.
			return supervised ? startupRefusedExitCode : 1
		}
		// Supervisors restart on a nonzero exit; an update supervisor must not
		// count this against the version.
		if (stop === 'unreachable') return supervised ? startupRefusedExitCode : 1
		const target: CurrentVersion | null = updateTo
		if (stop === 'shutdown' && !signalled && (target || restartRequested)) {
			// The service manager starts the program in the service file again,
			// so that program must still exist (a Node.js upgrade deletes it).
			const repair = manager
				? await repairServiceProgram(serviceEnv, { ecid, log })
				: ({ kind: 'ok' } as const)
			// The update supervisor relaunches with a node that exists.
			if (supervised) return relaunchExitCode
			if (repair.kind === 'failed') {
				log(
					`${target ? `Auto-update: staying on kody ${input.clientVersion}` : 'Restart: not exiting'}, since the service could not start again.`,
				)
				return await runExecutionContextCommand(input)
			}
			// Services and supervised daemons exit so they come back on the new
			// version; a terminal daemon, or a service whose manager still holds
			// the old program, runs it in place.
			if (repair.kind === 'ok' && manager) return relaunchExitCode
			if (!target) {
				log(`Restart: starting kody ${input.clientVersion} again in place.`)
				return await runExecutionContextCommand(input)
			}
			const outcome = await superviseNewerVersion({
				first: target,
				selfVersion: input.clientVersion,
				args: relaunchArgs,
				log,
			})
			if (outcome.kind === 'exit') return outcome.code
			log(`Auto-update: back on kody ${input.clientVersion}.`)
			return await runExecutionContextCommand(input)
		}
		if (stop === 'revoked' || stop === 'unknown_context') {
			const reason =
				stop === 'revoked'
					? 'Kody revoked this context'
					: 'Kody no longer knows this context (deleted)'
			markContextGoneForGood(
				input.apiUrl,
				ecid,
				stop === 'revoked' ? 'revoked' : 'deleted',
			)
			if (manager) disableOwnService({ manager, ecid })
			log(
				`${reason}. Stopping for good${manager ? ' and disabling the service' : ''}. Register again with: kody connect --name <name>`,
			)
		}
		return stayStoppedExitCode
	}
	throw new Error(
		'Usage: kody context register --name <name> [--org <slug>] | kody context list | kody context revoke <name> | kody context delete <name> | kody context cancel-run <name> <run id> | kody context policy [show | allow <path> [--mode ro|rw] | remove <path>] | kody context capability [list | add command|lan <file.json> | remove command|lan <name>] | kody context grant [show | allow <path> [--mode ro|rw] | remove <path> | lan on|off] [--context <name>] | kody context commands [status | on | off] [--context <name>] | kody context sandbox exec [--name <command> | --file <sandbox.json>] -- <program> [args...] | kody chain show | add <name> | remove <name> | kody connect --name <name> | kody daemon [--context <ec id>] | kody daemon install | status | health | logs | restart | start | stop | uninstall | auto-update [on | off | status] | kody update',
	)
}

async function resolveContextId(input: {
	apiUrl: string
	org?: string
	token: string
	ref: string
	fetchFn?: typeof fetch
}) {
	if (input.ref.startsWith('ec_')) return input.ref
	const body = await listAllExecutionContexts(input)
	const match = (
		(body.contexts ?? []) as Array<{ id: string; name: string }>
	).find((c) => c.name === input.ref)
	if (!match)
		throw new Error(`No execution context named ${input.ref} in this org.`)
	return match.id
}

function chainOf(body: Record<string, unknown>) {
	return (body.chain ?? {}) as Record<string, unknown>
}

type ContextSummary = {
	id: string
	name?: string | null
	status?: string
	paused?: unknown
}

function contextsById(body: Record<string, unknown>) {
	const contexts = (body.contexts ?? []) as Array<ContextSummary>
	return new Map(contexts.map((context) => [context.id, context]))
}

function describeChain(
	chain: Record<string, unknown>,
	contexts: ReadonlyMap<string, ContextSummary> = new Map(),
) {
	const entries = (chain.entries ?? []) as Array<{
		kind: string
		id?: string
		name?: string | null
		usable?: boolean
		unusableReason?: string
	}>
	const lines = entries.map((entry, index) => {
		if (entry.kind === 'cloud') return `${index + 1}. Kody cloud (always last)`
		const known = entry.id ? contexts.get(entry.id) : undefined
		const name = entry.name ?? known?.name
		const label = name ? `${name} (${entry.id})` : String(entry.id)
		const offline = known?.paused
			? ' [paused]'
			: known?.status && known.status !== 'online'
				? ` [${known.status}]`
				: ''
		const skipped =
			entry.usable === false ? ` (skipped: ${entry.unusableReason})` : ''
		return `${index + 1}. ${label}${offline}${skipped}`
	})
	if (chain.strict) lines.push('Strict: Kody cloud is not in this chain.')
	return lines.join('\n') || 'Empty chain.'
}

const policyUsage =
	'Usage: kody context policy [show] | kody context policy allow <path> [--mode ro|rw] | kody context policy remove <path>'

const commandsUsage =
	'Usage: kody context commands [status | on | off] [--context <name>] [--json]'

/**
 * Host commands opt-in (ADR 0093). `on` is a local action: it writes this
 * machine's policy and tells Kody with a request signed by the context key.
 * `off` works here, in the desktop app, or on the website.
 */
async function runCommandsOptInCommand(
	input: ExecutionContextCommandInput,
	[action = 'status', ...extra]: Array<string>,
): Promise<number> {
	if (extra.length > 0 || !['status', 'on', 'off'].includes(action)) {
		throw new Error(commandsUsage)
	}
	const ecids = input.values.context
		? [
				localContextId(input.apiUrl, input.values.context) ??
					input.values.context,
			]
		: liveStoredContextIds(input.apiUrl)
	const gone = input.values.context
		? []
		: storedContextIds(input.apiUrl).filter((id) => !ecids.includes(id))
	if (action === 'on' && input.values.context) {
		// Fails for an unknown context before the shared local switch changes.
		await loadContext({
			apiUrl: input.apiUrl,
			ecid: ecids[0]!,
			wrapping: wrappingKeyForStoredContext({
				apiUrl: input.apiUrl,
				ecid: ecids[0]!,
			}),
		})
	}
	if (action !== 'status') {
		await setLocalCommandsEnabled({ enabled: action === 'on' })
	}
	const local = await readLocalCommandsEnabled()
	const contexts: Array<{
		id: string
		name: string
		commands: { enabled: boolean; enabledAt?: string | null } | null
		error?: string
	}> = []
	for (const ecid of ecids) {
		try {
			const { context, privateJwk } = await loadContext({
				apiUrl: input.apiUrl,
				ecid,
				wrapping: wrappingKeyForStoredContext({ apiUrl: input.apiUrl, ecid }),
			})
			const result = await setContextCommands({
				apiUrl: input.apiUrl,
				ecid: context.ecid,
				privateKey: await importContextKey(privateJwk),
				...(action === 'status' ? {} : { enabled: action === 'on' }),
				...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
			})
			contexts.push({
				id: result.id,
				name: result.name,
				commands: result.commands,
			})
		} catch (error) {
			if (markIfGoneForGood(input.apiUrl, ecid, error)) {
				gone.push(ecid)
				continue
			}
			contexts.push({
				id: ecid,
				name: ecid,
				commands: null,
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}
	const lines = [
		`Host commands on this machine: ${local ? 'on' : 'off'} (local opt-in, ${localPolicyPath()}).`,
		...contexts.map((context) =>
			context.commands
				? `  ${context.name}: ${context.commands.enabled ? 'on' : 'off'} in Kody`
				: `  ${context.name}: could not reach Kody (${context.error})`,
		),
		...gone.map((id) => goneContextLine(input.apiUrl, id)),
	]
	if (contexts.length === 0) {
		lines.push(
			'  This machine has no registered execution context. Run `kody connect --name <name>` first.',
		)
	}
	if (action === 'on') {
		lines.push(
			'Your own runs on this context can now run any command as your OS user, with no per-command approval (runs by people you share it with never can). Every command is recorded in the context audit log. Turn it off any time: kody context commands off, the desktop app, or the website.',
		)
	} else if (action === 'off') {
		lines.push('Background commands started by runs were stopped.')
	} else if (!local) {
		lines.push('Turn them on with: kody context commands on')
	}
	out(
		input,
		{
			local: { enabled: local, path: localPolicyPath() },
			contexts,
			...(gone.length > 0 ? { goneForGood: gone } : {}),
		},
		lines.join('\n'),
	)
	const refusedTarget = Boolean(input.values.context) && gone.length > 0
	return contexts.some((context) => context.error) || refusedTarget ? 1 : 0
}

/** What this machine reports to Kody: its named definitions and allowed folders. */
function advertisedCapabilitiesOf(policy: LocalFsPolicy) {
	const names = folderCapabilityNames(policy.fs)
	return advertisedMachineCapabilities(
		policy.capabilities,
		policy.fs.map((rule, index) => ({ ...rule, name: names[index] as string })),
	)
}

/**
 * Tells Kody what this machine defines now, once per context registered here.
 * The daemon repeats it when it starts and when the policy file changes, so a
 * failure here (offline) only delays it.
 */
async function reportCapabilitiesToKody(
	input: Pick<ExecutionContextCommandInput, 'apiUrl' | 'fetchFn'>,
	policy: LocalFsPolicy,
) {
	const reported: Array<{ id: string; name: string; error?: string }> = []
	const gone = storedContextIds(input.apiUrl).filter((id) =>
		isContextGoneForGood(input.apiUrl, id),
	)
	for (const ecid of liveStoredContextIds(input.apiUrl)) {
		try {
			const { context, privateJwk } = await loadContext({
				apiUrl: input.apiUrl,
				ecid,
				wrapping: wrappingKeyForStoredContext({ apiUrl: input.apiUrl, ecid }),
			})
			const result = await syncContextCapabilities({
				apiUrl: input.apiUrl,
				ecid: context.ecid,
				privateKey: await importContextKey(privateJwk),
				capabilities: advertisedCapabilitiesOf(policy),
				...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
			})
			reported.push({ id: result.id, name: result.name })
		} catch (error) {
			if (markIfGoneForGood(input.apiUrl, ecid, error)) {
				gone.push(ecid)
				continue
			}
			reported.push({
				id: ecid,
				name: ecid,
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}
	return {
		reported,
		lines: reported
			.map((context) =>
				context.error
					? `  ${context.name}: could not tell Kody (${context.error}). The daemon reports it when it next starts.`
					: `  ${context.name}: Kody knows about it.`,
			)
			.concat(gone.map((id) => goneContextLine(input.apiUrl, id))),
	}
}

/** Records a permanent refusal (revoked or deleted) so later commands skip the context. */
function markIfGoneForGood(apiUrl: string, ecid: string, error: unknown) {
	if (!isPermanentContextRefusal(error)) return false
	markContextGoneForGood(
		apiUrl,
		ecid,
		(error as { reason?: unknown }).reason === 'revoked'
			? 'revoked'
			: 'deleted',
	)
	return true
}

function goneContextLine(apiUrl: string, ecid: string) {
	const name = readStoredContext(apiUrl, ecid)?.name
	return `  ${name ? `${name} (${ecid})` : ecid}: Kody revoked or deleted it, so it was skipped. Remove it from this machine with: kody daemon uninstall --context ${ecid}`
}

function describeSandbox(sandbox: MachineCommandDefinition['sandbox']) {
	if (sandbox === false) return 'off (runs as you, unsandboxed)'
	const network = sandbox?.network ?? 'none'
	return [
		`writes its cwd and temp folder${sandbox?.write?.length ? ` plus ${sandbox.write.join(', ')}` : ''}`,
		`network ${Array.isArray(network) ? network.join(', ') : network}`,
		...(sandbox?.localhost ? ['localhost'] : []),
		...(sandbox?.read?.length ? [`reads ${sandbox.read.join(', ')}`] : []),
	].join('; ')
}

const capabilityUsage =
	'Usage: kody context capability [list] | kody context capability add command|lan <file.json> | kody context capability remove command|lan <name> [--json]'

/** Named commands and local network destinations defined on this machine. */
async function runCapabilityCommand(
	input: ExecutionContextCommandInput,
	[action = 'list', kind, target, ...extra]: Array<string>,
): Promise<number> {
	const file = localPolicyPath()
	const describe = (
		capabilities: Awaited<ReturnType<typeof readLocalPolicy>>['capabilities'],
	) => {
		const commands = capabilities?.commands ?? []
		const lan = capabilities?.lan ?? []
		if (commands.length === 0 && lan.length === 0) {
			return `This machine defines no named commands or local network destinations (${file}).`
		}
		return [
			`Machine access defined on this machine (${file}):`,
			...commands.flatMap((command) => [
				`  command ${command.name}${command.description ? `: ${command.description}` : ''}`,
				`    runs ${command.exec.join(' ')}`,
				...describeMachineCommandArgs(command).map(
					(shape) => `    allows ${shape}`,
				),
				`    sandbox (runs that are not your personal work): ${describeSandbox(command.sandbox)}`,
			]),
			...lan.map(
				(entry) =>
					`  lan ${entry.name}${entry.description ? `: ${entry.description}` : ''} (${entry.hosts.join(', ')} ports ${entry.ports.join(', ')})`,
			),
			'Kody knows these by name. Your runs use a command with kody.command.run({ capability: "<name>", args: [...] }). They reach a local network destination with a plain fetch to one of its addresses and ports.',
		].join('\n')
	}
	if (action === 'list') {
		if (kind !== undefined) throw new Error(capabilityUsage)
		const policy = await readLocalPolicy(file)
		out(
			input,
			{
				path: file,
				capabilities: policy.capabilities ?? { commands: [], lan: [] },
			},
			describe(policy.capabilities),
		)
		return 0
	}
	if (
		(action !== 'add' && action !== 'remove') ||
		(kind !== 'command' && kind !== 'lan') ||
		!target ||
		extra.length > 0
	) {
		throw new Error(capabilityUsage)
	}
	if (action === 'remove') {
		const { policy, removed } = await removeLocalCapability({
			kind,
			name: target,
			policyPath: file,
		})
		// Report even when nothing was removed: a retry after a failed report
		// must still drop the grant on Kody.
		const kody = await reportCapabilitiesToKody(input, policy)
		out(
			input,
			{
				path: file,
				removed,
				capabilities: policy.capabilities,
				contexts: kody.reported,
			},
			[
				removed
					? `Removed ${kind} "${target}". Anyone granted it in Kody loses it.`
					: `No ${kind} named "${target}" is defined, so there is nothing to remove.`,
				...kody.lines,
				describe(policy.capabilities),
			].join('\n'),
		)
		return 0
	}
	let parsed: unknown
	try {
		parsed = JSON.parse(readFileSync(target, 'utf8'))
	} catch (error) {
		throw new Error(
			`Could not read ${target} as JSON: ${error instanceof Error ? error.message : String(error)}`,
		)
	}
	const definition =
		kind === 'command'
			? parseMachineCommandDefinition(parsed)
			: parseMachineLanDefinition(parsed)
	const { policy, replaced } = await setLocalCapability({
		kind,
		definition,
		policyPath: file,
	})
	const kody = await reportCapabilitiesToKody(input, policy)
	out(
		input,
		{
			path: file,
			replaced,
			capabilities: policy.capabilities,
			contexts: kody.reported,
		},
		[
			`${replaced ? 'Replaced' : 'Added'} ${kind} "${definition.name}".`,
			...kody.lines,
			describe(policy.capabilities),
		].join('\n'),
	)
	return 0
}

async function runPolicyCommand(
	input: ExecutionContextCommandInput,
	[action, path, ...extra]: Array<string>,
): Promise<number> {
	const file = localPolicyPath()
	const describe = (rules: Array<{ path: string; mode: FsMode }>) =>
		rules.length === 0
			? `No host folders are allowed on this machine (${file}). Execution-context runs only see their virtual filesystem.`
			: [
					`Host folders this machine allows (${file}):`,
					...rules.map(
						(rule, index) =>
							`  ${rule.mode}  ${rule.path}  (${folderCapabilityNames(rules)[index]})`,
					),
					'In parentheses: the name Kody knows the folder by. This is the local policy. A run can use a folder only if its context server grant (grant.fs) also lists it; the narrower mode wins.',
				].join('\n')
	const grantNotes = (fs: Array<{ path: string; mode: FsMode }>) =>
		machineGrantNotes({
			apiUrl: input.apiUrl,
			...(input.org ? { org: input.org } : {}),
			...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
			token: input.token,
			policyFs: fs,
		})
	if (action === undefined || action === 'show') {
		const policy = await readLocalPolicy(file)
		const serverGrant = await grantNotes(policy.fs)
		out(
			input,
			{ path: file, ...policy, serverGrant },
			`${describe(policy.fs)}${describeMachineGrantNotes(serverGrant)}`,
		)
		return 0
	}
	if (!path || extra.length > 0) throw new Error(policyUsage)
	if (action === 'allow') {
		const mode = input.values.mode ?? 'ro'
		if (mode !== 'ro' && mode !== 'rw') {
			throw new Error('--mode must be ro (read-only) or rw (read-write).')
		}
		const { policy, added } = await allowLocalPath({
			path,
			mode,
			policyPath: file,
		})
		const serverGrant = await grantNotes(policy.fs)
		out(
			input,
			{ path: file, ...policy, serverGrant },
			`Allowed ${added.path} (${added.mode}) in this machine's local policy. Running daemons pick this up within a few seconds. This does not change the context's server grant.\n${describe(policy.fs)}${describeMachineGrantNotes(serverGrant)}`,
		)
		return 0
	}
	if (action === 'remove') {
		const { policy, removed } = await removeLocalPath({
			path,
			policyPath: file,
		})
		out(
			input,
			{ path: file, removed, ...policy },
			`${removed ? `Removed ${path}.` : `${path} was not in the policy.`}\n${describe(policy.fs)}`,
		)
		return 0
	}
	throw new Error(policyUsage)
}

const daemonLogBufferLines = 500

/** One daemon log line: ISO-8601 time first, so `kody daemon logs` reads as a timeline. */
export function daemonLogLine(line: string, now = new Date()) {
	return `${now.toISOString()} ${line}`
}

/** Last lines of the service log, or of this process's own log lines. */
function recentDaemonLog(
	logPath: string | undefined,
	buffered: ReadonlyArray<string>,
	lines: number,
) {
	if (logPath && existsSync(logPath)) {
		try {
			const text = readFileSync(logPath, 'utf8')
			return text.split(/\r?\n/).filter(Boolean).slice(-lines)
		} catch {
			// Fall back to this process's lines.
		}
	}
	return buffered.slice(-lines)
}

function appendOutputTo(path: string) {
	for (const stream of [process.stdout, process.stderr]) {
		const write = stream.write.bind(stream)
		stream.write = ((chunk: string | Uint8Array, ...rest: Array<unknown>) => {
			try {
				appendFileSync(path, chunk, { mode: 0o600 })
			} catch {}
			return (write as (...args: Array<unknown>) => boolean)(chunk, ...rest)
		}) as typeof stream.write
	}
}
