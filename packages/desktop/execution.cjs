const { machineName } = require('./machine-name.cjs')
const { registrationIdentity } = require('./registration-identity.cjs')
const { loginAuthorizationUrl } = require('./in-app-approval.cjs')
const { setup, types, createActor } = require('xstate')
const {
	existingRegistration,
	runnerView,
	shouldAdopt,
} = require('./machine-runner.cjs')

const clearOperation = () => ({ command: null, message: null, notice: null })
/** @param {{event: {command: string}}} args */
const startOperation = ({ event }) => ({
	...clearOperation(),
	command: event.command,
})
/** @param {{event: {message: string}}} args */
const operationError = ({ event }) => ({ message: event.message })

const executionOperationState = setup({
	schemas: {
		context:
			/** @type {import('xstate').TypeSchema<{ command: string | null, message: string | null, notice: { tone: string, message: string } | null }>} */ (
				types()
			),
		events: {
			START_OPERATION:
				/** @type {import('xstate').TypeSchema<{command: string}>} */ (types()),
			SET_ERROR: /** @type {import('xstate').TypeSchema<{message: string}>} */ (
				types()
			),
			CLEAR_ERROR: /** @type {import('xstate').TypeSchema<{}>} */ (types()),
			SETTLED: /** @type {import('xstate').TypeSchema<{}>} */ (types()),
		},
	},
	guards: {
		hasNotice: (/** @type {{message: string} | null} */ notice) =>
			notice?.message !== undefined,
	},
}).createMachine({
	id: 'desktop.machine_operation',
	description:
		'Connection and daemon actions run exclusively; errors observed during an operation remain notices until settlement.',
	initial: 'idle',
	context: { command: null, message: null, notice: null },
	states: {
		idle: {
			on: {
				START_OPERATION: { target: 'running', context: startOperation },
				SET_ERROR: { target: 'error', context: operationError },
			},
		},
		running: {
			on: {
				SET_ERROR: {
					context: ({ event }) => ({
						notice: { tone: 'error', message: event.message },
					}),
				},
				CLEAR_ERROR: { context: () => ({ notice: null }) },
				SETTLED: ({ context, guards }) => {
					if (guards.hasNotice(context.notice)) {
						return {
							target: 'error',
							context: {
								command: null,
								message: context.notice?.message ?? null,
								notice: null,
							},
						}
					}
					return {
						target: 'idle',
						context: clearOperation(),
					}
				},
			},
		},
		error: {
			on: {
				START_OPERATION: { target: 'running', context: startOperation },
				SET_ERROR: {
					context: operationError,
				},
				CLEAR_ERROR: { target: 'idle', context: clearOperation },
			},
		},
	},
})

const commandsStatusMaxAgeMs = 60_000

// This controller exposes fixed machine actions, never arbitrary CLI commands.
class DesktopExecution {
	constructor({
		runner,
		read,
		write,
		viewer,
		hostname,
		platform = process.platform,
		confirmCommands = async () => false,
		approveSignIn,
	}) {
		Object.assign(this, {
			runner,
			read,
			write,
			viewer,
			platform,
			confirmCommands,
			approveSignIn,
		})
		this.commandsEnabled = null
		this.name = machineName(hostname)
		this.operationActor = createActor(executionOperationState).start()
		this.authorized = null
		this.machine = null
		this.machineReadAt = 0
		this.machineReadId = 0
		this.machineCompletedReadId = 0
		this.machineReadFor = null
		this.automaticRunnerChange = null
		this.commandsReadAt = 0
		this.commandsReadFor = null
	}
	get operation() {
		const { value, context } = this.operationActor.getSnapshot()
		if (value === 'running')
			return {
				status: value,
				command: context.command,
				...(context.notice ? { notice: context.notice } : {}),
			}
		if (value === 'error') return { status: value, message: context.message }
		return { status: value }
	}
	get busy() {
		return this.operation.status === 'running'
	}
	get error() {
		return this.operation.status === 'error'
			? this.operation.message
			: this.operation.status === 'running'
				? (this.operation.notice?.message ?? null)
				: null
	}
	set error(message) {
		this.operationActor.send(
			message === null
				? { type: 'CLEAR_ERROR' }
				: { type: 'SET_ERROR', message },
		)
	}
	finishOperation() {
		this.operationActor.send({ type: 'SETTLED' })
	}
	// What the kody CLI knows about this machine: an installed service, the
	// runner lock holder, stored registrations, and auto-update. The app and
	// the CLI share one runner per machine, so the app adopts what is there.
	async readMachine(force = false) {
		if (!this.supported) return
		const { ecid } = this.read()
		if (
			!force &&
			this.machineReadFor === ecid &&
			this.machineReadAt > Date.now() - 10_000
		)
			return
		const readId = ++this.machineReadId
		let machine
		try {
			machine = JSON.parse(
				await this.runner.command(
					['daemon', 'status', ...(ecid ? ['--context', ecid] : []), '--json'],
					{ okCodes: [0, 1] },
				),
			)
		} catch {
			machine = null
		}
		// While a newer probe is pending, show the newest completed result.
		// A late poll must never replace a completed forced refresh.
		if (readId > this.machineCompletedReadId && this.read().ecid === ecid) {
			this.machineCompletedReadId = readId
			this.machine = machine
			this.machineReadFor = ecid
			this.machineReadAt = Date.now()
		}
	}
	// A poll can complete after this command's probe was issued but before
	// the command acts. Use the newest completed view for this registration.
	currentMachine(ecid) {
		if (this.read().ecid !== ecid || this.machineReadFor !== ecid)
			throw new Error(
				'The machine registration changed. Refresh and try again.',
			)
		return this.machine
	}
	view(machine = this.machine) {
		return runnerView({
			status: machine,
			ownRunning: !!this.runner.daemon,
			hasRegistration: !!this.read().ecid,
		})
	}
	async startRunner(ecid) {
		await this.readMachine(true)
		const view = this.view(this.currentMachine(ecid))
		if (view.mode === 'service' && view.canStart)
			await this.runner.command([
				'daemon',
				'start',
				'--context',
				ecid,
				'--json',
			])
		else if (view.mode === 'none') await this.runner.start(ecid)
		await this.readMachine(true)
	}
	async stopRunner(ecid) {
		await this.readMachine(true)
		const view = this.view(this.currentMachine(ecid))
		if (view.mode === 'desktop') await this.runner.stop()
		else if (view.canStop)
			await this.runner.command(['daemon', 'stop', '--context', ecid, '--json'])
		await this.readMachine(true)
	}
	async restartRunner(ecid) {
		await this.readMachine(true)
		const view = this.view(this.currentMachine(ecid))
		if (view.mode === 'desktop') {
			await this.runner.stop()
			// Stopping can yield to a registration change or a CLI service start.
			return this.startRunner(ecid)
		} else if (view.mode === 'service' && view.canRestart)
			await this.runner.command(['daemon', 'restart', '--context', ecid])
		else if (view.mode === 'external')
			throw new Error(
				'This runner was started with `kody daemon` in a terminal. Restart it there.',
			)
		else throw new Error('The runner is not running. Start it first.')
		await this.readMachine(true)
	}
	owns(state, viewer) {
		return (
			state.owner?.username === viewer.username &&
			state.owner?.orgSlug === viewer.orgSlug
		)
	}
	async identity(viewer) {
		const identity = JSON.parse(
			await this.runner.command(['whoami', '--org', viewer.orgSlug, '--json']),
		)
		registrationIdentity(identity)
		if (
			identity.user.email.toLowerCase() !== viewer.email.toLowerCase() ||
			identity.org !== viewer.orgSlug ||
			identity.credential?.source !== 'login'
		)
			throw new Error(
				'The CLI account does not match this workspace. Sign in to this machine again with the same account.',
			)
		return identity
	}
	// With `approveSignIn`, the shell approves the CLI's authorize URL itself
	// (in the app window when its session can, else the system browser).
	// Closing that approval cancels the CLI login.
	async login(orgSlug) {
		if (!this.approveSignIn)
			return this.runner.command(['login', '--org', orgSlug])
		const controller = new AbortController()
		let approval
		try {
			await this.runner.command(['login', '--org', orgSlug, '--no-browser'], {
				signal: controller.signal,
				onOutput: (output) => {
					if (approval) return
					const url = loginAuthorizationUrl(output)
					if (!url) return
					approval = this.approveSignIn(url, controller.signal).catch(
						(error) => {
							if (!controller.signal.aborted) controller.abort(error)
						},
					)
				},
			})
		} finally {
			controller.abort(new Error('Sign-in finished.'))
			await approval
		}
	}
	// Matches the CLI's pinned workerd downloads.
	get supported() {
		return ['darwin', 'linux', 'win32'].includes(this.platform)
	}
	async changeRunnerAutomatically(change) {
		// Let the requesting poll report a failed change. A queued stop still
		// needs to apply its own settings after that failure.
		const settled = Promise.withResolvers()
		this.automaticRunnerChange = settled.promise
		try {
			await change()
		} finally {
			this.automaticRunnerChange = null
			settled.resolve()
		}
	}
	async snapshot(viewer) {
		const probe = viewer ? this.readMachine() : null
		const readId = this.machineReadId
		if (probe) await probe
		// A stop or a registration change can finish while the CLI responds.
		// Only the current probe may adjust the runner, using live settings.
		const state = this.read()
		const owns = viewer && this.owns(state, viewer)
		const machine =
			viewer && this.machineReadFor === state.ecid ? this.machine : null
		if (
			!this.busy &&
			!this.automaticRunnerChange &&
			readId === this.machineReadId &&
			// A cache hit can display an earlier result while a probe is in flight.
			(!viewer || this.machineCompletedReadId === readId)
		) {
			if (
				!owns &&
				this.runner.daemon &&
				!viewer?.backgroundAccounts?.includes(state.owner?.username)
			)
				await this.changeRunnerAutomatically(() => this.runner.stop())
			if (
				owns &&
				state.ecid &&
				this.machineReadFor === state.ecid &&
				state.enabled &&
				!this.runner.daemon &&
				// A CLI service or another daemon already runs this machine.
				!shouldAdopt(machine) &&
				!this.error &&
				this.supported
			)
				await this.changeRunnerAutomatically(() =>
					this.runner.start(state.ecid),
				)
		}
		const view = this.view(machine)
		const existing = existingRegistration(machine)
		return {
			name: owns && state.name ? state.name : this.name,
			platform: this.platform,
			supported: this.supported,
			signedIn: !!viewer,
			busy: this.busy,
			contextId: owns ? state.ecid : null,
			hasSetup: !!state.ecid,
			commandsEnabled: owns ? this.commandsEnabled : null,
			running: !!owns && view.canStop,
			runner: owns
				? { mode: view.mode, label: view.label, canRestart: view.canRestart }
				: null,
			autoUpdate:
				viewer && machine?.autoUpdate
					? machine.autoUpdate.enabled !== false
					: null,
			existingContext:
				viewer && !state.ecid && existing
					? { id: existing.ecid, name: existing.name }
					: null,
			needsVerification: !!viewer && !!state.ecid && !state.owner,
			blocked: !!viewer && !!state.ecid && !!state.owner && !owns,
			onboardingSeen:
				!!viewer && (state.onboardingSeen ?? []).includes(viewer.username),
			cliReady:
				!!viewer && this.authorized === `${viewer.username}:${viewer.orgSlug}`,
			error: owns ? this.error : null,
		}
	}
	async request(command, input) {
		if (command === 'state') return this.snapshot(await this.viewer())
		if (this.busy)
			throw new Error('Machine setup is already running. Please wait.')
		const viewer = await this.viewer()
		// A user action takes precedence over a pending probe. If a poll has
		// already begun a runner change, let it settle before acting.
		while (this.automaticRunnerChange) await this.automaticRunnerChange
		if (this.busy)
			throw new Error('Machine setup is already running. Please wait.')
		if (!viewer)
			throw new Error('Sign in to Kody before setting up this machine.')
		const state = this.read()
		if (command === 'forget') {
			this.operationActor.send({ type: 'START_OPERATION', command })
			try {
				await this.runner.stop()
				this.write({
					ecid: null,
					enabled: false,
					owner: null,
					onboardingSeen: [
						...new Set([...(state.onboardingSeen ?? []), viewer.username]),
					],
				})
				this.commandsEnabled = null
				this.authorized = null
				this.error = null
			} finally {
				this.finishOperation()
			}
			return this.snapshot(viewer)
		}
		if (state.ecid && state.owner && !this.owns(state, viewer))
			throw new Error(
				'This app manages a registration for another workspace. Switch to that account to manage it.',
			)
		if (command === 'dismiss' || command === 'complete') {
			if (command === 'complete' && (!state.ecid || !this.owns(state, viewer)))
				throw new Error('Finish registering this machine first.')
			if (command === 'complete' && !this.runner.daemon) {
				// The CLI service can stop outside the app during setup. Confirm it
				// once before persisting completion, even if a recent poll is cached.
				this.operationActor.send({ type: 'START_OPERATION', command })
				try {
					await this.readMachine(true)
					if (!this.view(this.currentMachine(state.ecid)).canStop)
						throw new Error('Start the runner before completing setup.')
				} finally {
					this.finishOperation()
				}
			}
			this.write({
				...state,
				onboardingSeen: [
					...new Set([...(state.onboardingSeen ?? []), viewer.username]),
				],
			})
			return this.snapshot(viewer)
		}
		if (
			![
				'sign-in',
				'connect',
				'start',
				'stop',
				'restart',
				'auto-update-on',
				'auto-update-off',
				'commands-status',
				'commands-on',
				'commands-off',
			].includes(command)
		)
			throw new Error('Unknown machine action.')
		if (!this.supported)
			throw new Error('Local execution is not available on this platform.')
		this.operationActor.send({ type: 'START_OPERATION', command })
		try {
			if (command.startsWith('auto-update-')) {
				await this.runner.command([
					'daemon',
					'auto-update',
					command.slice('auto-update-'.length),
					'--json',
				])
				await this.readMachine(true)
			} else if (command.startsWith('commands-')) {
				if (!state.ecid || !this.owns(state, viewer))
					throw new Error('Set up this machine first.')
				// The site polls status every 15s. Each read is a fresh CLI process that
				// unlocks the context key, so reuse a recent read instead of asking the
				// keychain on every poll. on/off always read fresh.
				const readFor = `${state.ecid}:${viewer.username}:${viewer.orgSlug}`
				if (
					command === 'commands-status' &&
					this.commandsReadFor === readFor &&
					this.commandsReadAt > Date.now() - commandsStatusMaxAgeMs
				)
					return this.snapshot(viewer)
				this.commandsReadFor = null
				if (command === 'commands-on' && !(await this.confirmCommands()))
					return this.snapshot(await this.viewer())
				const current = await this.viewer()
				if (
					current?.username !== viewer.username ||
					current.orgSlug !== viewer.orgSlug
				)
					throw new Error('The signed-in account changed. Start setup again.')
				const args = [
					'context',
					'commands',
					command.slice('commands-'.length),
					'--context',
					state.ecid,
					'--json',
				]
				if (command !== 'commands-status') await this.runner.command(args)
				const status = JSON.parse(
					await this.runner.command([
						'context',
						'commands',
						'status',
						'--context',
						state.ecid,
						'--json',
					]),
				)
				this.commandsEnabled =
					status.local?.enabled === true &&
					status.contexts?.[0]?.commands?.enabled === true
				this.commandsReadFor = readFor
				this.commandsReadAt = Date.now()
			} else if (command === 'sign-in') {
				await this.login(viewer.orgSlug)
				const current = await this.viewer()
				if (
					current?.username !== viewer.username ||
					current.orgSlug !== viewer.orgSlug
				)
					throw new Error('The signed-in account changed. Start setup again.')
				await this.identity(viewer)
				// Older shells saved a context ID without its account. Adopt it only after
				// authenticating and checking server-side ownership, never by ID alone.
				if (state.ecid && !state.owner) {
					const listed = JSON.parse(
						await this.runner.command([
							'context',
							'list',
							'--org',
							viewer.orgSlug,
							'--json',
						]),
					)
					const context = listed.contexts?.find(
						(item) => item.id === state.ecid,
					)
					if (
						context?.operator?.handle !== viewer.username ||
						context?.ownerOrg?.slug !== viewer.orgSlug ||
						context.status === 'revoked'
					)
						throw new Error(
							'The existing desktop registration does not belong to this workspace. Forget this app’s setup before registering another account.',
						)
					this.write({
						...state,
						owner: { username: viewer.username, orgSlug: viewer.orgSlug },
						name: context.name,
					})
				}
				this.authorized = `${viewer.username}:${viewer.orgSlug}`
			} else if (command === 'connect') {
				if (this.authorized !== `${viewer.username}:${viewer.orgSlug}`)
					throw new Error('Sign in to this machine before enabling execution.')
				if (
					typeof input !== 'string' ||
					!/^[a-z0-9][a-z0-9-]{0,62}$/.test(input)
				)
					throw new Error(
						'Use 1 to 63 lowercase letters, digits, or dashes for the machine name.',
					)
				await this.identity(viewer)
				let next = this.read()
				if (!next.ecid) await this.readMachine(true)
				const existing = next.ecid
					? null
					: existingRegistration(this.currentMachine(next.ecid))
				if (existing) {
					// The kody CLI already registered this machine: reuse it (after the
					// same server-side ownership check as legacy setups), never a second.
					// Permanent: stored data or clients from before this change still exist.
					const listed = JSON.parse(
						await this.runner.command([
							'context',
							'list',
							'--org',
							viewer.orgSlug,
							'--json',
						]),
					)
					const context = listed.contexts?.find(
						(item) => item.id === existing.ecid,
					)
					if (
						context?.operator?.handle !== viewer.username ||
						context?.ownerOrg?.slug !== viewer.orgSlug ||
						context.status === 'revoked'
					)
						throw new Error(
							`This machine is already registered${existing.name ? ` as ${existing.name}` : ''} with the kody CLI, for another account or a revoked context. Sign the CLI in with that account, or remove it with \`kody context delete ${existing.ecid}\`.`,
						)
					next = {
						...next,
						ecid: existing.ecid,
						name: context.name,
						owner: { username: viewer.username, orgSlug: viewer.orgSlug },
					}
					this.write(next)
				}
				if (!next.ecid) {
					const registered = JSON.parse(
						await this.runner.command([
							'context',
							'register',
							'--org',
							viewer.orgSlug,
							'--name',
							input,
							'--json',
						]),
					)
					if (!/^ec_[A-Za-z0-9_-]+$/.test(registered.ecid ?? ''))
						throw new Error('The machine could not be registered. Try again.')
					next = {
						...next,
						ecid: registered.ecid,
						name: input,
						owner: { username: viewer.username, orgSlug: viewer.orgSlug },
					}
					this.write(next)
				}
				// Persist before starting so retrying a failed chain update never creates
				// another context or loses the local key's registration.
				this.error = null
				this.write({ ...next, enabled: true })
				await this.startRunner(next.ecid)
			} else {
				if (!state.ecid || !this.owns(state, viewer))
					throw new Error('Set up this machine first.')
				this.error = null
				if (command === 'restart') await this.restartRunner(state.ecid)
				else {
					this.write({ ...state, enabled: command === 'start' })
					if (command === 'start') await this.startRunner(state.ecid)
					else await this.stopRunner(state.ecid)
				}
			}
		} finally {
			this.finishOperation()
		}
		return this.snapshot(await this.viewer())
	}
}
module.exports = { DesktopExecution, executionOperationState }
