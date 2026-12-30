const {
	app,
	BrowserWindow,
	Notification,
	powerMonitor,
	Menu,
	dialog,
	shell,
	ipcMain,
	clipboard,
	session,
	net,
	Tray,
	nativeImage,
	nativeTheme,
	globalShortcut,
	screen,
	autoUpdater,
	systemPreferences,
} = require('electron')
const { allowShellMedia, shellMediaGranted } = require('./shell-media.cjs')
// Electron's bundled undici reads `performance.markResourceTiming` when its
// fetch first loads; on linux x64 the global is sometimes not set yet.
globalThis.performance ??= require('node:perf_hooks').performance
const { DesktopPresence } = require('./presence.cjs')
const {
	attachDesktopClientHeaders,
	desktopClientHeaders,
} = require('./client-telemetry.cjs')
const { isDebInstall, startUpdates, finishQuit } = require('./updates.cjs')
const {
	architectureMismatch,
	createSwapRecord,
	nativeDownloadUrl,
} = require('./architecture.cjs')
const {
	browserLogin,
	cliLogin,
	isDesktopRecoveryPicker,
	isDesktopSessionCookie,
	readDesktopAccountCookies,
	readDesktopSessionCookie,
} = require('./browser-login.cjs')
const {
	approvalNavigation,
	approvalTarget,
	canApproveInApp,
	cliApprovalLink,
} = require('./in-app-approval.cjs')
const { supportsIntegratedTitlebar } = require('./site-capabilities.cjs')
const { attachWindowNavigation } = require('./window-navigation.cjs')
const {
	readFileSync,
	writeFileSync,
	mkdirSync,
	renameSync,
} = require('node:fs')
const { hostname } = require('node:os')
const { isAbsolute, join } = require('node:path')
const { Runner } = require('./runner.cjs')
const { DesktopExecution } = require('./execution.cjs')
const {
	createMachineMenuQueue,
	isMachinePanelOpen,
} = require('./machine-menu.cjs')
const {
	appOrigin: productionOrigin,
	browserSections,
	isBrowserAppLaunch,
	isExternalUrl,
	isNavigationUrl,
} = require('./navigation.cjs')
const {
	browsingWebActivity,
	desktopPageUrl,
	createAppLinkRouter,
	openInBrowser,
} = require('./app-links.cjs')
const {
	packageAppLinkFromArgv,
	parsePackageAppLink,
} = require('./package-app-links.cjs')
const {
	PackageAppStore,
	packageAppStorePath,
	readIconResponse,
} = require('./package-apps.cjs')
const { createPackageAppWindows } = require('./package-app-windows.cjs')
const { permissionLabels } = require('./package-app-permissions.cjs')
const {
	linuxAutostartEntry,
	startHiddenArgument,
} = require('./package-app-background.cjs')
const { createTrayIcon } = require('./tray-icon.cjs')
const { bundlePath, macHelperMarkerPath } = require('./package-app-mac.cjs')
const { createNativeHost, hostArgument } = require('./package-app-native.cjs')
const {
	requestPackageAppGrant,
	watchPackageAppAccount,
} = require('./package-app-session.cjs')
const { startPackageAppHelper } = require('./package-app-helper.cjs')
const fs = require('node:fs')
const run = require('node:util').promisify(
	require('node:child_process').execFile,
)

app.setName('Kody')
const markerPath =
	process.platform === 'darwin' &&
	app.isPackaged &&
	macHelperMarkerPath(process.execPath)
if (markerPath && fs.existsSync(markerPath)) {
	startPackageAppHelper({
		electron: require('electron'),
		executable: process.execPath,
		markerPath,
		fs,
		run,
	}).catch((error) => {
		dialog.showErrorBox('Could not start package app', error.message)
		app.exit(1)
	})
	return
}
let appOrigin = productionOrigin
const developmentUrl = process.argv
	.find((arg) => arg.startsWith('--app-url='))
	?.slice('--app-url='.length)
if (developmentUrl && !app.isPackaged) {
	const url = new URL(developmentUrl)
	if (
		!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
		!['http:', 'https:'].includes(url.protocol)
	)
		throw new Error('Development app URL must be a loopback origin.')
	appOrigin = url.origin
}
function isCurrentAppUrl(value) {
	try {
		return new URL(value).origin === appOrigin
	} catch {
		return false
	}
}
function openSitePage(value, universalLink = false) {
	if (process.platform !== 'darwin' || !isCurrentAppUrl(value)) return false
	const url = new URL(value)
	if (
		url.username ||
		url.password ||
		!browserSections.includes(url.pathname.split('/')[1])
	)
		return false
	void launchSitePage(url.href, universalLink).catch((error) =>
		dialog.showErrorBox('Could not open link', error.message),
	)
	return true
}
async function launchSitePage(url, universalLink) {
	if (!app.isReady()) await app.whenReady()
	try {
		await openInBrowser(url, {
			app,
			shell,
			allowSystemFallback: !universalLink,
		})
	} catch {
		const { response } = await dialog.showMessageBox({
			type: 'error',
			message: 'Could not open this link in your browser',
			detail: url,
			buttons: ['Copy link', 'Cancel'],
			cancelId: 1,
		})
		if (response === 0) clipboard.writeText(url)
	}
}
const windows = new Map()
let lastWindow
let windowOpening
let pendingWindows = 0
function currentWindow() {
	const focused = BrowserWindow.getFocusedWindow()
	return windows.has(focused) ? focused : lastWindow
}
function navigationFor(event) {
	const window = BrowserWindow.fromWebContents(event.sender)
	const navigation = windows.get(window)?.navigation
	return navigation?.accepts(event) ? navigation : undefined
}
ipcMain.on('kody:navigation-initial-state', (event) => {
	const window = BrowserWindow.fromWebContents(event.sender)
	const navigation = windows.get(window)?.navigation
	event.returnValue = navigation?.accepts(event)
		? {
				...navigation.snapshot(),
				...(process.platform === 'darwin' ? { browserSections } : {}),
			}
		: null
})
let architecture
function architectureState() {
	if (!architecture) return null
	return {
		platform: architecture.platform,
		arch: architecture.arch,
		native: architecture.native,
		status: updates?.architecture ?? 'manual',
		downloadUrl: nativeDownloadUrl(appOrigin, architecture),
	}
}
function architectureChanged() {
	for (const window of windows.keys())
		if (!window.isDestroyed())
			window.webContents.send('kody:architecture-state', architectureState())
}
ipcMain.on('kody:architecture-initial-state', (event) => {
	event.returnValue = navigationFor(event) ? architectureState() : null
})
ipcMain.handle('kody:architecture-download', (event) => {
	const state = navigationFor(event) ? architectureState() : null
	if (state)
		void shell
			.openExternal(state.downloadUrl)
			.catch((error) =>
				dialog.showErrorBox('Could not open link', error.message),
			)
})
ipcMain.handle('kody:navigation', (event, command) => {
	const navigation = navigationFor(event)
	if (!navigation)
		throw new Error('Navigation is only available to the main Kody document.')
	return navigation.command(command)
})
const alerts = require('./alerts.cjs').createAlerts({
	origin: appOrigin,
	Notification,
	open: showWindow,
	setBadge: (count) => app.setBadgeCount(count),
	idleSeconds: () => powerMonitor.getSystemIdleTime(),
})
ipcMain.handle('kody:alerts', (event, action, input) => {
	if (process.platform !== 'darwin' || !navigationFor(event))
		throw new Error('Alerts require a Kody window.')
	const window = BrowserWindow.fromWebContents(event.sender)
	if (action === 'badge') return alerts.badge(window, input.person, input.count)
	if (action === 'show') return alerts.show(window, input)
	throw new Error('Unknown alert action.')
})
let packageApps
let nativeHost
function installedApps() {
	if (packageApps) return packageApps
	const userData = app.getPath('userData')
	const kodySession = session.fromPartition('persist:kody')
	const store = new PackageAppStore({ path: packageAppStorePath(userData), fs })
	const macHost =
		process.platform === 'darwin' && app.isPackaged
			? bundlePath(process.execPath)
			: null
	if (macHost) {
		nativeHost = createNativeHost({
			userData,
			store,
			prepare: ({ owner, packageName }) =>
				packageApps.prepareNativeLauncher(owner, packageName),
			grant: (challenge, connected) =>
				accountWatcher.withVerifiedAccount(async (accountId) => {
					if (!connected()) throw new Error('This package app is not running.')
					return requestPackageAppGrant(
						kodySession,
						appOrigin,
						challenge,
						accountId,
					)
				}),
			rename: ({ owner, packageName }, name) =>
				packageApps.renameNativeLauncher(owner, packageName, name),
			uninstall: (record) => packageApps.uninstall(record),
			uninstallFailed: (record, error) =>
				dialog.showErrorBox(
					`Could not uninstall ${record.name}`,
					error.message,
				),
			loginChanged: () => packageApps.updateStartAtLogin(),
			failed: (error) =>
				console.warn(`Kody could not route a package app: ${error.message}`),
		})
		const accountWatcher = watchPackageAppAccount(
			kodySession,
			appOrigin,
			() => nativeHost.stopAll(),
			(error) => console.warn(error.message),
		)
	}
	packageApps = createPackageAppWindows({
		BrowserWindow,
		dialog,
		fs: fs.promises,
		store,
		nativeHost,
		preload: join(__dirname, 'package-app-preload.cjs'),
		async askPermission(installed, origin, kind) {
			const { response } = await dialog.showMessageBox({
				type: 'question',
				buttons: ['Allow', 'Don’t Allow'],
				defaultId: 0,
				cancelId: 1,
				message: `${installed.name} wants to: ${permissionLabels[kind]}`,
				detail: `${origin}\n\nKody remembers your answer on this computer. Change it any time from the App menu.`,
			})
			return response === 0
		},
		setBadge: alerts.packageBadge,
		menuChanged: () => updateMenu(),
		Tray,
		nativeImage,
		globalShortcut,
		screen,
		trayIcon(installed) {
			const icon = nativeImage.createFromPath(
				join(
					userData,
					'package-app-icons',
					`${installed.owner}.${installed.packageName}.png`,
				),
			)
			return icon.isEmpty()
				? createTrayIcon(nativeImage, nativeTheme)
				: icon.resize({ width: 18, height: 18 })
		},
		setStartAtLogin(open, { reconcile = false } = {}) {
			if (reconcile && process.platform === 'darwin' && presence.launch) return
			if (process.platform !== 'linux') {
				app.setLoginItemSettings({
					openAtLogin:
						open || (process.platform === 'darwin' && presence.launch),
					openAsHidden: true,
					args: [startHiddenArgument],
				})
				return
			}
			const configHome = isAbsolute(process.env.XDG_CONFIG_HOME ?? '')
				? process.env.XDG_CONFIG_HOME
				: join(app.getPath('home'), '.config')
			const entry = join(configHome, 'autostart', 'kody-apps.desktop')
			const failed = (error) =>
				console.warn(`Kody could not set start at login: ${error.message}`)
			if (!open)
				return void fs.promises.rm(entry, { force: true }).catch(failed)
			void fs.promises
				.mkdir(join(configHome, 'autostart'), { recursive: true })
				.then(() =>
					fs.promises.writeFile(
						entry,
						linuxAutostartEntry(process.env.APPIMAGE ?? process.execPath),
					),
				)
				.catch(failed)
		},
		kodyOrigin: appOrigin,
		allowLoopback: appOrigin !== productionOrigin,
		openBrowser: (url) =>
			openInBrowser(url, { app, shell }).catch((error) =>
				dialog.showErrorBox('Could not open link', error.message),
			),
		checkSession: async () => {
			const response = await kodySession.fetch(`${appOrigin}/session`, {
				credentials: 'include',
				redirect: 'error',
				cache: 'no-store',
				signal: AbortSignal.timeout(10_000),
			})
			if (!response.ok) return false
			const result = await response.json()
			return result.ok === true ? true : null
		},
		// No redirects: an icon URL checked against its origin stays there.
		fetchIcon: async (url) =>
			readIconResponse(
				await kodySession.fetch(url, {
					redirect: 'error',
					signal: AbortSignal.timeout(10_000),
				}),
			),
		launcherContext: {
			home: app.getPath('home'),
			appData: app.getPath('appData'),
			// XDG treats a relative data directory as unset.
			dataHome: isAbsolute(process.env.XDG_DATA_HOME ?? '')
				? process.env.XDG_DATA_HOME
				: undefined,
			systemRoot: process.env.SystemRoot ?? 'C:\\Windows',
			iconDirectory: join(userData, 'package-app-icons'),
			executable: process.env.APPIMAGE ?? process.execPath,
			io: {
				shell,
				macHost,
				run: async (file, args) => (await run(file, args)).stdout,
			},
		},
	})
	return packageApps
}
// Only the main Kody document installs apps.
ipcMain.handle('kody:package-apps', async (event, action, input) => {
	if (!navigationFor(event))
		throw new Error('Apps are only managed from the main Kody document.')
	const apps = installedApps()
	switch (action) {
		case 'install':
			await apps.install(input)
			return
		case 'list':
			return apps.list()
		case 'uninstall':
			await apps.uninstall(input ?? {})
			return
		default:
			throw new Error('Unknown apps action.')
	}
})
// Sync so the preload knows before page scripts run whether to expose the
// bridge; an async answer would let the page see it appear late or not at all.
ipcMain.on('kody:package-app-bridge', (event, origin) => {
	event.returnValue =
		packageApps?.bridgeAllowed(event.sender, event.senderFrame, origin) === true
})
ipcMain.handle('kody:package-app', (event, action, ...args) =>
	installedApps().call(event.sender, event.senderFrame, action, args),
)
/** Opens an installed app for a `kody://app/...` link; false when not installed. */
function openPackageAppLink(value) {
	const link = typeof value === 'string' ? parsePackageAppLink(value) : value
	return Boolean(link && !quitting && installedApps().openLink(link))
}
// A signed-out shell keeps the last install link and offers it after sign-in.
let pendingInstallLink = null
/** The dashboard path that offers to install a linked app, if any. */
async function installPagePath(link) {
	const result = await installedApps()
		.installPagePath(link)
		.catch((error) => {
			console.warn(
				`Kody could not check whether ${link.owner}/${link.packageName} can be installed, so the link only opens Kody: ${error.message}`,
			)
			return null
		})
	pendingInstallLink = result?.signIn ? link : null
	return result?.path
}
let loginAttempt
let loginWindow
ipcMain.handle('kody:authentication', async (event, mode, adding = false) => {
	if (!navigationFor(event))
		throw new Error('Sign-in is only available to the main Kody document.')
	const window = BrowserWindow.fromWebContents(event.sender)
	if (mode === 'cancel') {
		if (loginWindow === window) loginAttempt?.cancel()
		return
	}
	if (!['login', 'signup', 'cli'].includes(mode) || typeof adding !== 'boolean')
		throw new Error('Invalid sign-in action.')
	if (loginAttempt) return { error: 'Browser sign-in is already open.' }
	loginWindow = window
	const targetSession = window.webContents.session
	const exchange = async (data) => {
		const headers = { 'Content-Type': 'application/json' }
		const secure = new URL(appOrigin).protocol === 'https:'
		if (adding) {
			const prefix = secure ? '__Host-' : ''
			const names = new Set(
				['kody_accounts', 'kody_add_account'].map((name) => prefix + name),
			)
			const cookies = await targetSession.cookies.get({ url: appOrigin })
			headers.Cookie = cookies
				.filter(
					({ name, hostOnly, httpOnly, path }) =>
						(names.has(name) ||
							isDesktopSessionCookie(name, secure) ||
							isDesktopRecoveryPicker(name, secure)) &&
						hostOnly &&
						httpOnly &&
						path === '/',
				)
				.map(({ name, value }) => `${name}=${value}`)
				.join('; ')
		}
		const response = await fetch(`${appOrigin}/desktop/session`, {
			method: 'POST',
			redirect: 'error',
			credentials: 'omit',
			headers,
			body: JSON.stringify({
				code: data.code,
				verifier: data.verifier,
				adding,
			}),
			signal: AbortSignal.any([data.signal, AbortSignal.timeout(20_000)]),
		})
		if (response.status !== 204) throw new Error('Sign-in failed.')
		const setCookies = response.headers.getSetCookie()
		const cookies = adding
			? readDesktopAccountCookies(setCookies, appOrigin)
			: [readDesktopSessionCookie(setCookies, appOrigin)]
		// A fresh exchange sends no website cookies. Discard the previous
		// sign-in's recovery and renewal cookies when importing its replacement.
		if (!adding) {
			const existing = await targetSession.cookies.get({ url: appOrigin })
			for (const { name } of existing) {
				if (
					name !== cookies[0].name &&
					(isDesktopSessionCookie(name, secure) ||
						isDesktopRecoveryPicker(name, secure))
				)
					cookies.push({ name, maxAge: 0 })
			}
		}
		data.signal.throwIfAborted()
		for (const cookie of cookies) {
			if (cookie.maxAge === 0) {
				await targetSession.cookies.remove(appOrigin, cookie.name)
				continue
			}
			await targetSession.cookies.set({
				url: appOrigin,
				name: cookie.name,
				value: cookie.value,
				path: '/',
				httpOnly: true,
				secure: !!cookie.secure,
				sameSite: 'lax',
				expirationDate: cookie.maxAge
					? Date.now() / 1000 + cookie.maxAge
					: cookie.expires?.getTime() / 1000,
			})
		}
	}
	loginAttempt =
		mode === 'cli'
			? cliLogin({
					grant: (challenge, signal) =>
						runner.desktopGrant(appOrigin, challenge, signal),
					exchange,
				})
			: browserLogin({
					origin: appOrigin,
					mode,
					adding,
					openExternal: (url) => openInBrowser(url, { app, shell }),
					exchange,
				})
	try {
		await loginAttempt.result
		await packageApps?.refreshSession()
		const resume = pendingInstallLink
		const path = (resume && (await installPagePath(resume))) || '/account'
		if (!quitting && !window.isDestroyed()) await showApp(path, window)
		if (adding) {
			for (const other of windows.keys()) {
				if (other !== window && !other.isDestroyed()) other.webContents.reload()
			}
		}
		return {}
	} catch (error) {
		if (error.message === 'Browser sign-in canceled.') return {}
		return {
			error:
				mode === 'cli'
					? 'Could not use your CLI login. Run kody login and try again.'
					: 'Could not complete browser sign-in. Please try again.',
		}
	} finally {
		loginAttempt = null
		loginWindow = null
	}
})
// Machine setup's CLI sign-in. With a usable app session the consent page
// opens in a sandboxed app window (no desktop bridge) on that session and may
// only return to the CLI's loopback callback. A fresh sign-in, or any page
// other than consent, goes to the system browser instead.
async function approveSignIn(value, signal) {
	const target = approvalTarget(value, appOrigin)
	const kody = session.fromPartition('persist:kody')
	const browser = () => openInBrowser(value, { app, shell })
	if (
		!target ||
		!(await canApproveInApp(target, (url) =>
			kody.fetch(url, {
				credentials: 'include',
				redirect: 'error',
				cache: 'no-store',
				signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
			}),
		))
	)
		return browser()
	if (signal.aborted || quitting) return
	const parent = currentWindow()
	const window = new BrowserWindow({
		width: 560,
		height: 760,
		minWidth: 420,
		minHeight: 520,
		title: 'Approve Kody sign-in',
		icon: join(__dirname, 'assets/icon.png'),
		...(parent && !parent.isDestroyed() ? { parent, modal: true } : {}),
		backgroundColor: '#ffffff',
		webPreferences: {
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
			webviewTag: false,
			partition: 'persist:kody',
		},
	})
	window.removeMenu()
	let finished = false
	let returned = false
	await new Promise((resolve, reject) => {
		const close = () => {
			signal.removeEventListener('abort', close)
			finished = true
			if (!window.isDestroyed()) window.destroy()
			resolve()
		}
		const leave = () => {
			if (finished) return
			close()
			void browser().catch(() => {})
		}
		signal.addEventListener('abort', close, { once: true })
		const guard = (event, url) => {
			const kind = approvalNavigation(target, url)
			if (kind === 'callback') returned = true
			else if (returned) event.preventDefault()
			else if (kind === 'leave') {
				event.preventDefault()
				leave()
			}
		}
		window.webContents.on('will-navigate', guard)
		window.webContents.on('will-redirect', guard)
		window.webContents.on('will-attach-webview', (event) =>
			event.preventDefault(),
		)
		window.webContents.setWindowOpenHandler(({ url }) => {
			try {
				if (['https:', 'mailto:'].includes(new URL(url).protocol))
					void shell.openExternal(url).catch(() => {})
			} catch {}
			return { action: 'deny' }
		})
		window.on('closed', () => {
			signal.removeEventListener('abort', close)
			if (finished) return
			finished = true
			// Closing before the CLI callback cancels this sign-in.
			if (returned) resolve()
			else reject(new Error('Sign-in was canceled. Try again.'))
		})
		window.loadURL(target.url.href).catch((error) => {
			if (!finished && error.code !== 'ERR_ABORTED') leave()
		})
	})
}
let cliApprovalPending = false
function approveCliLink(value) {
	const target = cliApprovalLink(value, appOrigin)
	if (!target) return false
	if (!cliApprovalPending && !quitting) {
		cliApprovalPending = true
		void app
			.whenReady()
			.then(() => approveSignIn(target, AbortSignal.timeout(15 * 60_000)))
			.catch(() => {})
			.finally(() => {
				cliApprovalPending = false
			})
	}
	return true
}
const runner = new Runner()
let quitting = false
let updates
let restartForUpdate = false
const presence = new DesktopPresence({
	app,
	dialog,
	show: () => showApp(),
	windows: () => [...windows.keys()],
	changed: () => updateMenu(),
	loginChanged: () => installedApps().updateStartAtLogin(),
})
let state = { ecid: null, enabled: false }
function statePath() {
	return join(app.getPath('userData'), 'machine.json')
}
function saveState() {
	mkdirSync(app.getPath('userData'), { recursive: true })
	const temporary = `${statePath()}.tmp`
	writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
	renameSync(temporary, statePath())
}
function loadState() {
	try {
		const saved = JSON.parse(readFileSync(statePath(), 'utf8'))
		const ecid =
			typeof saved.ecid === 'string' && /^ec_[A-Za-z0-9_-]+$/.test(saved.ecid)
				? saved.ecid
				: null
		state = {
			ecid,
			name: typeof saved.name === 'string' ? saved.name : undefined,
			enabled: !!ecid && saved.enabled === true,
			owner:
				saved.owner &&
				typeof saved.owner.username === 'string' &&
				typeof saved.owner.orgSlug === 'string'
					? { username: saved.owner.username, orgSlug: saved.owner.orgSlug }
					: null,
			onboardingSeen: Array.isArray(saved.onboardingSeen)
				? saved.onboardingSeen.filter((value) => typeof value === 'string')
				: [],
		}
	} catch (error) {
		if (error.code !== 'ENOENT')
			throw new Error(
				`Could not read desktop machine settings: ${error.message}`,
			)
	}
}
const execution = new DesktopExecution({
	runner,
	read: () => state,
	write: (next) => {
		const registered = !!state.ecid
		state = next
		saveState()
		if (registered !== !!state.ecid && app.isReady() && !quitting) updateMenu()
	},
	hostname: hostname(),
	approveSignIn,
	confirmCommands: async () => {
		const { response } = await dialog.showMessageBox({
			type: 'warning',
			message: 'Allow Kody runs to run commands on this machine?',
			detail:
				'Runs on this machine that have the command grant (you, and anyone you explicitly share host commands with) can run any shell command as your user account, with no approval per command: install software, read and change your files, use your network. Every command is recorded in the context audit log. Turn it off here, with `kody context commands off`, or on the website.',
			buttons: ['Allow commands', 'Cancel'],
			defaultId: 1,
			cancelId: 1,
		})
		return response === 0 && !quitting
	},
	viewer: async () => {
		const response = await session
			.fromPartition('persist:kody')
			.fetch(`${appOrigin}/session?accounts`, {
				credentials: 'include',
				redirect: 'error',
				cache: 'no-store',
				signal: AbortSignal.timeout(10000),
			})
		if (!response.ok)
			throw new Error('Could not verify your Kody account. Try again.')
		const result = await response.json()
		if (!result.ok || !result.session) return null
		const person = result.session
		const personal = person.organizations?.find((org) => org.personal)
		if (!person.emailVerified || !personal) return null
		if (
			typeof person.username !== 'string' ||
			typeof person.email !== 'string' ||
			!/^[a-zA-Z0-9_-]+$/.test(personal.slug)
		)
			throw new Error('Could not verify this workspace.')
		return {
			username: person.username,
			email: person.email,
			orgSlug: personal.slug,
			backgroundAccounts: Array.isArray(result.backgroundAccounts)
				? result.backgroundAccounts
				: [],
		}
	},
})
ipcMain.handle('kody:execution', (event, command, input) => {
	if (!navigationFor(event))
		throw new Error(
			'Machine controls are only available to the main Kody document.',
		)
	if (quitting) throw new Error('Kody is quitting.')
	return execution.request(command, input)
})
const machineMenuCommands = createMachineMenuQueue()
ipcMain.handle('kody:machine-menu', (event) => {
	if (!navigationFor(event)) return null
	return machineMenuCommands.take(execution.read().ecid)
})
function machinePath() {
	const orgSlug = execution.read().owner?.orgSlug
	return orgSlug ? `/@${orgSlug}/-/execution-contexts` : '/account'
}
async function machineMenu(command) {
	const contextId = execution.read().ecid
	if (quitting || !contextId) return
	if (command === 'pause') {
		const { response } = await dialog.showMessageBox({
			type: 'question',
			message: 'Pause routing to this machine?',
			detail:
				'Kody keeps it paused until you resume it, even while this machine is offline. Chains skip it, queued runs fail, and host commands are refused. The runner stays connected.',
			buttons: ['Pause routing', 'Cancel'],
			defaultId: 1,
			cancelId: 1,
		})
		if (response !== 0 || quitting || execution.read().ecid !== contextId)
			return
	}
	machineMenuCommands.push(contextId, command)
	const path = machinePath()
	const current = currentWindow()
	// Reloading the machine panel would abandon an in-flight action or
	// status refresh before the next native command gets a turn.
	const showing =
		current &&
		!current.isDestroyed() &&
		isMachinePanelOpen(current.webContents.getURL(), appOrigin, path)
	const window = await showApp(showing ? undefined : path, current)
	window?.webContents.send('kody:machine-menu')
}
async function machineRunner(command) {
	try {
		await execution.request(command)
	} catch (error) {
		if (!quitting) dialog.showErrorBox('Kody runner', error.message)
	}
}
function updateMenu() {
	const focused = BrowserWindow.getFocusedWindow()
	const packageAppMenu = packageApps?.menuFor(focused)
	const publisherMenu = packageApps?.publisherMenuFor(focused)
	Menu.setApplicationMenu(
		Menu.buildFromTemplate([
			...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
			...(packageAppMenu ? [packageAppMenu] : []),
			...(publisherMenu ? [publisherMenu] : []),
			{
				label: 'File',
				submenu: [
					...presence.menuItems(),
					{
						label: 'New Window',
						accelerator: 'CmdOrCtrl+N',
						click: () => void newWindow(),
					},
					{ role: 'close' },
				],
			},
			...(updates
				? [
						{
							label: 'Updates',
							submenu: [
								{
									label: 'Check for updates…',
									enabled: !!updates && !quitting,
									click: () => void updates.check(),
								},
								{
									label: 'Restart to update',
									enabled: !!updates?.downloaded && !quitting,
									click: () => {
										restartForUpdate = true
										app.quit()
									},
								},
							],
						},
					]
				: app.isPackaged && isDebInstall()
					? [
							{
								label: 'Updates',
								submenu: [
									{
										label: 'Download the latest version…',
										click: () =>
											void openInBrowser(`${appOrigin}/download`, {
												app,
												shell,
											}),
									},
								],
							},
						]
					: []),
			{ role: 'editMenu' },
			{
				label: 'Navigate',
				submenu: [
					{
						label: 'Back',
						accelerator: 'CmdOrCtrl+[',
						click: () =>
							windows.get(currentWindow())?.navigation.command('back'),
					},
					{
						label: 'Forward',
						accelerator: 'CmdOrCtrl+]',
						click: () =>
							windows.get(currentWindow())?.navigation.command('forward'),
					},
					{
						label: 'Home',
						accelerator: 'CmdOrCtrl+Shift+H',
						click: () => showApp('/account'),
					},
					{
						label: 'Copy page address',
						accelerator: 'CmdOrCtrl+Shift+C',
						click: () =>
							windows.get(currentWindow())?.navigation.command('copy-address'),
					},
				],
			},
			...(state.ecid
				? [
						{
							label: 'Machine',
							submenu: [
								{
									label: 'This machine',
									click: () => void showApp(machinePath()),
								},
								{ type: 'separator' },
								{
									label: 'Pause routing in Kody…',
									click: () => void machineMenu('pause'),
								},
								{
									label: 'Resume routing in Kody',
									click: () => void machineMenu('resume'),
								},
								{ type: 'separator' },
								{
									label: 'Start runner',
									click: () => void machineRunner('start'),
								},
								{
									label: 'Stop runner',
									click: () => void machineRunner('stop'),
								},
								{
									label: 'Restart runner',
									click: () => void machineRunner('restart'),
								},
								{
									label: 'Update runner now',
									click: () => void machineMenu('update'),
								},
								{
									label: 'Show runner log',
									click: () => void machineMenu('logs'),
								},
							],
						},
					]
				: []),
			{ role: 'viewMenu' },
			{ role: 'windowMenu' },
		]),
	)
}
async function showApp(path, window = currentWindow()) {
	if (quitting) return
	if (!window || window.isDestroyed()) {
		const creating = !windowOpening
		if (creating) windowOpening = createWindow(path)
		try {
			window = await windowOpening
		} finally {
			windowOpening = null
		}
		// createWindow owns the initial navigation for all overlapping launches.
		if (creating) return window
	}
	if (!quitting && window && !window.isDestroyed()) showWindow(window, path)
	return window
}
// One policy for the shared session, set before any window opens: installed
// app windows follow their local grants, the Kody shell may write the clipboard
// and use the camera and microphone once macOS allows it (shell-media.cjs).
function configurePermissions(kodySession) {
	kodySession.setPermissionRequestHandler(
		(contents, permission, callback, details) => {
			const installed = packageApps?.permissionRequest(
				contents,
				permission,
				details,
			)
			if (installed !== undefined) {
				void Promise.resolve(installed).then(callback, () => callback(false))
				return
			}
			const isShellPage =
				isCurrentAppUrl(details.requestingUrl) &&
				isCurrentAppUrl(contents.getURL())
			if (permission === 'media') {
				// Only Kody windows, not sign-in or other modals on this session.
				const shellWindow = () =>
					!contents.isDestroyed() &&
					windows.has(BrowserWindow.fromWebContents(contents))
				void allowShellMedia({
					details,
					isShellPage: isShellPage && shellWindow(),
					stillShellPage: () =>
						shellWindow() && isCurrentAppUrl(contents.getURL()),
					systemPreferences,
				}).then(callback, () => callback(false))
				return
			}
			callback(
				permission === 'clipboard-sanitized-write' &&
					details.isMainFrame &&
					isShellPage,
			)
		},
	)
	kodySession.setPermissionCheckHandler(
		(contents, permission, origin, details) =>
			packageApps?.permissionCheck(contents, permission, origin) ??
			((permission === 'clipboard-sanitized-write' ||
				(permission === 'media' &&
					!!contents &&
					windows.has(BrowserWindow.fromWebContents(contents)) &&
					shellMediaGranted({
						mediaType: details.mediaType,
						systemPreferences,
					}))) &&
				details.isMainFrame &&
				isCurrentAppUrl(origin) &&
				!!contents &&
				isCurrentAppUrl(contents.getURL())),
	)
}
function quitWithoutWindows() {
	if (
		process.platform !== 'darwin' &&
		!presence.background &&
		!windows.size &&
		!pendingWindows &&
		!packageApps?.size
	)
		app.quit()
}
async function newWindow(path) {
	if (quitting) return
	pendingWindows++
	try {
		return await createWindow(path)
	} catch (error) {
		if (!quitting)
			dialog.showErrorBox('Could not open Kody window', error.message)
	} finally {
		pendingWindows--
		if (!quitting) quitWithoutWindows()
	}
}
function showWindow(window, path) {
	const record = windows.get(window)
	if (!record || quitting) return
	if (window.isMinimized()) window.restore()
	window.show()
	window.focus()
	const crashed = window.webContents.isCrashed()
	if (!path && !crashed && !record.failedLoadUrl) return
	const url = path
		? `${appOrigin}${path}`
		: record.failedLoadUrl ||
			window.webContents.getURL() ||
			`${appOrigin}/account`
	record.failedLoadUrl = undefined
	void window.loadURL(url).catch((error) => {
		// A newer navigation can cancel this load without failing the page.
		if (!quitting && !window.isDestroyed() && error.code !== 'ERR_ABORTED') {
			record.failedLoadUrl = url
			dialog.showErrorBox('Could not load Kody', error.message)
		}
	})
}
async function supportsBrowserLogin() {
	try {
		const response = await net.fetch(`${appOrigin}/login`, {
			method: 'HEAD',
			redirect: 'manual',
			signal: AbortSignal.timeout(5000),
		})
		return (
			response.ok &&
			response.headers.get('X-Kody-Desktop-Authentication') === '1'
		)
	} catch {
		return false
	}
}
async function createWindow(path = '/account', hidden = false) {
	const [integratedTitlebar, browserAuthentication] = await Promise.all([
		process.platform === 'darwin'
			? supportsIntegratedTitlebar(appOrigin, net.fetch)
			: false,
		supportsBrowserLogin(),
	])
	if (quitting) return
	const window = new BrowserWindow({
		width: 1280,
		height: 860,
		minWidth: 720,
		minHeight: 480,
		title: 'Kody',
		show: !hidden,
		icon: join(__dirname, 'assets/icon.png'),
		...(integratedTitlebar
			? { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 8 } }
			: {}),
		backgroundColor: '#ffffff',
		webPreferences: {
			nodeIntegration: false,
			contextIsolation: true,
			sandbox: true,
			webviewTag: false,
			partition: 'persist:kody',
			preload: join(__dirname, 'preload.cjs'),
			additionalArguments: [
				`--kody-app-origin=${appOrigin}`,
				...(browserAuthentication ? ['--kody-browser-login'] : []),
				...(process.platform === 'darwin' ? ['--kody-mac-alerts'] : []),
			],
		},
	})
	const navigation = attachWindowNavigation(window, {
		appOrigin,
		clipboard,
		openBrowser: (url) => openInBrowser(url, { app, shell }),
		integratedTitlebar,
	})
	presence.applyWindow(window)
	const record = { navigation, failedLoadUrl: undefined }
	windows.set(window, record)
	lastWindow = window
	window.on('focus', () => {
		lastWindow = window
	})
	window.webContents.on('will-attach-webview', (event) =>
		event.preventDefault(),
	)
	function external(url) {
		if (isExternalUrl(url))
			void shell
				.openExternal(url)
				.catch((error) =>
					dialog.showErrorBox('Could not open link', error.message),
				)
	}
	function guard(event, url) {
		// Hosted apps redirect to their own origin inside the sandboxed frame.
		if (event.isMainFrame === false) return
		if (openSitePage(url)) event.preventDefault()
		else if (!isCurrentAppUrl(url) && !isNavigationUrl(url)) {
			event.preventDefault()
			external(url)
		}
	}
	window.webContents.on('will-navigate', guard)
	window.webContents.on('will-redirect', guard)
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (openSitePage(url)) return { action: 'deny' }
		if (isBrowserAppLaunch(url, appOrigin)) {
			void openInBrowser(url, { app, shell }).catch((error) =>
				dialog.showErrorBox('Could not open app in browser', error.message),
			)
		} else if (isCurrentAppUrl(url))
			void newWindow(
				new URL(url).pathname + new URL(url).search + new URL(url).hash,
			)
		else external(url)
		return { action: 'deny' }
	})
	window.on('close', (event) => {
		if (
			(process.platform === 'darwin' || presence.background) &&
			!quitting &&
			windows.size === 1
		) {
			event.preventDefault()
			window.hide()
		}
	})
	window.webContents.on(
		'did-fail-load',
		(_event, errorCode, _description, url, isMainFrame) => {
			// Chromium uses -3 (ERR_ABORTED) for canceled navigation.
			if (
				isMainFrame &&
				errorCode !== -3 &&
				(isCurrentAppUrl(url) || isNavigationUrl(url))
			)
				record.failedLoadUrl = url
		},
	)
	window.webContents.on('did-finish-load', () => {
		record.failedLoadUrl = undefined
	})
	window.webContents.on(
		'did-start-navigation',
		(_event, url, inPlace, mainFrame) => {
			if (mainFrame && !inPlace) alerts.navigate(window, url)
		},
	)
	window.webContents.on('render-process-gone', () => alerts.forget(window))
	window.on('closed', () => {
		alerts.forget(window)
		windows.delete(window)
		if (lastWindow === window) lastWindow = Array.from(windows.keys()).at(-1)
		if (loginWindow === window) loginAttempt?.cancel()
	})
	if (hidden)
		void window.loadURL(appOrigin + path).catch(() => {
			if (!window.isDestroyed()) record.failedLoadUrl = appOrigin + path
		})
	else showWindow(window, path)
	return window
}
runner.on('change', () => {
	if (app.isReady() && !quitting) updateMenu()
})
runner.on('ended', () => {
	execution.error = 'The runner stopped unexpectedly. Start it again.'
})
runner.on('shutdown-error', () => {
	execution.error = 'Could not stop the runner. Quit Kody and try again.'
})

// A link opened while a startup window is still loading retargets it; later
// links get their own window so the current page keeps unfinished input.
function openAppLink(path) {
	if (quitting) return
	if (windowOpening || !windows.size) void showApp(path)
	else void newWindow(path)
}
const appLinks = createAppLinkRouter({
	origin: productionOrigin,
	open: openAppLink,
})

if (!app.requestSingleInstanceLock()) app.quit()
else {
	app.on('will-continue-activity', (event, type) => {
		if (type === browsingWebActivity) event.preventDefault()
	})
	app.on('continue-activity', (event, type, _userInfo, details) => {
		if (
			type === browsingWebActivity &&
			(openSitePage(details?.webpageURL, true) ||
				appLinks.receive(details?.webpageURL))
		)
			event.preventDefault()
	})
	let pendingPackageAppLinks = []
	// The install page gets its own window, like a universal link, so an open
	// dashboard keeps unsaved input.
	async function offerInstall(link) {
		const path = await installPagePath(link)
		if (path) openAppLink(path)
		else void showApp()
	}
	function receivePackageAppLink(value) {
		const link = parsePackageAppLink(value)
		if (!link) return false
		if (pendingPackageAppLinks) pendingPackageAppLinks.push(link)
		else if (!openPackageAppLink(link)) void offerInstall(link)
		return true
	}
	app.on('open-url', (event, url) => {
		const page = desktopPageUrl(url, productionOrigin)
		if (
			(page && appLinks.receive(page)) ||
			approveCliLink(url) ||
			receivePackageAppLink(url)
		)
			event.preventDefault()
	})
	app.on('second-instance', (_event, argv) => {
		if (process.platform === 'darwin' && argv.includes(hostArgument)) return
		if (argv.some(approveCliLink)) return
		const link = packageAppLinkFromArgv(argv)
		if (link && openPackageAppLink(link)) return
		if (link) void offerInstall(link)
		else void showApp()
	})
	app.on('activate', () => showApp())
	app.on('browser-window-focus', () => updateMenu())
	app.on('window-all-closed', quitWithoutWindows)
	app.on('before-quit', (event) => {
		loginAttempt?.cancel()
		if (quitting) return
		event.preventDefault()
		quitting = true
		updates?.stop()
		void Promise.resolve()
			.then(() => nativeHost?.close())
			.catch((error) =>
				console.warn(`Could not stop package apps: ${error.message}`),
			)
			.then(() =>
				finishQuit({ runner, updates, app, restart: restartForUpdate }),
			)
			.catch((error) => {
				dialog.showErrorBox('Could not quit Kody', error.message)
				app.exit(1)
			})
	})
	app
		.whenReady()
		.then(async () => {
			if (process.platform === 'darwin')
				app.dock.setIcon(join(__dirname, 'assets/icon.png'))
			architecture = architectureMismatch({
				translated: app.runningUnderARM64Translation,
			})
			const swapRecord = createSwapRecord(
				join(app.getPath('userData'), 'architecture-swap.json'),
			)
			if (!architecture) swapRecord.clear()
			updates = startUpdates({
				app,
				updater: require('electron-updater').autoUpdater,
				nativeUpdater: autoUpdater,
				dialog,
				changed: updateMenu,
				architecture: architecture && {
					mismatch: architecture,
					record: swapRecord,
				},
				architectureChanged,
			})
			const appSession = session.fromPartition('persist:kody')
			attachDesktopClientHeaders(
				appSession,
				appOrigin,
				desktopClientHeaders(app.getVersion(), app.getPath('userData')),
			)
			configurePermissions(appSession)
			loadState()
			installedApps()
			void nativeHost
				?.start()
				.catch((error) =>
					console.warn(
						`Could not start the package app broker: ${error.message}`,
					),
				)
			void packageApps.migrateLaunchers()
			presence.start()
			updateMenu()
			if (process.platform !== 'darwin') app.setAsDefaultProtocolClient('kody')
			process.argv.some(approveCliLink)
			const argvLink = packageAppLinkFromArgv(process.argv)
			const launchApps = [
				...(argvLink ? [argvLink] : []),
				...pendingPackageAppLinks,
			]
			pendingPackageAppLinks = null
			// A launcher opens just its app window, not the dashboard.
			const openedApps = launchApps.filter((link) => openPackageAppLink(link))
			const notInstalled = launchApps.find((link) => !openedApps.includes(link))
			// A login start opens granted apps hidden, without the dashboard.
			const atLogin =
				process.argv.includes(startHiddenArgument) ||
				(process.platform === 'darwin' &&
					app.getLoginItemSettings().wasOpenedAtLogin)
			// A package login grant alone must not start the signed-in dashboard.
			const background = installedApps().startBackground({ atLogin })
			if (atLogin) await background
			else
				background.catch((error) =>
					console.warn(
						`Kody could not restore menu-bar apps: ${error.message}`,
					),
				)
			const [launchLink, ...moreLinks] = appLinks.start()
			const brokerOnly = !!nativeHost && process.argv.includes(hostArgument)
			if ((!openedApps.length && !atLogin && !brokerOnly) || launchLink)
				await showApp(
					launchLink ??
						(notInstalled ? await installPagePath(notInstalled) : undefined),
				)
			else if (atLogin && presence.launch && !brokerOnly)
				await createWindow('/account', true)
			for (const path of moreLinks) void newWindow(path)
			await presence.onboard()
			if (!quitting) void execution.request('state').catch(() => {})
		})
		.catch((error) => {
			dialog.showErrorBox('Could not start Kody', error.message)
			app.quit()
		})
}
