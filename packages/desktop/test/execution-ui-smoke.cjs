const assert = require('node:assert/strict')
const { build } = require('esbuild')
const { mkdirSync, readFileSync } = require('node:fs')
const { chromium, expect } = require('@playwright/test')
const { resolve } = require('node:path')

// Browser-level component test. Native actions and server functions are fixtures;
// controller and authenticated server mutation tests cover those boundaries.
async function smoke() {
	const root = resolve(__dirname, '../../..')
	mkdirSync(resolve(root, 'artifacts'), { recursive: true })
	const bundled = await build({
		stdin: {
			contents: `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {DesktopExecutionProvider} from './packages/worker/start/components/desktop-execution.tsx';
import {DesktopMachinePanel} from './packages/worker/start/components/desktop-machine-panel.tsx';
const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
window.refreshFixture = () => client.invalidateQueries();
const root = createRoot(document.getElementById('root'));
let panelKey = 0;
window.remountPanel = () => root.render(<QueryClientProvider client={client}><DesktopExecutionProvider actorKey="jane" username="jane" orgSlug="jane" pathname="/@jane"><DesktopMachinePanel key={++panelKey} orgSlug={window.fixture.panelOrg ?? null}/></DesktopExecutionProvider></QueryClientProvider>);
window.remountPanel();
`,
			resolveDir: root,
			loader: 'tsx',
		},
		bundle: true,
		write: false,
		format: 'iife',
		platform: 'browser',
		jsx: 'automatic',
		define: {
			'process.env.NODE_ENV': '"production"',
			'import.meta.env.BASE_URL': '"/"',
		},
		plugins: [
			{
				name: 'machine-boundary-fixtures',
				setup(build) {
					build.onResolve(
						{ filter: /^@tanstack\/react-(start|router)$/ },
						(args) => ({ path: args.path, namespace: 'fixture' }),
					)
					build.onResolve({ filter: /^#start\/server\// }, (args) => ({
						path: args.path,
						namespace: 'fixture',
					}))
					build.onResolve({ filter: /onboarding-query\.ts$/ }, () => ({
						path: 'onboarding',
						namespace: 'fixture',
					}))
					build.onResolve({ filter: /^#universal\// }, (args) => ({
						path: resolve(
							root,
							'packages/worker/universal',
							args.path.slice('#universal/'.length),
						),
					}))
					build.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
						contents:
							args.path === '@tanstack/react-start'
								? 'export const useServerFn = fn => fn;'
								: args.path === '@tanstack/react-router'
									? 'export const useRouter = () => ({invalidate: async()=>{}}); export const createLink = (Component) => Component; export const useRouterState = ({ select }) => select({ location: { pathname: "/@jane", search: "", hash: "" } });'
									: args.path === 'onboarding'
										? 'export const onboardingQuery = () => ({queryKey:["onboarding"],queryFn:async()=>({payload:{needsOnboarding:window.fixture.needsOnboarding}})});'
										: args.path.endsWith('experiment-opt-in')
											? 'export const setExperiment = async()=>{};'
											: 'export const loadExecutionContextsPage = async(input)=>{window.fixture.loads.push(input.data.orgSlug); if(!input.data.contextId && window.fixture.holdSetup) await new Promise(resolve => { window.fixture.releaseSetup = resolve }); if(input.data.contextId && window.fixture.holdStatus) await new Promise(resolve => { window.fixture.releaseStatus = resolve }); if(input.data.contextId && window.fixture.failStatus) throw new Error("status unavailable"); const setup=window.fixture.setup; return {payload:{...setup,selected:setup.contexts.find((context)=>context.id===input.data.contextId)??null}}}; export const runExecutionContextDaemonAction = async(input)=>{window.fixture.daemonActions.push(input.data.action); if (window.fixture.holdDaemon) await new Promise(resolve => { window.fixture.releaseDaemon = resolve }); return {ok:true,message:null,lines:input.data.action==="logs"?["runner ready"]:null}}; export const putDesktopExecutionFirst = async(input)=>{window.fixture.puts.push(input.data); if(window.fixture.failChain){window.fixture.failChain=false;throw new Error("Your chain changed. Try again.")}};',
					}))
				},
			},
		],
	})
	const browser = await chromium.launch({ headless: true })
	try {
		const page = await browser.newPage({
			viewport: { width: 1000, height: 800 },
		})
		const errors = []
		page.on('pageerror', (error) => errors.push(error.message))
		const styles = readFileSync(
			resolve(root, 'packages/worker/public/styles.css'),
			'utf8',
		)
		async function prepareFixture(
			native,
			needsOnboarding = false,
			full = false,
			existing = false,
			teamOrg = null,
			teamHasRegistration = true,
		) {
			await page.goto('about:blank')
			await page.setContent('<div id="root"></div>')
			await page.addStyleTag({ content: styles })
			await page.evaluate(
				({
					native,
					needsOnboarding,
					full,
					existing,
					teamOrg,
					teamHasRegistration,
				}) => {
					const state = {
						name: 'my-mac',
						platform: 'darwin',
						supported: true,
						signedIn: true,
						busy: false,
						hasSetup: false,
						commandsEnabled: null,
						contextId: null,
						running: false,
						needsVerification: false,
						blocked: false,
						onboardingSeen: false,
						cliReady: false,
						error: null,
						runner: null,
						autoUpdate: true,
						existingContext: existing
							? { id: 'ec_old', name: 'old-laptop' }
							: null,
					}
					window.fixture = {
						needsOnboarding,
						state,
						puts: [],
						loads: [],
						daemonActions: [],
						logins: 0,
						registers: 0,
						starts: 0,
						completions: 0,
						setup: {
							enabled: true,
							orgSlug: 'jane',
							personalOrg: true,
							contexts: [],
							chain: {
								entries: full
									? [
											{ kind: 'context', id: 'ec_one' },
											{ kind: 'context', id: 'ec_two' },
											{ kind: 'context', id: 'ec_three' },
											{ kind: 'context', id: 'ec_four' },
											{ kind: 'context', id: 'ec_five' },
											{ kind: 'context', id: 'ec_six' },
											{ kind: 'context', id: 'ec_seven' },
											{ kind: 'context', id: 'ec_eight' },
											{ kind: 'cloud' },
										]
									: [{ kind: 'cloud' }],
								strict: false,
							},
						},
					}
					if (teamOrg) {
						// Team-page setup is opened from This machine (not the personal
						// first-run auto-wizard), so mark onboarding seen either way.
						state.onboardingSeen = true
						if (teamHasRegistration) {
							Object.assign(state, {
								contextId: 'ec_mac',
								hasSetup: true,
								running: true,
							})
						}
						window.fixture.panelOrg = teamOrg
						Object.assign(window.fixture.setup, {
							orgSlug: teamOrg,
							personalOrg: false,
							chain: {
								entries: teamHasRegistration
									? [{ kind: 'context', id: 'ec_build' }, { kind: 'cloud' }]
									: [{ kind: 'cloud' }],
								strict: false,
							},
						})
					}
					if (native)
						window.kodyDesktop = {
							execution: {
								getState: async () => ({ ...state }),
								takeMenuCommand: async () => {
									const command = window.fixture.menuCommands?.shift() ?? null
									if (command && window.fixture.holdMenu)
										await new Promise((resolve) => {
											window.fixture.releaseMenu = resolve
										})
									return command
								},
								onMenuCommand: (callback) => {
									window.fixture.notifyMenu = callback
									return () => {
										window.fixture.notifyMenu = null
									}
								},
								commandsStatus: async () => {
									state.commandsEnabled ??= false
									return { ...state }
								},
								enableCommands: async () => {
									state.commandsEnabled = true
									return { ...state }
								},
								disableCommands: async () => {
									state.commandsEnabled = false
									return { ...state }
								},
								signIn: async () => {
									window.fixture.logins++
									state.cliReady = true
									return { ...state }
								},
								connect: async (name) => {
									if (state.existingContext) {
										Object.assign(state, {
											name: state.existingContext.name,
											contextId: state.existingContext.id,
											existingContext: null,
											hasSetup: true,
											running: true,
											runner: {
												mode: 'service',
												label:
													'Runner running: CLI service (launchd), kody 3.17.0',
												canRestart: true,
											},
										})
										return { ...state }
									}
									if (!state.contextId) window.fixture.registers++
									Object.assign(state, {
										name,
										contextId: 'ec_mac',
										hasSetup: true,
										running: true,
									})
									return { ...state }
								},
								restart: async () => {
									window.fixture.restarts = (window.fixture.restarts ?? 0) + 1
									return { ...state }
								},
								enableAutoUpdate: async () => {
									state.autoUpdate = true
									return { ...state }
								},
								disableAutoUpdate: async () => {
									state.autoUpdate = false
									return { ...state }
								},
								start: async () => {
									window.fixture.starts++
									state.running = true
									return { ...state }
								},
								stop: async () => {
									state.running = false
									return { ...state }
								},
								dismissOnboarding: async () => {
									state.onboardingSeen = true
									return { ...state }
								},
								completeOnboarding: async () => {
									window.fixture.completions++
									if (window.fixture.stopAtCompletion) state.running = false
									state.onboardingSeen = true
									return { ...state }
								},
								forgetSetup: async () => {
									Object.assign(state, {
										contextId: null,
										hasSetup: false,
										running: false,
										onboardingSeen: true,
										cliReady: false,
									})
									return { ...state }
								},
							},
						}
				},
				{
					native,
					needsOnboarding,
					full,
					existing,
					teamOrg,
					teamHasRegistration,
				},
			)
		}
		function renderFixture() {
			return page.addScriptTag({ content: bundled.outputFiles[0].text })
		}
		async function mount(...args) {
			await prepareFixture(...args)
			await renderFixture()
		}
		// Set the registered state before the first query can open the onboarding wizard.
		async function mountForResume({
			running,
			inChain,
			teamOrg = null,
			onboardingSeen = true,
		}) {
			await prepareFixture(true, false, false, false, teamOrg)
			await page.evaluate(
				({ running, inChain, onboardingSeen }) => {
					Object.assign(window.fixture.state, {
						contextId: 'ec_mac',
						hasSetup: true,
						running,
						onboardingSeen,
					})
					if (!window.fixture.panelOrg) window.fixture.state.cliReady = true
					if (inChain)
						window.fixture.setup.chain.entries = [
							{ kind: 'context', id: 'ec_mac' },
							{ kind: 'cloud' },
						]
				},
				{ running, inChain, onboardingSeen },
			)
			await renderFixture()
		}
		const stage = (id) =>
			page.getByTestId('desktop-setup-stages').locator(`[data-stage="${id}"]`)
		await mount(false)
		await expect(
			page.getByRole('region', { name: 'This machine' }),
		).toHaveCount(0)
		await mount(true, true)
		await expect(
			page.getByRole('button', { name: 'Set up this machine', exact: true }),
		).toBeVisible()
		await expect(page.getByRole('dialog')).not.toBeVisible()
		await page.evaluate(async () => {
			window.fixture.needsOnboarding = false
			await window.refreshFixture()
		})
		await expect(page.getByRole('dialog')).toBeVisible()
		await page.getByRole('button', { name: 'Not now', exact: true }).click()
		await expect(page.getByRole('dialog')).not.toBeVisible()
		await page.evaluate(() => window.refreshFixture())
		await expect(page.getByRole('dialog')).not.toBeVisible()
		await page
			.getByRole('button', { name: 'Set up this machine', exact: true })
			.click()
		await expect(stage('sign-in')).toHaveAttribute('data-status', 'current')
		await expect(stage('register')).toHaveAttribute('data-status', 'upcoming')
		await expect(stage('runner')).toHaveAttribute('data-status', 'upcoming')
		await expect(stage('attach')).toHaveCount(0)
		for (const colorScheme of ['light', 'dark']) {
			await page.emulateMedia({ colorScheme })
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-setup-stage-overview-${colorScheme}.png`,
				),
			})
		}
		await page.emulateMedia({ colorScheme: 'light' })
		await page
			.getByRole('button', { name: 'Continue in browser', exact: true })
			.click()
		await expect(page.getByLabel('Machine name')).toHaveValue('my-mac')
		await expect(stage('sign-in')).toHaveAttribute('data-status', 'complete')
		await expect(stage('register')).toHaveAttribute('data-status', 'current')
		await expect(stage('attach')).toHaveCount(0)
		for (const colorScheme of ['light', 'dark']) {
			await page.emulateMedia({ colorScheme })
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-setup-stage-register-${colorScheme}.png`,
				),
			})
		}
		await page.emulateMedia({ colorScheme: 'light' })
		await page.screenshot({
			path: resolve(root, 'artifacts/desktop-machine-wizard.png'),
		})
		await page
			.getByRole('button', { name: 'Register this device', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toBeVisible()
		for (const colorScheme of ['light', 'dark']) {
			await page.emulateMedia({ colorScheme })
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-setup-stage-done-${colorScheme}.png`,
				),
			})
		}
		await page.emulateMedia({ colorScheme: 'light' })
		assert.deepEqual(await page.evaluate(() => window.fixture.puts), [
			{ orgSlug: 'jane', username: 'jane', contextId: 'ec_mac' },
		])
		await page.getByRole('button', { name: 'Done', exact: true }).click()
		const machinePanel = page.getByRole('region', { name: 'This machine' })
		await expect(
			machinePanel.getByRole('heading', { name: 'my-mac This machine' }),
		).toBeVisible()
		const hostCommands = machinePanel.getByRole('switch', {
			name: 'Host commands',
		})
		await expect(machinePanel).toContainText(
			'Let packages run commands directly on this Mac.',
		)
		await expect(hostCommands).toHaveAttribute('aria-checked', 'false')
		await hostCommands.click()
		await expect(hostCommands).toHaveAttribute('aria-checked', 'true')
		await hostCommands.click()
		await expect(hostCommands).toHaveAttribute('aria-checked', 'false')
		await machinePanel
			.getByRole('button', { name: 'Pause', exact: true })
			.click()
		await expect(
			machinePanel.getByRole('button', { name: 'Resume', exact: true }),
		).toBeVisible()
		const moreActions = machinePanel.getByRole('button', {
			name: 'More actions for this machine',
		})
		const forgetSetup = page.getByRole('menuitem', {
			name: 'Forget this machine…',
			exact: true,
		})
		const forgetDialog = page.getByRole('dialog', {
			name: 'Forget desktop setup?',
			exact: true,
		})
		await moreActions.click()
		await forgetSetup.click()
		await expect(forgetDialog).toBeVisible()
		await forgetDialog
			.getByRole('button', { name: 'Cancel', exact: true })
			.click()
		await expect(forgetDialog).toHaveCount(0)
		assert.equal(await page.evaluate(() => window.fixture.state.hasSetup), true)
		await moreActions.click()
		await forgetSetup.click()
		await expect(forgetDialog).toBeVisible()
		await forgetDialog
			.getByRole('button', { name: 'Forget desktop setup', exact: true })
			.click()
		await expect(
			page.getByRole('button', { name: 'Set up this machine', exact: true }),
		).toBeVisible()
		await mount(true, false, true)
		await page
			.getByRole('button', { name: 'Continue in browser', exact: true })
			.click()
		await expect(
			page.getByRole('button', { name: 'Register this device', exact: true }),
		).toBeDisabled()
		await page
			.getByLabel('Your chain is full. Replace an entry')
			.selectOption('ec_two')
		await page.evaluate(() => {
			window.fixture.failChain = true
		})
		await page
			.getByRole('button', { name: 'Register this device', exact: true })
			.click()
		await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
			'Your chain changed',
		)
		await page
			.getByLabel('Your chain is full. Replace an entry')
			.selectOption('ec_two')
		// Registration already succeeded; retry only updates the chain.
		await page
			.getByRole('button', { name: 'Enable this machine', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toBeVisible()
		assert.equal(await page.evaluate(() => window.fixture.registers), 1)
		assert.equal(
			await page.evaluate(() => window.fixture.puts[0].replaceContextId),
			'ec_two',
		)
		await mount(true, false, true)
		await page
			.getByRole('button', { name: 'Continue in browser', exact: true })
			.click()
		await page
			.getByLabel('Your chain is full. Replace an entry')
			.selectOption('ec_two')
		await page.getByRole('button', { name: 'Not now', exact: true }).click()
		await page.evaluate(() => {
			window.fixture.setup.chain.entries = [{ kind: 'cloud' }]
		})
		await page
			.getByRole('region')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await page
			.getByRole('button', { name: 'Register this device', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toBeVisible()
		assert.equal(
			await page.evaluate(() => 'replaceContextId' in window.fixture.puts[0]),
			false,
		)
		// The kody CLI already registered this machine and runs it as a service.
		await mount(true, false, false, true)
		await page
			.getByRole('button', { name: 'Continue in browser', exact: true })
			.click()
		await expect(page.getByRole('dialog')).toContainText(
			'already registered this machine as old-laptop',
		)
		await expect(page.getByLabel('Machine name')).toHaveCount(0)
		for (const colorScheme of ['light', 'dark']) {
			await page.emulateMedia({ colorScheme })
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-machine-existing-registration-${colorScheme}.png`,
				),
			})
		}
		await page
			.getByRole('dialog')
			.getByRole('button', {
				name: 'Use this machine’s existing registration',
				exact: true,
			})
			.click()
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toBeVisible()
		assert.equal(await page.evaluate(() => window.fixture.registers), 0)
		assert.equal(
			await page.evaluate(() => window.fixture.puts[0].contextId),
			'ec_old',
		)
		await page.getByRole('button', { name: 'Done', exact: true }).click()
		const servicePanel = page.getByRole('region', { name: 'This machine' })
		const machineStatus = servicePanel.getByTestId('desktop-machine-status')
		await expect(machineStatus).toHaveText('Running · shared with the kody CLI')
		await expect(machineStatus).toHaveAttribute(
			'title',
			/CLI service \(launchd\), kody 3\.17\.0/,
		)
		await expect(
			servicePanel.getByTestId('desktop-machine-runner-note'),
		).toHaveText(
			"Runs as a background service installed by kody daemon install. This app controls it, so there's only one runner per machine.",
		)
		await servicePanel
			.getByRole('button', { name: 'Restart', exact: true })
			.click()
		await expect
			.poll(() => page.evaluate(() => window.fixture.restarts))
			.toBe(1)
		await expect(servicePanel).toContainText('Automatic runner updates are on.')
		// The approved card: routing toggle, update link, and overflow menu appear
		// once Kody reports this machine's registration.
		await page.evaluate(async () => {
			window.fixture.setup.contexts = [
				{
					id: 'ec_old',
					name: 'old-laptop',
					status: 'online',
					paused: null,
					canPause: true,
					canResume: true,
					canControlDaemon: true,
					canReadDaemonLogs: true,
					client: {
						version: '3.17.0',
						outdated: false,
						latestVersion: '3.17.0',
					},
				},
			]
			window.fixture.state.commandsEnabled = true
			await window.refreshFixture()
		})
		const acceptExecutes = servicePanel.getByRole('switch', {
			name: 'Accept new executes',
		})
		await expect(acceptExecutes).toHaveAttribute('aria-checked', 'true')
		await expect(servicePanel).toContainText(
			'Turn off to stop routing work here without stopping the runner.',
		)
		await expect(servicePanel).toContainText('Runner is up to date.')
		await expect(
			servicePanel.getByTestId('desktop-machine-update-now'),
		).toHaveCount(0)
		const serviceMore = servicePanel.getByRole('button', {
			name: 'More actions for this machine',
		})
		await expect(
			servicePanel.getByRole('switch', { name: 'Host commands' }),
		).toHaveAttribute('aria-checked', 'true')
		await expect(
			servicePanel.getByRole('button', { name: 'Pause', exact: true }),
		).toBeEnabled()
		const settled = (locator) =>
			locator.evaluate((element) =>
				Promise.all(
					element
						.getAnimations({ subtree: true })
						.map((animation) => animation.finished),
				),
			)
		for (const colorScheme of ['light', 'dark']) {
			await page.emulateMedia({ colorScheme })
			await settled(servicePanel)
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-machine-card-closed-${colorScheme}.png`,
				),
			})
			await serviceMore.click()
			await expect(page.getByRole('menu')).toBeVisible()
			await expect(
				page.getByRole('menuitem', { name: 'Update runner now' }),
			).toHaveCount(0)
			await settled(page.getByRole('menu'))
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-machine-card-menu-${colorScheme}.png`,
				),
			})
			await page.keyboard.press('Escape')
			await expect(page.getByRole('menu')).toHaveCount(0)
		}
		await page.emulateMedia({ colorScheme: 'light' })
		await page.evaluate(async () => {
			const [context] = window.fixture.setup.contexts
			window.fixture.setup.contexts = [
				{
					...context,
					client: {
						...context.client,
						latestVersion: '3.18.0',
						outdated: true,
					},
				},
			]
			await window.refreshFixture()
		})
		await expect(servicePanel).toContainText('Outdated: 3.18.0 is out.')
		await serviceMore.click()
		await expect(page.getByRole('menuitem').last()).toBeVisible()
		assert.deepEqual(await page.getByRole('menuitem').allTextContents(), [
			'Show runner log',
			'Update runner now',
			'Manage setup',
			'Forget this machine…',
		])
		await page.getByRole('menuitem', { name: 'Show runner log' }).click()
		await expect(servicePanel.getByTestId('desktop-machine-log')).toHaveText(
			'runner ready',
		)
		await servicePanel.getByRole('button', { name: 'Update now' }).click()
		await acceptExecutes.click()
		await expect
			.poll(() => page.evaluate(() => window.fixture.daemonActions))
			.toEqual(['logs', 'update', 'pause'])
		await expect(
			servicePanel.getByRole('button', { name: 'Pause', exact: true }),
		).toBeVisible()
		// A native menu event can arrive while a panel action still owns
		// the machine. Resume must wait until the pending pause settles.
		await page.evaluate(() => {
			window.fixture.holdDaemon = true
		})
		await acceptExecutes.click()
		await expect
			.poll(() => page.evaluate(() => !!window.fixture.releaseDaemon))
			.toBe(true)
		await page.evaluate(async () => {
			// Both requests can predate the first notification, as on app startup.
			window.fixture.menuCommands = ['resume', 'logs']
			window.fixture.notifyMenu?.()
			await new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			)
		})
		assert.deepEqual(
			await page.evaluate(() => window.fixture.daemonActions.slice(3)),
			['pause'],
		)
		// Until the panel can handle a command, leave it in the main process
		// so a navigation cannot discard it with the old document.
		assert.deepEqual(await page.evaluate(() => window.fixture.menuCommands), [
			'resume',
			'logs',
		])
		await page.evaluate(() => {
			window.fixture.holdDaemon = false
			window.fixture.holdStatus = true
			window.fixture.releaseDaemon()
		})
		await expect
			.poll(() => page.evaluate(() => !!window.fixture.releaseStatus))
			.toBe(true)
		// A successful response alone does not settle what the control should show.
		await expect(acceptExecutes).toBeDisabled()
		assert.deepEqual(
			await page.evaluate(() => window.fixture.daemonActions.slice(3)),
			['pause'],
		)
		await page.evaluate(() => {
			window.fixture.holdStatus = false
			window.fixture.failStatus = true
			window.fixture.releaseStatus()
		})
		await expect(servicePanel).toContainText(
			'Could not refresh machine status.',
		)
		await expect(acceptExecutes).toHaveCount(0)
		assert.deepEqual(
			await page.evaluate(() => window.fixture.daemonActions.slice(3)),
			['pause'],
		)
		await page.evaluate(async () => {
			window.fixture.failStatus = false
			await window.refreshFixture()
		})
		await expect
			.poll(() => page.evaluate(() => window.fixture.daemonActions.slice(3)))
			.toEqual(['pause', 'resume', 'logs'])
		await expect(acceptExecutes).toBeEnabled()
		// A route remount after the native shift but before the IPC reply
		// should still dispatch the claimed command once on the new panel.
		await expect
			.poll(() => page.evaluate(() => !!window.fixture.notifyMenu))
			.toBe(true)
		await page.evaluate(() => {
			window.fixture.holdMenu = true
			window.fixture.menuCommands = ['resume']
			window.fixture.notifyMenu()
		})
		await expect
			.poll(() => page.evaluate(() => !!window.fixture.releaseMenu))
			.toBe(true)
		await page.evaluate(() => {
			window.fixture.oldListener = window.fixture.notifyMenu
			window.remountPanel()
		})
		await expect
			.poll(() =>
				page.evaluate(
					() =>
						!!window.fixture.notifyMenu &&
						window.fixture.notifyMenu !== window.fixture.oldListener,
				),
			)
			.toBe(true)
		await page.evaluate(() => {
			window.fixture.holdMenu = false
			window.fixture.releaseMenu()
		})
		await expect
			.poll(() => page.evaluate(() => window.fixture.daemonActions.slice(6)))
			.toEqual(['resume'])
		await expect(acceptExecutes).toBeEnabled()
		// A failed npm lookup leaves latestVersion null: never claim up to date.
		await page.evaluate(async () => {
			const [context] = window.fixture.setup.contexts
			window.fixture.setup.contexts = [
				{
					...context,
					client: { ...context.client, latestVersion: null, outdated: false },
				},
			]
			await window.refreshFixture()
		})
		await expect(servicePanel).toContainText("Couldn't check for updates.")
		await expect(servicePanel).not.toContainText('Runner is up to date.')
		await expect(
			servicePanel.getByTestId('desktop-machine-update-now'),
		).toHaveCount(0)
		// Forget while a log refresh is pending, then reattach the very same
		// registration. Neither the displayed log nor the late reply belongs here.
		const runnerLog = servicePanel.getByTestId('desktop-machine-log')
		await serviceMore.click()
		await page.getByRole('menuitem', { name: 'Show runner log' }).click()
		await expect(runnerLog).toHaveText('runner ready')
		await expect(acceptExecutes).toBeEnabled()
		await page.evaluate(() => {
			window.fixture.holdDaemon = true
			window.fixture.releaseDaemon = null
		})
		await serviceMore.click()
		await page.getByRole('menuitem', { name: 'Refresh runner log' }).click()
		await expect
			.poll(() => page.evaluate(() => !!window.fixture.releaseDaemon))
			.toBe(true)
		await serviceMore.click()
		await forgetSetup.click()
		await forgetDialog
			.getByRole('button', { name: 'Forget desktop setup', exact: true })
			.click()
		await expect(acceptExecutes).toHaveCount(0)
		await expect(runnerLog).toHaveCount(0)
		await page.evaluate(async () => {
			Object.assign(window.fixture.state, {
				contextId: 'ec_old',
				hasSetup: true,
				running: true,
			})
			await window.refreshFixture()
		})
		await expect(acceptExecutes).toBeDisabled()
		await page.evaluate(() => {
			window.fixture.holdDaemon = false
			window.fixture.releaseDaemon()
		})
		await expect(acceptExecutes).toBeEnabled()
		await expect(runnerLog).toHaveCount(0)
		await page.evaluate(async () => {
			window.fixture.setup.contexts = []
			await window.refreshFixture()
		})
		const autoUpdates = servicePanel.getByRole('switch', {
			name: 'Automatic updates',
		})
		await autoUpdates.click()
		await expect(autoUpdates).toHaveAttribute('aria-checked', 'false')
		await expect(servicePanel).toContainText(
			'Automatic runner updates are off.',
		)
		// Manage setup on a team org page attaches the personal registration
		// there and leaves this app's personal setup as it is.
		await mount(true, false, false, false, 'acme')
		await page
			.getByRole('button', { name: 'More actions for this machine' })
			.click()
		await page
			.getByRole('menuitem', { name: 'Manage setup', exact: true })
			.click()
		await expect(stage('sign-in')).toHaveAttribute('data-status', 'complete')
		await expect(stage('register')).toHaveAttribute('data-status', 'complete')
		await expect(stage('attach')).toHaveAttribute('data-status', 'current')
		await expect(stage('runner')).toHaveAttribute('data-status', 'upcoming')
		await page
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'Make available to @acme' }),
		).toBeVisible()
		await expect(stage('attach')).toHaveAttribute('data-status', 'current')
		await expect(page.getByLabel('Machine name')).toHaveCount(0)
		await expect(page.getByRole('dialog')).toContainText(
			'keeps its personal setup',
		)
		for (const colorScheme of ['light', 'dark']) {
			await page.emulateMedia({ colorScheme })
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-setup-stage-attach-${colorScheme}.png`,
				),
			})
			await page.screenshot({
				path: resolve(
					root,
					`artifacts/desktop-machine-attach-org-${colorScheme}.png`,
				),
			})
		}
		await page.emulateMedia({ colorScheme: 'light' })
		await page
			.getByRole('button', { name: 'Make available to @acme', exact: true })
			.click()
		await expect(
			page.getByRole('heading', {
				name: 'This machine is ready in @acme',
				exact: true,
			}),
		).toBeVisible()
		await expect(page.getByRole('dialog')).toContainText(
			'first in your execution chain in @acme',
		)
		assert.deepEqual(
			await page.evaluate(() => ({
				puts: window.fixture.puts,
				setupLoads: window.fixture.loads.filter((org) => org !== 'jane'),
				logins: window.fixture.logins,
				registers: window.fixture.registers,
				state: window.fixture.state.contextId,
			})),
			{
				puts: [
					{
						orgSlug: 'jane',
						username: 'jane',
						contextId: 'ec_mac',
						targetOrgSlug: 'acme',
					},
				],
				setupLoads: ['acme'],
				logins: 0,
				registers: 0,
				state: 'ec_mac',
			},
		)
		// First-time setup from a team page keeps the team destination through
		// personal registration, then attach — success only after @acme.
		await mount(true, false, false, false, 'acme', false)
		await page
			.getByRole('button', { name: 'Set up this machine', exact: true })
			.click()
		await expect(stage('sign-in')).toHaveAttribute('data-status', 'current')
		await expect(stage('attach')).toHaveAttribute('data-status', 'upcoming')
		await page
			.getByRole('button', { name: 'Continue in browser', exact: true })
			.click()
		await expect(stage('sign-in')).toHaveAttribute('data-status', 'complete')
		await expect(stage('register')).toHaveAttribute('data-status', 'current')
		await expect(stage('attach')).toHaveAttribute('data-status', 'upcoming')
		await page
			.getByRole('button', { name: 'Register this device', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'Make available to @acme' }),
		).toBeVisible()
		await expect(stage('attach')).toHaveAttribute('data-status', 'current')
		await page
			.getByRole('button', { name: 'Make available to @acme', exact: true })
			.click()
		await expect(
			page.getByRole('heading', {
				name: 'This machine is ready in @acme',
				exact: true,
			}),
		).toBeVisible()
		assert.deepEqual(await page.evaluate(() => window.fixture.puts.at(-1)), {
			orgSlug: 'jane',
			username: 'jane',
			contextId: 'ec_mac',
			targetOrgSlug: 'acme',
		})
		assert.equal(await page.evaluate(() => window.fixture.registers), 1)
		// Registered + running but missing from the personal chain must not skip
		// putFirst on resume (failed chain put / dismissed wizard).
		await mountForResume({ running: true, inChain: false })
		await page
			.getByRole('button', { name: 'More actions for this machine' })
			.click()
		await page
			.getByRole('menuitem', { name: 'Manage setup', exact: true })
			.click()
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'Register this device personally' }),
		).toBeVisible()
		await expect(stage('register')).toHaveAttribute('data-status', 'current')
		await expect(stage('attach')).toHaveCount(0)
		await page
			.getByRole('button', { name: 'Enable this machine', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toBeVisible()
		assert.deepEqual(await page.evaluate(() => window.fixture.puts), [
			{ orgSlug: 'jane', username: 'jane', contextId: 'ec_mac' },
		])
		// The chain write survived an interruption before the desktop app
		// recorded completion. Resume should finish just that final step.
		await mountForResume({
			running: true,
			inChain: true,
			onboardingSeen: false,
		})
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toBeVisible()
		await page.getByRole('button', { name: 'Done', exact: true }).click()
		await page.evaluate(async () => {
			window.fixture.state.autoUpdate = false
			await window.refreshFixture()
		})
		await expect(page.getByRole('dialog')).not.toBeVisible()
		assert.deepEqual(
			await page.evaluate(() => {
				const { state, completions, registers, starts, puts } = window.fixture
				return {
					seen: state.onboardingSeen,
					completions,
					registers,
					starts,
					puts,
				}
			}),
			{ seen: true, completions: 1, registers: 0, starts: 0, puts: [] },
		)
		// Stopping from the native menu while the chain loads must leave
		// onboarding resumable, even if the previous snapshot was running.
		await mountForResume({
			running: true,
			inChain: true,
			onboardingSeen: false,
		})
		await page.evaluate(() => {
			window.fixture.holdSetup = true
		})
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await expect
			.poll(() => page.evaluate(() => !!window.fixture.releaseSetup))
			.toBe(true)
		await page.evaluate(() => {
			window.fixture.state.running = false
			window.fixture.holdSetup = false
			window.fixture.releaseSetup()
		})
		await expect(stage('runner')).toHaveAttribute('data-status', 'current')
		assert.deepEqual(
			await page.evaluate(() => [
				window.fixture.completions,
				window.fixture.state.onboardingSeen,
			]),
			[0, false],
		)
		// A shell may also return a stopped runner in its completion reply.
		await mountForResume({
			running: true,
			inChain: true,
			onboardingSeen: false,
		})
		await page.evaluate(() => {
			window.fixture.stopAtCompletion = true
		})
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
			'The runner is not connected yet.',
		)
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toHaveCount(0)
		// Registered + in chain but runner down must start before success.
		await mountForResume({ running: false, inChain: true })
		await page
			.getByRole('button', { name: 'More actions for this machine' })
			.click()
		await page
			.getByRole('menuitem', { name: 'Manage setup', exact: true })
			.click()
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await expect(stage('register')).toHaveAttribute('data-status', 'complete')
		await expect(stage('runner')).toHaveAttribute('data-status', 'current')
		await expect(stage('attach')).toHaveCount(0)
		await page
			.getByRole('button', { name: 'Enable this machine', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'This machine is ready', exact: true }),
		).toBeVisible()
		assert.equal(await page.evaluate(() => window.fixture.starts), 1)
		// Team machine already in chain with runner down: start, then done
		// without forcing another attach step.
		await mountForResume({ running: false, inChain: true, teamOrg: 'acme' })
		await page
			.getByRole('button', { name: 'More actions for this machine' })
			.click()
		await page
			.getByRole('menuitem', { name: 'Manage setup', exact: true })
			.click()
		await page
			.getByRole('dialog')
			.getByRole('button', { name: 'Resume setup', exact: true })
			.click()
		await expect(
			page.getByRole('heading', { name: 'Register this device personally' }),
		).toBeVisible()
		await expect(stage('register')).toHaveAttribute('data-status', 'complete')
		await expect(stage('attach')).toHaveAttribute('data-status', 'complete')
		await expect(stage('runner')).toHaveAttribute('data-status', 'current')
		await page.getByRole('button', { name: 'Continue', exact: true }).click()
		await expect(
			page.getByRole('heading', {
				name: 'This machine is ready in @acme',
				exact: true,
			}),
		).toBeVisible()
		assert.equal(await page.evaluate(() => window.fixture.starts), 1)
		assert.deepEqual(await page.evaluate(() => window.fixture.puts), [])
		assert.deepEqual(errors, [])
		console.log(
			'Desktop UI: browser hidden, onboarding order, skip/reopen, staged setup, chain replacement/retry, pause, forget, existing-registration adoption, service restart, auto-update toggle, team-org attach, team-first enrollment, and resume chain/runner fixes passed.',
		)
	} finally {
		await browser.close()
	}
}
smoke().catch((error) => {
	console.error(error)
	process.exitCode = 1
})
