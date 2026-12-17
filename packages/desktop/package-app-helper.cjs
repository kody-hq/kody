const { addAbortListener } = require('node:events')
const { dirname, join } = require('node:path')
const { openInBrowser } = require('./app-links.cjs')
const { appOrigin } = require('./navigation.cjs')
const { preflightMacHelper } = require('./package-app-mac.cjs')
const { parsePackageAppLink } = require('./package-app-links.cjs')
const {
	brokerLaunchArgument,
	connectNativeHelper,
	profilePath,
} = require('./package-app-native.cjs')
const { PackageAppStore, packageAppStorePath } = require('./package-apps.cjs')
const { createPackageAppWindows } = require('./package-app-windows.cjs')
const { permissionLabels } = require('./package-app-permissions.cjs')
const { signInPackageApp } = require('./package-app-session.cjs')
const { createTrayIcon } = require('./tray-icon.cjs')

async function startPackageAppHelper({
	electron,
	executable,
	markerPath,
	fs,
	run,
}) {
	const {
		app,
		BrowserWindow,
		Menu,
		dialog,
		globalShortcut,
		ipcMain,
		nativeImage,
		nativeTheme,
		screen,
		session,
		shell,
		Tray,
	} = electron
	const userData = app.getPath('userData')
	const link = parsePackageAppLink(
		JSON.parse(fs.readFileSync(markerPath, 'utf8'))?.link,
	)
	if (link?.path !== '/')
		throw new Error('The package app bundle identity is invalid.')
	const installed = new PackageAppStore({
		path: packageAppStorePath(userData),
		fs,
	}).get(link.owner, link.packageName)
	if (!installed) throw new Error('This package app is not installed.')
	const profile = profilePath(userData, installed)
	fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
	app.setPath('userData', profile)
	app.setPath('sessionData', profile)
	app.setName(installed.name)
	if (!app.requestSingleInstanceLock()) {
		app.quit()
		return
	}
	let record = installed
	let apps
	let peer
	let stopping = false
	let open = Promise.resolve()
	let ready = false
	const brokerArg = process.argv.indexOf(brokerLaunchArgument)
	let focusRequested = brokerArg < 0
	let finishStarting
	const started = new Promise((resolve) => {
		finishStarting = resolve
	})
	function updateMenu() {
		const window = BrowserWindow.getFocusedWindow()
		const permissions = apps?.menuFor(window)
		const publisher = apps?.publisherMenuFor(window)
		Menu.setApplicationMenu(
			Menu.buildFromTemplate([
				{ role: 'appMenu' },
				...(permissions ? [permissions] : []),
				...(publisher ? [publisher] : []),
				{ role: 'editMenu' },
				{ role: 'viewMenu' },
				{ role: 'windowMenu' },
			]),
		)
	}
	function focus() {
		if (stopping) return
		if (ready) void apps.openNativeApp(record, { path: '/' })
		else focusRequested = true
	}
	app.on('second-instance', (_event, argv) => {
		if (!argv.includes(brokerLaunchArgument)) focus()
	})
	app.on('activate', focus)
	app.on('browser-window-focus', updateMenu)
	app.on('window-all-closed', () => {})

	const preflight = await preflightMacHelper(executable, {
		fs: fs.promises,
		run: async (...args) => (await run(...args)).stdout,
	})
	if (preflight.mode !== 'package-app') {
		app.exit(0)
		return
	}
	const { marker } = preflight
	const preload = join(profile, 'package-app-preload.cjs')
	await fs.promises.copyFile(
		join(__dirname, 'package-app-preload.cjs'),
		preload,
	)

	await app.whenReady()
	const appSession = session.fromPartition('persist:kody')
	const clearAuth = () => appSession.clearStorageData({ storages: ['cookies'] })
	const signIn = new AbortController()
	let signingIn
	let shuttingDown
	function shutdown() {
		stopping = true
		signIn.abort()
		return (shuttingDown ??= (async () => {
			try {
				await signingIn
				await clearAuth()
			} finally {
				setImmediate(() => app.quit())
			}
		})())
	}
	function launch(launch) {
		const { install, ...options } = launch
		if (install) {
			record = { ...record, ...install }
			app.setName(record.name)
		}
		return apps.openNativeApp(record, options)
	}
	const request = (method, input) => peer.request(method, input)
	async function requestGrant(challenge, signal) {
		let abort
		const canceled = new Promise((_, reject) => {
			abort = addAbortListener(signal, () => reject(signal.reason))
		})
		try {
			return await Promise.race([request('grant', challenge), canceled])
		} finally {
			abort[Symbol.dispose]()
		}
	}
	const send = (method, input) =>
		void request(method, input).catch((error) =>
			console.warn(`Package app settings could not be saved: ${error.message}`),
		)
	const store = {
		get(owner, name) {
			return owner === record.owner && name === record.packageName
				? record
				: null
		},
		list: () => [record],
		put(next) {
			const { menuBar, startAtLogin } = next
			const settings = {
				...(menuBar !== record.menuBar ? { menuBar } : {}),
				...(startAtLogin !== record.startAtLogin ? { startAtLogin } : {}),
			}
			record = { ...record, ...settings }
			send('settings', settings)
			return record
		},
		setBounds(_owner, _name, bounds) {
			record = { ...record, bounds }
			send('bounds', bounds)
		},
		setPermission(_owner, _name, origin, kind, state) {
			record = {
				...record,
				permissions: {
					...record.permissions,
					[origin]: { ...record.permissions?.[origin], [kind]: state },
				},
			}
			send('permission', { origin, kind, state })
		},
	}
	apps = createPackageAppWindows({
		BrowserWindow,
		dialog,
		store,
		Tray,
		nativeImage,
		globalShortcut,
		screen,
		fs: fs.promises,
		kodyOrigin: appOrigin,
		launcherContext: {},
		preload,
		async askPermission(installed, origin, kind) {
			const { response } = await dialog.showMessageBox({
				type: 'question',
				buttons: ['Allow', 'Don’t Allow'],
				defaultId: 0,
				cancelId: 1,
				message: `${installed.name} wants to: ${permissionLabels[kind]}`,
				detail: `${origin}\n\nChange this any time from the App menu.`,
			})
			return response === 0
		},
		setBadge: (count) => app.setBadgeCount(count),
		menuChanged: updateMenu,
		trayIcon() {
			const icon = nativeImage.createFromPath(
				join(dirname(app.getAppPath()), 'AppIcon.icns'),
			)
			return icon.isEmpty()
				? createTrayIcon(nativeImage, nativeTheme)
				: icon.resize({ width: 18, height: 18 })
		},
		setStartAtLogin: () => send('login'),
		openBrowser: (url) =>
			openInBrowser(url, { app, shell }).catch((error) =>
				dialog.showErrorBox('Could not open link', error.message),
			),
		installAllowed: async (owner) => {
			const response = await appSession.fetch(
				`${appOrigin}/session?org=${encodeURIComponent(owner)}`,
				{
					credentials: 'include',
					redirect: 'error',
					cache: 'no-store',
					signal: AbortSignal.timeout(10_000),
				},
			)
			if (!response.ok) return false
			const result = await response.json()
			return (
				result.session?.featureFlags?.['desktop-install-package-apps'] === true
			)
		},
		remoteUninstall: () => request('uninstall'),
		async remoteRename(name) {
			const renamed = await request('rename', name)
			if (renamed) {
				const { name, nameFromWebManifest, launcherVersion, launcherFileName } =
					renamed
				record = {
					...record,
					name,
					nameFromWebManifest,
					launcherVersion,
					launcherFileName,
				}
				app.setName(renamed.name)
			}
			updateMenu()
		},
	})
	ipcMain.on('kody:package-app-bridge', (event, origin) => {
		event.returnValue =
			apps.bridgeAllowed(event.sender, event.senderFrame, origin) === true
	})
	ipcMain.handle('kody:package-app', (event, action, ...args) =>
		apps.call(event.sender, event.senderFrame, action, args),
	)
	appSession.setPermissionRequestHandler(
		(contents, permission, callback, details) => {
			void Promise.resolve(
				apps.permissionRequest(contents, permission, details),
			).then(
				(allowed) => callback(allowed === true),
				() => callback(false),
			)
		},
	)
	appSession.setPermissionCheckHandler(
		(contents, permission, origin) =>
			apps.permissionCheck(contents, permission, origin) === true,
	)
	const connected = await connectNativeHelper({
		userData,
		app: installed,
		host: marker.host,
		launchToken:
			brokerArg < 0 ? undefined : (process.argv[brokerArg + 1] ?? ''),
		async handle(method, input) {
			if (method === 'stop') return shutdown()
			if (method !== 'open' || stopping)
				throw new Error('Invalid package app request.')
			open = open
				.catch(() => {})
				.then(async () => {
					await started
					if (stopping) throw new Error('The package app is stopping.')
					await launch(input)
				})
			return open
		},
	})
	peer = connected.peer
	record = connected.value
	app.setName(record.name)
	peer.onClose(() => {
		void shutdown().catch((error) => console.warn(error.message))
	})
	app.on('will-quit', () => peer.close())
	try {
		await clearAuth()
		if (stopping) return
		signingIn = signInPackageApp({
			origin: appOrigin,
			requestGrant,
			session: appSession,
			fetch: globalThis.fetch,
			signal: signIn.signal,
		}).catch(() => {
			// Public apps still work signed out. Private apps show the normal retry UI.
		})
		await signingIn
		if (stopping) return
		const launches = []
		for (
			let next = await request('launches');
			next && !stopping;
			next = await request('launches', true)
		)
			launches.push(next)
		if (stopping) return
		await apps.openNativeApp(record, {
			path: '/',
			hidden: true,
			background: true,
		})
		for (const next of launches.length ? launches : [{ path: '/' }]) {
			if (stopping) return
			await launch(next)
		}
		ready = true
		if (
			!stopping &&
			focusRequested &&
			launches.length &&
			launches.every((launch) => launch.hidden)
		)
			await apps.openNativeApp(record, { path: '/' })
		updateMenu()
	} finally {
		finishStarting()
	}
}

module.exports = { startPackageAppHelper }
