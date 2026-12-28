const { join } = require('node:path')
const { packageAppKey } = require('./package-app-links.cjs')
const {
	fallbackName,
	packageIdentifierName,
	packageWindowOptions,
	parseDesktopSettings,
	readWebManifestName,
} = require('./package-app-settings.cjs')
const {
	launcherIdentity,
	launcherName,
	launcherPlan,
	launcherStatus,
	removeLauncher,
	replaceLauncher,
} = require('./package-app-launchers.cjs')
const { macHelperCurrent } = require('./package-app-mac.cjs')
const {
	handoffDestination,
	installedNavigation,
	packageAppUrl,
	parseInstallRequest,
} = require('./package-apps.cjs')
const {
	createPermissionGate,
	permissionKinds,
	permissionLabels,
	permissionState,
} = require('./package-app-permissions.cjs')
const {
	maxShortcuts,
	popoverBounds,
	popoverSize,
	validAccelerator,
} = require('./package-app-background.cjs')

const unavailableStatuses = new Set([401, 403, 404, 410])
const maxExtraWindows = 8
const supportedPermissions = new Set(permissionKinds)
const launcherVersion = 1

/** An in-app path from page input: one leading slash, no scheme or host. */
function appPath(value) {
	if (typeof value !== 'string' || value.length > 2048) return null
	if (!value.startsWith('/') || value.startsWith('//')) return null
	if (/[\\\s]/.test(value)) return null
	return value
}

/**
 * Installed package apps: one sandboxed window per app on the app's hosted
 * origin, sharing the Kody session so the Open app handoff signs it in.
 * The app preload exposes `window.kodyDesktopApp` only to the main frame on
 * the app's origin when signed in, and every call is checked
 * again here against the sending frame.
 */
const unavailableDetail = {
	signIn:
		'Sign in to Kody to open this app, then retry. Or uninstall it from this computer.',
	gone: 'The publisher took this app down or you no longer have access. Retry, or uninstall it from this computer.',
	offline:
		'Kody could not reach this app. Check your connection and retry, or uninstall it from this computer.',
}

function createPackageAppWindows(deps) {
	const {
		BrowserWindow,
		dialog,
		store,
		kodyOrigin,
		allowLoopback,
		openBrowser,
		launcherContext,
		fetchIcon,
		checkSession,
		fs,
		platform = process.platform,
		partition = 'persist:kody',
		preload,
		askPermission,
		setBadge = () => {},
		menuChanged = () => {},
		Tray,
		nativeImage,
		globalShortcut,
		screen,
		trayIcon = () => null,
		setStartAtLogin = () => {},
		nativeHost,
		remoteUninstall,
		remoteRename,
	} = deps
	const windows = new Map()
	const extras = new Map()
	const records = new Map()
	let cachedSession
	let sessionGeneration = 0
	let pendingSession
	const badges = new Map()
	const trays = new Map()
	const shortcuts = new Map()
	const gate = createPermissionGate({ store, ask: askPermission })
	const resolvingNames = new Set()
	const launcherIo = { ...launcherContext.io, fs }
	let launcherQueue = Promise.resolve()

	function serializeLauncher(task) {
		const result = launcherQueue.then(task)
		launcherQueue = result.catch(() => {})
		return result
	}

	function planFor(app, fileName = app.launcherFileName) {
		return launcherPlan({ ...launcherContext, platform, app, fileName })
	}

	async function reconcileLauncher(
		app,
		previous,
		{ refreshIcon = false } = {},
	) {
		const iconPrevious = previous && planFor(previous)
		const owned =
			iconPrevious &&
			(await launcherStatus(iconPrevious, launcherIo)) === 'owned'
				? iconPrevious
				: null
		const base = launcherName(app.name)
		const retained =
			previous?.name === app.name ? previous.launcherFileName : undefined
		let fileName = retained ?? base
		let plan = planFor(app, fileName)
		for (
			let index = 1;
			(await launcherStatus(plan, launcherIo)) === 'foreign';
			index++
		) {
			if (plan.kind === 'linux-desktop-entry' || index > 100)
				throw new Error('Could not find an unused launcher path.')
			const label =
				index === 1 ? ` (${app.owner} ${app.packageName})` : ` (${index})`
			const suffix = label.length < 52 ? label : ` (${index})`
			fileName = `${base.slice(0, 64 - suffix.length)}${suffix}`
			plan = planFor(app, fileName)
		}
		let moved = owned && owned.path !== plan.path
		if (moved && (await launcherStatus(plan, launcherIo)) === 'owned') {
			const [before, after] = await Promise.all([
				fs.lstat(owned.path),
				fs.lstat(plan.path),
			])
			moved = before.dev !== after.dev || before.ino !== after.ino
		}
		const icon = refreshIcon || !owned ? await launcherIcon(app) : null
		await replaceLauncher(plan, owned, {
			...launcherIo,
			icon,
			tempPath: join(
				launcherContext.iconDirectory,
				`${app.owner}.${app.packageName}.png`,
			),
		})
		if (moved && (await launcherStatus(owned, launcherIo)) === 'owned') {
			if (launcherIo.macHost) await removeLauncher(owned, launcherIo)
			else await fs.rm(owned.path, { recursive: true, force: true })
		}
		return { launcherVersion, launcherFileName: fileName }
	}

	function migrateLaunchers() {
		return serializeLauncher(async () => {
			for (const app of store.list()) {
				if (
					app.launcherVersion === launcherVersion &&
					(!launcherIo.macHost ||
						(await macHelperCurrent(planFor(app), launcherIo)))
				)
					continue
				const needsName = packageIdentifierName(app.name, app.packageName)
				const migrated = needsName
					? {
							...app,
							name: fallbackName(app.packageName),
							nameFromWebManifest: true,
						}
					: app
				try {
					const launcher = await reconcileLauncher(migrated, app)
					store.put({
						owner: app.owner,
						packageName: app.packageName,
						name: migrated.name,
						nameFromWebManifest: migrated.nameFromWebManifest,
						...launcher,
					})
				} catch (error) {
					console.warn(
						`Kody could not migrate a package app launcher: ${error.message}`,
					)
				}
			}
		})
	}

	function prepareNativeLauncher(owner, packageName) {
		return serializeLauncher(async () => {
			const current = store.get(owner, packageName)
			if (!current) throw new Error('This package app is not installed.')
			if (!(await macHelperCurrent(planFor(current), launcherIo)))
				store.put({
					owner,
					packageName,
					...(await reconcileLauncher(current, current)),
				})
			return planFor(store.get(owner, packageName)).path
		})
	}

	function renameNativeLauncher(owner, packageName, name) {
		return serializeLauncher(async () => {
			const current = store.get(owner, packageName)
			if (!current?.nameFromWebManifest) return current
			const renamed = { ...current, name, nameFromWebManifest: false }
			const launcher =
				name === current.name ? {} : await reconcileLauncher(renamed, current)
			return store.put({
				owner,
				packageName,
				name,
				nameFromWebManifest: false,
				...launcher,
			})
		})
	}

	function install(request) {
		return serializeLauncher(() => installApp(request))
	}

	async function installApp(request) {
		const { declaredMenuBar, ...app } = parseInstallRequest(request, {
			kodyOrigin,
			allowLoopback,
		})
		if (!(await checkSession()))
			throw new Error('Sign in to install package apps.')
		const launcher = await reconcileLauncher(
			app,
			store.get(app.owner, app.packageName),
			{ refreshIcon: true },
		)
		const saved = store.put({
			...app,
			nameFromWebManifest: app.nameFromWebManifest === true,
			...launcher,
		})
		if (nativeHost) {
			if (declaredMenuBar === null && saved.menuBar?.declared) removeTray(saved)
			nativeHost.route(store.get(saved.owner, saved.packageName), {
				path: '/',
				declaredMenuBar,
				install: {
					...app,
					nameFromWebManifest: saved.nameFromWebManifest,
					...launcher,
				},
			})
		} else {
			open(saved, '/')
			if (declaredMenuBar)
				void offerMenuBar(saved, declaredMenuBar).catch((error) => {
					console.warn(`Kody could not add the menu-bar item: ${error.message}`)
				})
			// null: the publisher declares no menu bar. Missing: the page could not
			// read the manifest, so keep what is there.
			else if (declaredMenuBar === null && saved.menuBar?.declared)
				removeTray(saved)
		}
		return {
			owner: saved.owner,
			packageName: saved.packageName,
			name: saved.name,
		}
	}

	/**
	 * The `kody.app.desktop.icon` the app serves, else the package icon.
	 * Permanent: a private app's own icon needs its app session, which only
	 * exists after the Open app handoff, so the package icon stays the fallback.
	 */
	async function launcherIcon(app) {
		for (const url of [app.installIconUrl, app.iconUrl]) {
			if (!url) continue
			try {
				return await fetchIcon(url)
			} catch (error) {
				// The launcher still opens the app, with the default icon.
				console.warn(`Kody could not download the app icon: ${error.message}`)
			}
		}
		return null
	}

	/**
	 * A declared `kody.app.desktop.menuBar` asks for the menu bar permission
	 * once, then adds or updates the item unless the app set its own with
	 * `menuBar.set`.
	 */
	async function offerMenuBar(app, declared) {
		const origin = app.appOrigin
		if ((await gate.request(app, origin, 'menuBar')) !== 'granted') return
		const current = store.get(app.owner, app.packageName)
		if (!current || (current.menuBar && !current.menuBar.declared)) return
		const menuBar = {
			...declared,
			declared: true,
			origin,
			appOrigin: current.appOrigin,
		}
		store.put({ ...store.get(app.owner, app.packageName), menuBar })
		showTray(store.get(app.owner, app.packageName))
	}

	function uninstall(app) {
		if (remoteUninstall) return remoteUninstall()
		return serializeLauncher(() => uninstallApp(app))
	}

	async function uninstallApp({ owner, packageName }) {
		const app = store.get(String(owner), String(packageName))
		if (!app) return
		if (nativeHost) await nativeHost.stopApp(app)
		const key = packageAppKey(app.owner, app.packageName)
		windows.get(key)?.destroy()
		for (const extra of extras.get(key) ?? []) extra.destroy()
		if (badges.delete(key)) totalBadge()
		removeTray(app)
		unregisterShortcuts(key)
		const plan = planFor(app)
		if ((await launcherStatus(plan, launcherIo)) === 'owned')
			await removeLauncher(plan, launcherIo)
		if (nativeHost) await nativeHost.removeProfile(app)
		store.remove(app.owner, app.packageName)
		updateStartAtLogin()
	}

	function list() {
		return store
			.list()
			.map(({ owner, packageName, name }) => ({ owner, packageName, name }))
	}

	/** Opens an installed app for `kody://app/...`; false when not installed. */
	function openLink(link, { hidden = false } = {}) {
		const app = store.get(link.owner, link.packageName)
		if (!app) return false
		if (nativeHost) nativeHost.route(app, { path: link.path, hidden })
		else open(app, link.path, { hidden })
		return true
	}

	/**
	 * Where a link for an app that is not installed goes: `{ path }` to the
	 * package page that offers to install it, `{ signIn: true }` when signed
	 * out, or null if the app is already installed or the session check fails.
	 * Checks the session fresh, so an earlier signed-out answer is never reused.
	 */
	async function installPagePath(link) {
		if (store.get(link.owner, link.packageName)) return null
		const signedIn = await checkAndCacheSession()
		if (signedIn === null) return { signIn: true }
		if (!signedIn) return null
		// `leaf@app` is a named app: the package page is the leaf's, and `app`
		// says which Install dialog to open.
		const [leaf, appId] = link.packageName.split('@')
		return {
			path: `/@${link.owner}/${leaf}?install=desktop${appId ? `&app=${appId}` : ''}`,
		}
	}

	const sessionMaxAge = 60_000
	function checkAndCacheSession() {
		const generation = ++sessionGeneration
		function cache(signedIn) {
			if (generation !== sessionGeneration) return
			cachedSession = { signedIn: signedIn === true, at: Date.now() }
			pendingSession = undefined
		}
		pendingSession = checkSession().then(
			(signedIn) => {
				cache(signedIn)
				return signedIn
			},
			(error) => {
				cache(false)
				throw error
			},
		)
		return pendingSession
	}

	async function refreshSession() {
		return (await checkAndCacheSession().catch(() => false)) === true
	}
	function hasFreshSession() {
		return (
			cachedSession != null && Date.now() - cachedSession.at < sessionMaxAge
		)
	}
	async function hasCurrentSession() {
		if (!hasFreshSession())
			await (pendingSession ?? checkAndCacheSession()).catch(() => false)
		return hasFreshSession() && cachedSession.signedIn
	}

	function open(app, path, { navigate = false, hidden = false } = {}) {
		const key = packageAppKey(app.owner, app.packageName)
		const existing = windows.get(key)
		if (existing && !existing.isDestroyed()) {
			if (hidden) return existing
			if (existing.isMinimized()) existing.restore()
			existing.show()
			existing.focus()
			if (path && (navigate || path !== '/'))
				void existing.loadURL(packageAppUrl(app, path))
			return existing
		}
		const window = createWindow(
			app,
			hidden ? { window: { show: false } } : null,
		)
		windows.set(key, window)
		window.on('closed', () => {
			if (windows.get(key) === window) windows.delete(key)
		})
		load(app, window, path)
		return window
	}

	function load(app, window, path) {
		void refreshSession()
			.then(() => {
				if (!window.isDestroyed())
					return window.loadURL(packageAppUrl(app, path))
			})
			.catch(() => {})
	}

	function openExtra(app, path, options) {
		const key = packageAppKey(app.owner, app.packageName)
		const set = extras.get(key) ?? new Set()
		if (set.size >= maxExtraWindows)
			throw new Error(`An app can open up to ${maxExtraWindows} extra windows.`)
		const size = (value, min, max) =>
			Number.isFinite(value) ? Math.min(Math.max(value, min), max) : undefined
		const window = createWindow(app, {
			size: {
				width: size(options?.width, 240, 2400) ?? 640,
				height: size(options?.height, 200, 1600) ?? 480,
			},
		})
		set.add(window)
		extras.set(key, set)
		window.on('closed', () => set.delete(window))
		void window.loadURL(packageAppUrl(app, path)).catch(() => {})
	}

	async function resolveWebManifestName(app, contents, origin) {
		const key = packageAppKey(app.owner, app.packageName)
		if (
			resolvingNames.has(key) ||
			!store.get(app.owner, app.packageName)?.nameFromWebManifest
		)
			return
		resolvingNames.add(key)
		try {
			const name = await readWebManifestName(contents, origin)
			if (
				!name ||
				contents.isDestroyed() ||
				frameOrigin(contents.getURL()) !== origin
			)
				return
			if (remoteRename) {
				await remoteRename(name)
				return
			}
			await serializeLauncher(async () => {
				const current = store.get(app.owner, app.packageName)
				if (
					!current?.nameFromWebManifest ||
					current.appOrigin !== app.appOrigin
				)
					return
				const renamed = { ...current, name, nameFromWebManifest: false }
				const launcher =
					name === current.name ? {} : await reconcileLauncher(renamed, current)
				store.put({
					owner: current.owner,
					packageName: current.packageName,
					name,
					nameFromWebManifest: false,
					...launcher,
				})
				menuChanged()
			})
		} catch {
			// This optional fallback must not get in the way of opening the app.
		} finally {
			resolvingNames.delete(key)
		}
	}

	function createWindow(app, extra) {
		const windowOptions =
			extra?.window?.frame === false
				? {
						width: 1100,
						height: 760,
						...extra.size,
						backgroundColor: '#ffffff',
					}
				: packageWindowOptions(app, extra, screen, platform)
		const window = new BrowserWindow({
			...windowOptions,
			title: app.name,
			show: true,
			...extra?.window,
			webPreferences: {
				nodeIntegration: false,
				contextIsolation: true,
				sandbox: true,
				webviewTag: false,
				partition,
				...(preload ? { preload } : {}),
			},
		})
		if (platform === 'win32')
			window.setAppDetails({
				appId: launcherIdentity(app.owner, app.packageName),
			})
		const contents = window.webContents
		const origins = [app.appOrigin]
		let lastHop = null
		const contentsId = contents.id
		records.set(contentsId, { app, window, origins })
		window.on('closed', () => records.delete(contentsId))
		function guard(event, url) {
			const kind = installedNavigation(app, url, kodyOrigin, origins)
			if (kind === 'stay') {
				lastHop = url
				return
			}
			event.preventDefault()
			if (kind === 'browser') void openBrowser(url)
			if (kind === 'unavailable') void unavailable('gone')
		}
		contents.on('did-start-navigation', (event) => {
			if (!event.isMainFrame) return
			lastHop = event.url
			// The handoff may sign the user in.
			if (frameOrigin(event.url) === kodyOrigin) void refreshSession()
		})
		contents.on('did-navigate', () => {
			if (window.isFocused?.()) menuChanged()
		})
		if (!extra?.size)
			contents.on('did-finish-load', () => {
				const origin = frameOrigin(contents.getURL())
				if (origins.includes(origin))
					void resolveWebManifestName(app, contents, origin)
			})
		contents.on('will-navigate', guard)
		contents.on('will-redirect', (event, url) => {
			const destination = handoffDestination(app, lastHop, url, {
				kodyOrigin,
				allowLoopback,
			})
			if (destination && !origins.includes(destination))
				origins.push(destination)
			guard(event, url)
		})
		contents.on('will-attach-webview', (event) => event.preventDefault())
		contents.setWindowOpenHandler(({ url }) => {
			const kind = installedNavigation(app, url, kodyOrigin, origins)
			if (kind === 'stay' || kind === 'browser') void openBrowser(url)
			return { action: 'deny' }
		})
		contents.on('page-title-updated', (event, title) => {
			event.preventDefault()
			const name = store.get(app.owner, app.packageName)?.name ?? app.name
			window.setTitle(title ? `${title} - ${name}` : name)
		})
		let prompting = false
		async function unavailable(reason) {
			if (prompting || window.isDestroyed()) return
			prompting = true
			const { response } = await dialog.showMessageBox(window, {
				type: 'warning',
				buttons: ['Retry', 'Uninstall', 'Close'],
				defaultId: 0,
				cancelId: 2,
				message: `${app.name} is unavailable`,
				detail: unavailableDetail[reason],
			})
			prompting = false
			if (window.isDestroyed()) return
			if (response === 0) load(app, window, '/')
			else if (response === 1) await uninstall(app)
			else window.close()
		}
		contents.on('did-navigate', (_event, url, status) => {
			if (!unavailableStatuses.has(status)) return
			const origin = new URL(url).origin
			if (origins.includes(origin) || origin === kodyOrigin)
				void unavailable(status === 401 ? 'signIn' : 'gone')
		})
		contents.on(
			'did-fail-load',
			(_event, errorCode, _description, _url, isMainFrame) => {
				// -3 is a canceled navigation, not a failure.
				if (isMainFrame && errorCode !== -3) void unavailable('offline')
			},
		)
		window.on('close', () => {
			if (extra?.size) return
			if (!window.isMinimized() && !window.isFullScreen())
				store.setBounds(app.owner, app.packageName, window.getNormalBounds())
		})
		return window
	}

	function recordFor(contents) {
		const record = contents && records.get(contents.id)
		if (!record || record.window.isDestroyed()) return null
		return record
	}

	function frameOrigin(url) {
		try {
			return new URL(url).origin
		} catch {
			return null
		}
	}

	/** Sync check from the app preload: main frame and app origin. */
	function bridgeAllowed(contents, frame, origin) {
		const record = recordFor(contents)
		return Boolean(
			record &&
			frame &&
			!frame.parent &&
			frame.origin === origin &&
			record.origins.includes(origin),
		)
	}

	function totalBadge() {
		let total = 0
		for (const count of badges.values()) total += count
		setBadge(total)
	}

	async function call(contents, frame, action, args) {
		const record = recordFor(contents)
		if (!record || !bridgeAllowed(contents, frame, frame?.origin))
			throw new Error('Desktop features are only available in installed apps.')
		const { window } = record
		if (!(await hasCurrentSession()))
			throw new Error('Desktop features are only available in installed apps.')
		const app = store.get(record.app.owner, record.app.packageName)
		if (!app) throw new Error('This app is not installed.')
		const origin = frame.origin
		const granted = (kind) => permissionState(app, origin, kind) === 'granted'
		const [first, second] = args
		switch (action) {
			case 'permission-query':
				if (!supportedPermissions.has(first)) return 'unavailable'
				return permissionState(app, origin, first)
			case 'permission-request':
				if (!supportedPermissions.has(first)) return 'unavailable'
				return gate.request(app, origin, first)
			case 'badge': {
				if (!granted('notifications')) return
				const count = Number.isInteger(first) && first > 0 ? first : 0
				badges.set(packageAppKey(app.owner, app.packageName), count)
				totalBadge()
				return
			}
			case 'window-show':
				window.show()
				return
			case 'window-hide':
				window.hide()
				return
			case 'window-focus':
				if (window.isMinimized()) window.restore()
				window.show()
				window.focus()
				return
			case 'window-floating':
				if (!granted('floating')) return
				window.setAlwaysOnTop(first === true, 'floating')
				return
			case 'window-open': {
				const path = appPath(first)
				if (!path) throw new Error('Open a path inside this app.')
				openExtra(app, path, second)
				return
			}
			case 'menu-bar-set': {
				if (!granted('menuBar')) return
				const path = appPath(first)
				if (!path) throw new Error('Open a path inside this app.')
				const menuBar = {
					path,
					origin,
					appOrigin: app.appOrigin,
					tooltip: typeof second === 'string' ? second.slice(0, 120) : null,
				}
				store.put({ ...app, menuBar })
				showTray(store.get(app.owner, app.packageName))
				return
			}
			case 'menu-bar-remove':
				if (store.get(app.owner, app.packageName)?.menuBar?.origin === origin)
					removeTray(app)
				return
			case 'menu-bar-size': {
				const popover = trays.get(
					packageAppKey(app.owner, app.packageName),
				)?.popover
				if (popover !== window) return
				const { width, height } = popoverSize(first)
				popover.setSize(width, height)
				if (popover.isVisible())
					placePopover(trays.get(packageAppKey(app.owner, app.packageName)))
				return
			}
			case 'shortcut-register': {
				if (!granted('shortcuts')) return false
				const accelerator = validAccelerator(first)
				if (!accelerator) throw new Error('Use a modifier and one key.')
				const key = packageAppKey(app.owner, app.packageName)
				const set = shortcuts.get(key) ?? new Map()
				if (set.get(accelerator) === origin) return true
				if (set.has(accelerator)) return false
				if (set.size >= maxShortcuts)
					throw new Error(
						`An app can register up to ${maxShortcuts} shortcuts.`,
					)
				const ok = globalShortcut.register(accelerator, () =>
					pressShortcut(app, accelerator),
				)
				if (ok) {
					set.set(accelerator, origin)
					shortcuts.set(key, set)
				}
				return ok
			}
			case 'shortcut-unregister': {
				const set = shortcuts.get(packageAppKey(app.owner, app.packageName))
				if (set?.get(first) === origin) {
					set.delete(first)
					globalShortcut.unregister(first)
				}
				return
			}
			case 'start-at-login': {
				if (!granted('startAtLogin')) return
				store.put({
					...app,
					startAtLogin:
						first === true ? { origin, appOrigin: app.appOrigin } : null,
				})
				updateStartAtLogin()
				return
			}
			case 'open-path': {
				const path = appPath(first)
				if (!path) return
				open(app, path, { navigate: true })
				return
			}
			default:
				throw new Error('Unknown desktop action.')
		}
	}

	function pressShortcut(app, accelerator) {
		const key = packageAppKey(app.owner, app.packageName)
		const existing = windows.get(key)
		const window = existing ?? open(app, '/')
		const send = () => {
			if (!window.isDestroyed())
				window.webContents.send('kody:package-app-shortcut', accelerator)
		}
		// A reopened window starts loading only after the session check.
		if (!existing || window.webContents.isLoading())
			window.webContents.once('did-finish-load', send)
		else send()
	}

	function unregisterShortcuts(key) {
		for (const accelerator of shortcuts.get(key)?.keys() ?? [])
			globalShortcut.unregister(accelerator)
		shortcuts.delete(key)
	}

	/** A menu-bar icon whose click toggles a popover on the app's menu-bar page. */
	function showTray(app) {
		const key = packageAppKey(app.owner, app.packageName)
		const { menuBar } = app
		if (!stillGranted(app, menuBar, 'menuBar')) return
		let entry = trays.get(key)
		if (!entry) {
			const icon = trayIcon(app)
			const tray = new Tray(icon ?? nativeImage.createEmpty())
			entry = { tray, popover: null }
			trays.set(key, entry)
			tray.on('click', () => togglePopover(key))
		}
		entry.tray.setToolTip(menuBar.tooltip || app.name)
		const moved =
			entry.path !== undefined &&
			(entry.path !== menuBar.path || entry.app.appOrigin !== app.appOrigin)
		entry.path = menuBar.path
		entry.app = app
		if (moved && entry.popover && !entry.popover.isDestroyed())
			void entry.popover
				.loadURL(packageAppUrl(app, menuBar.path))
				.catch(() => {})
	}

	function togglePopover(key) {
		const entry = trays.get(key)
		if (!entry) return
		if (!entry.popover || entry.popover.isDestroyed()) {
			const popover = createWindow(entry.app, {
				size: popoverSize(null),
				window: {
					show: false,
					frame: false,
					resizable: false,
					movable: false,
					minimizable: false,
					maximizable: false,
					fullscreenable: false,
					skipTaskbar: true,
					alwaysOnTop: true,
					minWidth: 200,
					minHeight: 120,
				},
			})
			// Clicking the tray blurs the popover first; that click should close it.
			popover.on('blur', () => {
				entry.hiddenAt = Date.now()
				popover.hide()
			})
			entry.popover = popover
			void popover.loadURL(packageAppUrl(entry.app, entry.path)).catch(() => {})
		}
		const popover = entry.popover
		if (popover.isVisible() || Date.now() - (entry.hiddenAt ?? 0) < 250) {
			popover.hide()
			return
		}
		// Linux trays report empty bounds; the click point is the best anchor.
		// Remove when: Electron reports tray bounds on Linux.
		const reported = entry.tray.getBounds()
		entry.anchor = reported.width
			? reported
			: { ...screen.getCursorScreenPoint(), width: 0, height: 0 }
		placePopover(entry)
		popover.show()
		popover.focus()
	}

	function placePopover(entry) {
		const { anchor } = entry
		const { workArea } = screen.getDisplayMatching(anchor)
		const [width, height] = entry.popover.getSize()
		entry.popover.setBounds(popoverBounds(anchor, { width, height }, workArea))
	}

	function removeTray(app) {
		const key = packageAppKey(app.owner, app.packageName)
		const entry = trays.get(key)
		if (entry) {
			entry.popover?.destroy()
			entry.tray.destroy()
			trays.delete(key)
		}
		if (store.get(app.owner, app.packageName)?.menuBar)
			store.put({ ...store.get(app.owner, app.packageName), menuBar: null })
	}

	// A saved background setting counts only for the origin that asked for it,
	// and only while the package is still hosted where it was then.
	function stillGranted(app, setting, kind) {
		return Boolean(
			setting?.origin &&
			setting.appOrigin === app.appOrigin &&
			permissionState(app, setting.origin, kind) === 'granted',
		)
	}

	function wantsStartAtLogin() {
		return store
			.list()
			.some((app) => stillGranted(app, app.startAtLogin, 'startAtLogin'))
	}

	function updateStartAtLogin() {
		setStartAtLogin(wantsStartAtLogin())
	}

	/**
	 * At launch: restore granted menu-bar items, and after a login start open
	 * granted start-at-login apps hidden if signed in.
	 * Resolves how many apps opened hidden.
	 */
	async function startBackground({ atLogin }) {
		// Drops a login item whose last grant no longer applies, without
		// re-enabling one the person turned off in their OS settings.
		if (!wantsStartAtLogin()) setStartAtLogin(false, { reconcile: true })
		const wanted = store
			.list()
			.map((app) => ({
				app,
				tray: stillGranted(app, app.menuBar, 'menuBar'),
				start: atLogin && stillGranted(app, app.startAtLogin, 'startAtLogin'),
			}))
			.filter(({ tray, start }) => tray || start)
		if (wanted.length === 0 || !(await refreshSession())) return 0
		let opened = 0
		for (const { app, tray, start } of wanted) {
			if (nativeHost) {
				nativeHost.route(app, {
					path: '/',
					hidden: true,
					background: true,
					start,
				})
				opened += Number(start)
				continue
			}
			if (tray) showTray(app)
			if (start) {
				open(app, '/', { hidden: true })
				opened++
			}
		}
		return opened
	}

	async function openNativeApp(
		app,
		{ path, hidden, background, start, declaredMenuBar },
	) {
		if (background && (await hasCurrentSession())) showTray(app)
		if (declaredMenuBar === null && (!app.menuBar || app.menuBar.declared))
			removeTray(app)
		if (!background || start) open(app, path, { hidden })
		if (declaredMenuBar) await offerMenuBar(app, declaredMenuBar)
	}

	/**
	 * Web permission requests from installed app windows; undefined for other
	 * windows so the Kody shell's own policy applies.
	 */
	function permissionRequest(contents, permission, details) {
		const record = recordFor(contents)
		if (!record) return undefined
		if (permission !== 'notifications' || !details?.isMainFrame) return false
		const origin = frameOrigin(details.requestingUrl)
		if (!origin || !bridgeAllowed(contents, contents.mainFrame, origin))
			return false
		return hasCurrentSession().then(async (signedIn) => {
			if (!signedIn || !bridgeAllowed(contents, contents.mainFrame, origin))
				return false
			return (
				(await gate.request(record.app, origin, 'notifications')) === 'granted'
			)
		})
	}

	function permissionCheck(contents, permission, origin) {
		const record = recordFor(contents)
		if (!record) return undefined
		const app = store.get(record.app.owner, record.app.packageName)
		const normalized = frameOrigin(origin)
		if (
			permission !== 'notifications' ||
			!app ||
			!normalized ||
			!record.origins.includes(normalized)
		)
			return false
		if (!hasFreshSession()) {
			void hasCurrentSession()
			return false
		}
		return (
			cachedSession.signedIn &&
			permissionState(app, normalized, 'notifications') === 'granted'
		)
	}

	/** The Permissions menu for a focused installed app window, or null. */
	function menuFor(window) {
		const record = window && recordFor(window.webContents)
		if (!record) return null
		const app = store.get(record.app.owner, record.app.packageName)
		const origin = frameOrigin(window.webContents.getURL())
		if (!app || !origin || !record.origins.includes(origin)) return null
		return {
			label: 'App',
			submenu: [
				{ label: `${app.name} permissions`, enabled: false },
				...permissionKinds
					.filter((kind) => supportedPermissions.has(kind))
					.map((kind) => ({
						label: permissionLabels[kind],
						type: 'checkbox',
						checked: permissionState(app, origin, kind) === 'granted',
						click: (item) =>
							changePermission(
								app,
								origin,
								kind,
								item.checked ? 'granted' : 'denied',
							),
					})),
				{
					label: 'Ask again for every permission',
					click: () => {
						for (const kind of permissionKinds)
							changePermission(app, origin, kind, null)
					},
				},
				{ type: 'separator' },
				{
					label: `Uninstall ${app.name}…`,
					click: () => void confirmUninstall(window, app),
				},
			],
		}
	}

	function publisherMenuFor(window) {
		const record = window && recordFor(window.webContents)
		const origin = record && frameOrigin(window.webContents.getURL())
		if (!origin || !record.origins.includes(origin)) return null
		const app = store.get(record.app.owner, record.app.packageName)
		const menu = parseDesktopSettings(app?.desktop)?.menu
		if (!menu?.length) return null
		return {
			label: 'Package',
			submenu: menu.map((item) =>
				item.path
					? { label: item.label, click: () => load(app, window, item.path) }
					: item,
			),
		}
	}

	/** Saves a change from the App menu and stops what a revoked grant allowed. */
	function changePermission(app, origin, kind, state) {
		store.setPermission(app.owner, app.packageName, origin, kind, state)
		if (state !== 'granted') {
			const key = packageAppKey(app.owner, app.packageName)
			if (kind === 'floating')
				for (const window of [windows.get(key), ...(extras.get(key) ?? [])])
					if (window && !window.isDestroyed()) window.setAlwaysOnTop(false)
			if (kind === 'notifications' && badges.delete(key)) totalBadge()
			if (kind === 'menuBar') removeTray(app)
			if (kind === 'shortcuts') unregisterShortcuts(key)
			if (kind === 'startAtLogin') updateStartAtLogin()
		}
		menuChanged()
	}

	async function confirmUninstall(window, app) {
		const { response } = await dialog.showMessageBox(window, {
			type: 'question',
			buttons: ['Uninstall', 'Cancel'],
			defaultId: 1,
			cancelId: 1,
			message: `Uninstall ${app.name}?`,
			detail:
				'This removes its window, launcher, and permissions from this computer.',
		})
		if (response === 0) await uninstall(app)
	}

	return {
		install,
		migrateLaunchers,
		prepareNativeLauncher,
		renameNativeLauncher,
		openNativeApp,
		updateStartAtLogin,
		installPagePath,
		uninstall,
		list,
		openLink,
		bridgeAllowed,
		call,
		refreshSession,
		permissionRequest,
		permissionCheck,
		menuFor,
		publisherMenuFor,
		startBackground,
		/** Open app windows plus menu-bar items keeping an app running. */
		get size() {
			return windows.size + trays.size
		},
	}
}

module.exports = { createPackageAppWindows }
