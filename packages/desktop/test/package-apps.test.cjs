const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtempSync, readFileSync } = require('node:fs')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const {
	buildPackageAppLink,
	packageAppLinkFromArgv,
	parsePackageAppLink,
} = require('../package-app-links.cjs')
const {
	launcherIdentity,
	launcherName,
	launcherPlan,
	pngToIco,
	removeLauncher,
	replaceLauncher,
	writeLauncher,
} = require('../package-app-launchers.cjs')
const { createPackageAppWindows } = require('../package-app-windows.cjs')
const {
	packageWindowOptions,
	readWebManifestName,
} = require('../package-app-settings.cjs')
const {
	PackageAppStore,
	handoffDestination,
	installedNavigation,
	packageAppUrl,
	parseInstallRequest,
	readIconResponse,
} = require('../package-apps.cjs')

const kodyOrigin = 'https://kody.codes'
const app = {
	owner: 'kent',
	packageName: 'weather',
	name: 'Weather',
	appOrigin: 'https://weather--kent.kody.run',
	openUrl: 'https://kody.codes/@kent/packages/weather/open',
	iconUrl: null,
}

test('kody://app links parse owner, package, and an in-app path', () => {
	assert.deepEqual(parsePackageAppLink('kody://app/kent/weather'), {
		owner: 'kent',
		packageName: 'weather',
		path: '/',
	})
	assert.deepEqual(
		parsePackageAppLink('kody://app/Kent/weather/days/3?unit=c#top'),
		{
			owner: 'kent',
			packageName: 'weather',
			path: '/days/3?unit=c#top',
		},
	)
	for (const value of [
		'https://kody.codes/@kent/packages/weather',
		'kody://apps/kent/weather',
		'kody://app/kent',
		'kody://app/-bad/weather',
		'kody://app/kent/we_ather',
		'kody://user:pass@app/kent/weather',
		'kody://app/kent/%E0%A4%A',
		'not a url',
	])
		assert.equal(parsePackageAppLink(value), null, value)
})

test('kody://app links round-trip and are found among process arguments', () => {
	assert.equal(
		buildPackageAppLink('kent', 'weather'),
		'kody://app/kent/weather',
	)
	const link = buildPackageAppLink('kent', 'weather', '/days')
	assert.equal(link, 'kody://app/kent/weather/days')
	assert.equal(parsePackageAppLink(link).path, '/days')
	assert.deepEqual(
		packageAppLinkFromArgv(['/opt/Kody/kody-desktop', '--flag', link]),
		{ owner: 'kent', packageName: 'weather', path: '/days' },
	)
	assert.equal(packageAppLinkFromArgv(['/opt/Kody/kody-desktop']), null)
})

test('install requests stay on the app origin or the matching Kody handoff', () => {
	assert.deepEqual(
		parseInstallRequest({ ...app, owner: 'Kent' }, { kodyOrigin }),
		app,
	)
	assert.equal(
		parseInstallRequest(
			{
				...app,
				openUrl: 'https://weather--kent.kody.run/',
				iconUrl: '/icon.png',
			},
			{ kodyOrigin },
		).iconUrl,
		'https://kody.codes/icon.png',
	)
	assert.equal(
		parseInstallRequest(
			{ ...app, iconUrl: 'https://evil.example/icon.png' },
			{ kodyOrigin },
		).iconUrl,
		null,
	)
	const declared = parseInstallRequest(
		{
			...app,
			installIconUrl: '/icons/icon-512.png',
			menuBar: { path: '/menubar', tooltip: 'Now' },
		},
		{ kodyOrigin },
	)
	assert.equal(
		declared.installIconUrl,
		'https://weather--kent.kody.run/icons/icon-512.png',
	)
	assert.deepEqual(declared.declaredMenuBar, {
		path: '/menubar',
		tooltip: 'Now',
	})
	const foreign = parseInstallRequest(
		{
			...app,
			installIconUrl: 'https://evil.example/icon.png',
			menuBar: { path: 'https://evil.example/' },
		},
		{ kodyOrigin },
	)
	assert.equal(foreign.installIconUrl, undefined)
	assert.equal(foreign.declaredMenuBar, undefined)
	for (const bad of [
		{ appOrigin: 'http://weather--kent.kody.run' },
		{ appOrigin: kodyOrigin },
		{ openUrl: 'https://kody.codes/@kent/packages/other/open' },
		{ openUrl: 'https://kody.codes/account' },
		{ openUrl: 'https://evil.example/' },
		{ owner: '../kent' },
		{ packageName: '' },
	])
		assert.throws(() => parseInstallRequest({ ...app, ...bad }, { kodyOrigin }))
	assert.equal(
		parseInstallRequest(
			{
				...app,
				appOrigin: 'http://localhost:8788',
				openUrl: 'http://localhost:8788/',
			},
			{ kodyOrigin, allowLoopback: true },
		).appOrigin,
		'http://localhost:8788',
	)
})

test('installed windows stay on the app origin and send other pages to the browser', () => {
	assert.equal(
		installedNavigation(app, 'https://weather--kent.kody.run/x', kodyOrigin),
		'stay',
	)
	assert.equal(
		installedNavigation(
			app,
			'https://kody.codes/@kent/packages/weather/open/x',
			kodyOrigin,
		),
		'stay',
	)
	assert.equal(
		installedNavigation(app, 'https://kody.codes/login?x=1', kodyOrigin),
		'stay',
	)
	assert.equal(
		installedNavigation(app, 'https://kody.codes/oauth/authorize', kodyOrigin),
		'stay',
	)
	assert.equal(
		installedNavigation(
			app,
			'https://kody.codes/oauth/package-app/run-as-me?returnTo=x',
			kodyOrigin,
		),
		'stay',
	)
	assert.equal(
		installedNavigation(app, 'https://kody.codes/@kent/weather', kodyOrigin),
		'unavailable',
	)
	assert.equal(
		installedNavigation(app, 'https://apps.team.example/x', kodyOrigin, [
			app.appOrigin,
			'https://apps.team.example',
		]),
		'stay',
	)
	assert.equal(
		installedNavigation(app, 'https://kody.codes/account', kodyOrigin),
		'browser',
	)
	assert.equal(
		installedNavigation(
			app,
			'https://kody.codes/@kent/packages/other/open',
			kodyOrigin,
		),
		'browser',
	)
	assert.equal(
		installedNavigation(app, 'https://other--kent.kody.run/', kodyOrigin),
		'browser',
	)
	assert.equal(
		installedNavigation(app, 'file:///etc/passwd', kodyOrigin),
		'block',
	)
	assert.equal(
		installedNavigation(app, 'javascript:alert(1)', kodyOrigin),
		'block',
	)
})

test('a window follows the host the Kody handoff for this app redirects to', () => {
	const options = { kodyOrigin, allowLoopback: false }
	assert.equal(
		handoffDestination(
			app,
			'https://kody.codes/@kent/packages/weather/open',
			'https://apps.team.example/?h=1',
			options,
		),
		'https://apps.team.example',
	)
	assert.equal(
		handoffDestination(
			app,
			'https://kody.codes/@kent/packages/other/open',
			'https://apps.team.example/',
			options,
		),
		null,
	)
	assert.equal(
		handoffDestination(
			app,
			'https://weather--kent.kody.run/',
			'https://evil.example/',
			options,
		),
		null,
	)
	assert.equal(
		handoffDestination(
			app,
			'https://kody.codes/@kent/packages/weather/open',
			'http://apps.team.example/',
			options,
		),
		null,
	)
})

test('app URLs open through the handoff when installed signed in, else the app origin', () => {
	assert.equal(
		packageAppUrl(app),
		'https://kody.codes/@kent/packages/weather/open',
	)
	assert.equal(
		packageAppUrl(app, '/days/3?unit=c#top'),
		'https://kody.codes/@kent/packages/weather/open/days/3?unit=c#top',
	)
	const publicApp = { ...app, openUrl: 'https://weather--kent.kody.run/' }
	assert.equal(packageAppUrl(publicApp), 'https://weather--kent.kody.run/')
	assert.equal(
		packageAppUrl(publicApp, '/days'),
		'https://weather--kent.kody.run/days',
	)
	const mounted = {
		...app,
		appOrigin: 'https://apps.example',
		openUrl: 'https://apps.example/weather/',
	}
	assert.equal(packageAppUrl(mounted), 'https://apps.example/weather/')
	assert.equal(
		packageAppUrl(mounted, '/days'),
		'https://apps.example/weather/days',
	)
})

test('the store keeps one install per app, its bounds, and survives a reload', () => {
	const path = join(
		mkdtempSync(join(tmpdir(), 'kody-apps-')),
		'package-apps.json',
	)
	const store = new PackageAppStore({ path, fs })
	const first = store.put(app)
	store.put({ ...app, name: 'Weather 2' })
	assert.equal(store.list().length, 1)
	assert.equal(store.get('kent', 'weather').installedAt, first.installedAt)
	store.setBounds('kent', 'weather', { x: 10, y: 20, width: 800, height: 600 })
	store.setBounds('kent', 'weather', { x: 0, y: 0, width: 10, height: 10 })
	const reloaded = new PackageAppStore({ path, fs })
	assert.equal(reloaded.get('kent', 'weather').name, 'Weather 2')
	assert.deepEqual(reloaded.get('kent', 'weather').bounds, {
		x: 10,
		y: 20,
		width: 800,
		height: 600,
	})
	assert.equal(reloaded.remove('kent', 'weather'), true)
	assert.equal(new PackageAppStore({ path, fs }).list().length, 0)
	assert.equal(JSON.parse(readFileSync(path, 'utf8')).version, 1)
})

test('launcher names and identities are safe on every platform', () => {
	assert.equal(launcherName('a/b:c*d?. '), 'a b c d')
	assert.equal(launcherName(''), 'Kody App')
	assert.equal(
		launcherIdentity('kent', 'weather'),
		'codes.kody.desktop.app.kent.weather',
	)
})

test('macOS launcher is a .app in ~/Applications/Kody Apps that opens the kody:// link', () => {
	const plan = launcherPlan({ platform: 'darwin', home: '/Users/k', app })
	assert.equal(plan.path, '/Users/k/Applications/Kody Apps/Weather.app')
	const script = plan.files.find((file) => file.path.endsWith('/MacOS/launch'))
	assert.equal(script.mode, 0o755)
	assert.match(
		script.content,
		/exec \/usr\/bin\/open 'kody:\/\/app\/kent\/weather'/,
	)
	const plist = plan.files.find((file) => file.path.endsWith('Info.plist'))
	assert.match(plist.content, /codes\.kody\.desktop\.app\.kent\.weather/)
	assert.match(
		plist.content,
		/<key>CFBundleIconFile<\/key><string>AppIcon<\/string>/,
	)
})

test('Windows launcher is a Kody Apps Start Menu shortcut with its own AppUserModelID', () => {
	const plan = launcherPlan({
		platform: 'win32',
		home: 'C:\\Users\\k',
		appData: 'C:\\Users\\k\\AppData\\Roaming',
		systemRoot: 'C:\\Windows',
		iconDirectory: 'C:\\icons',
		app,
	})
	assert.match(plan.path, /Start Menu.Programs.Kody Apps.Weather\.lnk$/)
	assert.equal(plan.shortcut.args, 'kody://app/kent/weather')
	assert.match(plan.shortcut.target, /explorer\.exe$/)
	assert.equal(
		plan.shortcut.appUserModelId,
		'codes.kody.desktop.app.kent.weather',
	)
})

test('Linux launcher is a .desktop entry that runs Kody with the kody:// link', () => {
	const plan = launcherPlan({
		platform: 'linux',
		home: '/home/k',
		iconDirectory: '/home/k/.config/Kody/package-app-icons',
		executable: '/opt/Kody/kody-desktop',
		app: { ...app, name: 'Weather\nExec=evil' },
	})
	assert.equal(
		plan.path,
		'/home/k/.local/share/applications/kody-app-kent.weather.desktop',
	)
	const [entry] = plan.files
	assert.match(
		entry.content,
		/^Exec="\/opt\/Kody\/kody-desktop" "kody:\/\/app\/kent\/weather"$/m,
	)
	assert.match(entry.content, /^Name=Weather Exec=evil$/m)
	assert.equal(entry.content.match(/^Exec=/gm).length, 1)
	const linux = { platform: 'linux', home: '/home/k', iconDirectory: '/i' }
	assert.notEqual(
		launcherPlan({
			...linux,
			app: { ...app, owner: 'north', packageName: 'star-notes' },
		}).path,
		launcherPlan({
			...linux,
			app: { ...app, owner: 'north-star', packageName: 'notes' },
		}).path,
	)
	assert.match(
		entry.content,
		/^Icon=\/home\/k\/.config\/Kody\/package-app-icons\/kent\.weather\.png$/m,
	)
})

test('ICO wraps the PNG with its size', () => {
	const png = Buffer.alloc(40)
	png.writeUInt32BE(64, 16)
	png.writeUInt32BE(256, 20)
	const ico = pngToIco(png)
	assert.equal(ico.readUInt16LE(4), 1)
	assert.equal(ico.readUInt8(6), 64)
	assert.equal(ico.readUInt8(7), 0)
	assert.equal(ico.readUInt32LE(14), 40)
	assert.equal(ico.readUInt32LE(18), 22)
	assert.ok(ico.subarray(22).equals(png))
})

test('writing and removing a Linux launcher touches only its own files', async () => {
	const home = mkdtempSync(join(tmpdir(), 'kody-launcher-'))
	const plan = launcherPlan({
		platform: 'linux',
		home,
		iconDirectory: join(home, 'icons'),
		executable: '/opt/Kody/kody-desktop',
		app,
	})
	await writeLauncher(plan, { fs: fs.promises, icon: Buffer.from('png') })
	assert.match(readFileSync(plan.path, 'utf8'), /kody:\/\/app\/kent\/weather/)
	assert.equal(readFileSync(plan.iconPath, 'utf8'), 'png')
	await removeLauncher(plan, { fs: fs.promises })
	assert.equal(fs.existsSync(plan.path), false)
	assert.equal(fs.existsSync(plan.iconPath), false)
	assert.equal(
		fs.existsSync(join(home, '.local', 'share', 'applications')),
		true,
	)
})

test('writing a Windows launcher creates the shortcut with the app icon', async () => {
	const plan = launcherPlan({
		platform: 'win32',
		home: 'C:\\Users\\k',
		appData: 'C:\\Users\\k\\AppData\\Roaming',
		systemRoot: 'C:\\Windows',
		iconDirectory: 'C:\\Users\\k\\AppData\\Roaming\\Kody\\icons',
		app,
	})
	const written = new Map()
	const memoryFs = {
		mkdir: async () => {},
		rm: async (path) => void written.delete(path),
		writeFile: async (path, content) => void written.set(path, content),
	}
	const calls = []
	await writeLauncher(plan, {
		fs: memoryFs,
		icon: Buffer.alloc(30),
		shell: { writeShortcutLink: (...args) => (calls.push(args), true) },
	})
	assert.equal(calls.length, 1)
	assert.equal(calls[0][0], plan.path)
	assert.equal(calls[0][2].icon, plan.iconPath)
	assert.equal(
		calls[0][2].appUserModelId,
		'codes.kody.desktop.app.kent.weather',
	)
	assert.equal(written.get(plan.iconPath).readUInt16LE(2), 1)
})

test('install is refused unless the session flag is on for the app owner', async () => {
	const path = join(
		mkdtempSync(join(tmpdir(), 'kody-apps-')),
		'package-apps.json',
	)
	const store = new PackageAppStore({ path, fs })
	const owners = []
	const windows = createPackageAppWindows({
		store,
		kodyOrigin,
		installAllowed: async (owner) => (owners.push(owner), false),
		launcherContext: {},
	})
	await assert.rejects(windows.install(app), /not available/)
	assert.deepEqual(owners, ['kent'])
	assert.equal(store.list().length, 0)
})

test('a launcher that fails to write leaves no install record or files', async () => {
	const path = join(
		mkdtempSync(join(tmpdir(), 'kody-apps-')),
		'package-apps.json',
	)
	const store = new PackageAppStore({ path, fs })
	const written = new Map()
	const windows = createPackageAppWindows({
		store,
		kodyOrigin,
		installAllowed: async () => true,
		fetchIcon: async () => Buffer.from('png'),
		platform: 'linux',
		launcherContext: { home: '/home/k', iconDirectory: '/i', io: {} },
		fs: {
			lstat: async () => {
				throw Object.assign(new Error('missing'), { code: 'ENOENT' })
			},
			mkdir: async () => {},
			rm: async (file) => void written.delete(file),
			writeFile: async (file, content) => {
				if (file.startsWith('/i/')) throw new Error('disk full')
				written.set(file, content)
			},
		},
	})
	await assert.rejects(
		windows.install({ ...app, iconUrl: 'https://kody.codes/icon.png' }),
		/disk full/,
	)
	assert.equal(store.list().length, 0)
	assert.equal(written.size, 0)
})

test('desktop settings layer safe remembered bounds over authored defaults', () => {
	const parsed = parseInstallRequest(
		{
			...app,
			name: '@example/trash-game',
			packageName: 'trash-game',
			openUrl: app.appOrigin,
			desktop: {
				window: {
					width: 850,
					minWidth: 500,
					minHeight: 1,
					resizable: false,
					titleBarStyle: 'hiddenInset',
					frame: false,
				},
				backgroundColor: '#cab005',
				menu: [
					{ label: 'Scores', path: '/scores' },
					{ label: 'Escape', path: '/%2e%2e/dashboard' },
					{ role: 'quit' },
				],
			},
		},
		{ kodyOrigin },
	)
	assert.equal(parsed.name, 'Trash Game')
	assert.equal(parsed.nameFromWebManifest, true)
	assert.deepEqual(parsed.desktop, {
		window: {
			width: 850,
			minWidth: 500,
			resizable: false,
			titleBarStyle: 'hiddenInset',
		},
		backgroundColor: '#cab005',
		menu: [{ label: 'Scores', path: '/scores' }],
	})
	const area = { workArea: { x: 0, y: 30, width: 800, height: 600 } }
	const screen = {
		getDisplayMatching: () => area,
		getPrimaryDisplay: () => area,
	}
	assert.deepEqual(packageWindowOptions(app), {
		width: 1100,
		height: 760,
		minWidth: 360,
		minHeight: 280,
		backgroundColor: '#ffffff',
	})
	assert.deepEqual(
		packageWindowOptions(
			{ ...parsed, bounds: { x: 3000, y: -100, width: 360, height: 900 } },
			null,
			screen,
			'darwin',
		),
		{
			x: 300,
			y: 30,
			width: 500,
			height: 600,
			minWidth: 500,
			minHeight: 280,
			resizable: false,
			titleBarStyle: 'hiddenInset',
			backgroundColor: '#cab005',
		},
	)
})

test('authored title bar styles leave native window controls intact off macOS', () => {
	for (const titleBarStyle of ['default', 'hidden', 'hiddenInset']) {
		const installed = { ...app, desktop: { window: { titleBarStyle } } }
		assert.equal(
			packageWindowOptions(installed, null, null, 'darwin').titleBarStyle,
			titleBarStyle,
		)
		for (const platform of ['win32', 'linux'])
			assert.equal(
				packageWindowOptions(installed, null, null, platform).titleBarStyle,
				undefined,
			)
	}
})

test('macOS replacement preserves the original bundle if rollback fails', async (t) => {
	const home = mkdtempSync(join(tmpdir(), 'kody-launcher-rollback-'))
	t.after(() => fs.rmSync(home, { recursive: true, force: true }))
	const plan = launcherPlan({
		platform: 'darwin',
		home,
		app: { ...app, owner: 'example' },
	})
	await writeLauncher(plan, { fs: fs.promises })
	let backup
	await assert.rejects(
		replaceLauncher(plan, plan, {
			fs: {
				...fs.promises,
				async rename(from, to) {
					if (from !== plan.path) throw new Error('rename failed')
					backup = to
					await fs.promises.rename(from, to)
				},
			},
		}),
		(error) =>
			error instanceof AggregateError && error.message.includes(backup),
	)
	const path = plan.files[0].path.slice(plan.path.length + 1)
	assert.equal(readFileSync(join(backup, path), 'utf8'), plan.files[0].content)
})

test('macOS migration preserves owned icon and grants and leaves colliding apps untouched', async (t) => {
	const home = mkdtempSync(join(tmpdir(), 'kody-launcher-migration-'))
	t.after(() => fs.rmSync(home, { recursive: true, force: true }))
	const iconDirectory = join(home, 'icons')
	const launcherContext = { home, iconDirectory, io: {} }
	const plan = (record, fileName) =>
		launcherPlan({
			platform: 'darwin',
			...launcherContext,
			app: record,
			fileName,
		})
	const legacy = {
		...app,
		owner: 'example',
		packageName: 'trash-game',
		name: '@example/trash-game',
	}
	const migrated = { ...legacy, name: 'Trash Game' }
	const previous = plan(legacy)
	await writeLauncher(previous, { fs: fs.promises })
	await fs.promises.mkdir(join(previous.path, 'Contents', 'Resources'))
	await fs.promises.writeFile(previous.iconPath, 'existing icon')
	const foreign = plan({ ...migrated, owner: 'other' })
	await writeLauncher(foreign, { fs: fs.promises })
	const storePath = join(home, 'package-apps.json')
	const store = new PackageAppStore({ path: storePath, fs })
	store.put(legacy)
	store.setPermission(
		'example',
		'trash-game',
		legacy.appOrigin,
		'notifications',
		'granted',
	)
	const migratingFs = {
		...fs.promises,
		async rename(from, to) {
			store.setPermission(
				'example',
				'trash-game',
				legacy.appOrigin,
				'shortcuts',
				'denied',
			)
			return fs.promises.rename(from, to)
		},
	}
	const apps = createPackageAppWindows({
		store,
		kodyOrigin,
		platform: 'darwin',
		launcherContext,
		fs: migratingFs,
	})
	await apps.migrateLaunchers()
	const reloaded = new PackageAppStore({ path: storePath, fs })
	const saved = reloaded.get('example', 'trash-game')
	assert.equal(saved.name, 'Trash Game')
	assert.equal(saved.nameFromWebManifest, true)
	assert.equal(saved.permissions[legacy.appOrigin].notifications, 'granted')
	assert.equal(saved.permissions[legacy.appOrigin].shortcuts, 'denied')
	const replacement = plan(saved, saved.launcherFileName)
	assert.match(replacement.path, /Trash Game \(example trash-game\)\.app$/)
	assert.equal(readFileSync(replacement.iconPath, 'utf8'), 'existing icon')
	assert.equal(fs.existsSync(previous.path), false)
	assert.equal(fs.existsSync(foreign.path), true)
	await apps.migrateLaunchers()
	assert.equal(
		store.get('example', 'trash-game').launcherFileName,
		saved.launcherFileName,
	)
	await apps.uninstall(saved)
	assert.equal(fs.existsSync(replacement.path), false)
	assert.equal(fs.existsSync(foreign.path), true)
})

test('native launch removes withdrawn publisher menu bars but preserves app-created items', async () => {
	for (const declared of [true, false]) {
		const origin = 'https://weather.example'
		let current = {
			owner: 'example',
			packageName: 'weather',
			appOrigin: origin,
			permissions: { [origin]: { menuBar: 'granted' } },
			menuBar: { origin, appOrigin: origin, path: '/tray', declared },
		}
		let destroyed = 0
		const apps = createPackageAppWindows({
			store: {
				get: () => current,
				put: (record) => {
					current = record
				},
			},
			launcherContext: {},
			installAllowed: async () => true,
			trayIcon: () => ({}),
			Tray: class {
				on() {}
				setToolTip() {}
				destroy() {
					destroyed++
				}
			},
		})
		await apps.openNativeApp(current, { background: true })
		await apps.openNativeApp(current, {
			background: true,
			declaredMenuBar: null,
		})
		assert.equal(destroyed, Number(declared))
		assert.equal(current.menuBar === null, declared)
	}
})

test('web manifest display names come only from a bounded same-origin request', async () => {
	const origin = 'https://trash-game--example.kody.run'
	const calls = []
	let href = 'https://unrelated.example/app.webmanifest'
	let response = () =>
		Response.json({ name: 'Trash Game', short_name: 'Trash' })
	const contents = {
		executeJavaScriptInIsolatedWorld: async () => ({ origin, href }),
		session: {
			fetch: async (url, options) => {
				calls.push([url, options.redirect])
				return response()
			},
		},
	}
	assert.equal(await readWebManifestName(contents, origin), null)
	assert.deepEqual(calls, [])
	href = `${origin}/app.webmanifest`
	assert.equal(await readWebManifestName(contents, origin), 'Trash Game')
	assert.deepEqual(calls, [[href, 'error']])
	response = () => new Response('a'.repeat(65_537))
	assert.equal(await readWebManifestName(contents, origin), null)
	response = () => Response.json({ name: '', short_name: 'Trash' })
	assert.equal(await readWebManifestName(contents, origin), 'Trash')
})

test('launcher icon downloads are capped and must not be empty', async () => {
	const png = Buffer.from('png')
	assert.deepEqual(await readIconResponse(new Response(png)), png)
	await assert.rejects(
		readIconResponse(new Response(null, { status: 204 })),
		/empty/,
	)
	await assert.rejects(
		readIconResponse(new Response('', { status: 404 })),
		/404/,
	)
	await assert.rejects(
		readIconResponse(new Response(new Uint8Array(2 * 1024 * 1024 + 1))),
		/too large/,
	)
})
