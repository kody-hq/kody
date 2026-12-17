const assert = require('node:assert/strict')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const {
	launcherPlan,
	launcherStatus,
	removeLauncher,
	replaceLauncher,
	writeLauncher,
} = require('../package-app-launchers.cjs')
const {
	bundlePath,
	helperMarker,
	macHelperCurrent,
	preflightMacHelper,
} = require('../package-app-mac.cjs')
const { PackageAppStore } = require('../package-apps.cjs')
const { createPackageAppWindows } = require('../package-app-windows.cjs')

const installed = {
	owner: 'example',
	packageName: 'weather',
	name: 'Weather & Radar',
	launcherVersion: 1,
}

async function fixture(t) {
	const home = await fs.promises.mkdtemp(join(tmpdir(), 'kody-mac-helper-'))
	t.after(() => fs.promises.rm(home, { recursive: true, force: true }))
	const host = join(home, 'Kody.app')
	const contents = join(host, 'Contents')
	const resources = join(contents, 'Resources')
	const executable = join(contents, 'MacOS', 'Kody')
	const commands = []
	const hostPlist = {
		CFBundleIdentifier: 'codes.kody.desktop',
		CFBundleName: 'Kody',
		CFBundleExecutable: 'Kody',
		CFBundleIconFile: 'icon.icns',
		CFBundleShortVersionString: '0.1.5',
		CFBundleVersion: '5',
		CFBundleURLTypes: [{}],
		NSUserActivityTypes: ['NSUserActivityTypeBrowsingWeb'],
	}
	await fs.promises.mkdir(join(resources, 'app'), { recursive: true })
	await fs.promises.mkdir(join(contents, 'MacOS'), { recursive: true })
	await Promise.all([
		fs.promises.writeFile(
			join(contents, 'Info.plist'),
			JSON.stringify(hostPlist),
		),
		fs.promises.writeFile(join(resources, 'app', 'main.cjs'), 'initial code'),
		fs.promises.writeFile(join(resources, 'app', 'package.json'), '{}'),
		fs.promises.writeFile(join(resources, 'app-update.yml'), 'feed'),
		fs.promises.writeFile(
			join(contents, 'embedded.provisionprofile'),
			'profile',
		),
		fs.promises.writeFile(executable, 'Kody executable'),
	])
	const io = {
		fs: fs.promises,
		macHost: host,
		async run(file, args) {
			commands.push([file, ...args])
			if (file === '/bin/cp')
				return fs.promises.cp(args[1], args[2], { recursive: true })
			if (file === '/usr/bin/xattr')
				return args[0] === '-r' ? 'com.apple.quarantine\n' : ''
			if (file === '/usr/bin/sips')
				return fs.promises.copyFile(args[3], args[5])
			if (file !== '/usr/bin/plutil') return ''
			const path = args.at(-1)
			const existing = await fs.promises.readFile(path, 'utf8')
			if (args[0] === '-convert') return existing
			const info = JSON.parse(existing)
			const [, key, type, value] = args
			if (args[0] === '-remove') delete info[key]
			else info[key] = type === '-bool' ? value === 'YES' : value
			await fs.promises.writeFile(path, JSON.stringify(info))
			return ''
		},
	}
	return { home, host, executable, hostPlist, io, commands }
}

test('clones the host, preserves Electron helper lookup, and signs and registers the final bundle', async (t) => {
	const { home, host, executable, io, commands } = await fixture(t)
	const plan = launcherPlan({ platform: 'darwin', home, app: installed })
	assert.equal(bundlePath(executable), host)
	await replaceLauncher(plan, null, { ...io, icon: Buffer.from('app icon') })
	const info = JSON.parse(await io.fs.readFile(plan.files[0].path, 'utf8'))
	assert.equal(info.CFBundleName, 'Kody')
	assert.equal(info.CFBundleExecutable, 'Kody')
	assert.equal(info.CFBundleDisplayName, installed.name)
	assert.equal(info.CFBundleIdentifier, plan.id)
	assert.equal(info.CFBundleIconFile, 'AppIcon.icns')
	assert.equal(info.LSUIElement, false)
	assert.equal(info.CFBundleURLTypes, undefined)
	assert.equal(info.NSUserActivityTypes, undefined)
	assert.equal(await io.fs.readFile(plan.iconPath, 'utf8'), 'app icon')
	for (const file of ['Resources/app-update.yml', 'embedded.provisionprofile'])
		await assert.rejects(io.fs.stat(join(plan.path, 'Contents', file)), {
			code: 'ENOENT',
		})
	const copy = commands.find(([file]) => file === '/bin/cp')
	assert.deepEqual(copy.slice(0, 3), ['/bin/cp', '-cR', host])
	const staged = copy[3]
	assert.ok(
		commands.some(
			(call) =>
				call.join(' ') === `/usr/bin/xattr -dr com.apple.quarantine ${staged}`,
		),
	)
	assert.deepEqual(
		commands.filter(([file]) => file === '/usr/bin/codesign'),
		[
			['/usr/bin/codesign', '--force', '-s', '-', staged],
			['/usr/bin/codesign', '--verify', '--deep', '--strict', staged],
		],
	)
	assert.ok(
		commands.some(
			([file, action, path]) =>
				file.endsWith('/lsregister') && action === '-f' && path === plan.path,
		),
	)
	assert.equal(await launcherStatus(plan, io), 'owned')
	assert.equal(await macHelperCurrent(plan, io), true)
})

test('migrates a stub, repairs an outdated helper, and unregisters an owned bundle on uninstall', async (t) => {
	const { home, host, io, commands } = await fixture(t)
	const plan = launcherPlan({ platform: 'darwin', home, app: installed })
	await writeLauncher(plan, { fs: io.fs })
	const store = new PackageAppStore({ path: join(home, 'installed.json'), fs })
	store.put({
		...installed,
		permissions: { 'https://weather.example': { notifications: 'granted' } },
	})
	const apps = createPackageAppWindows({
		fs: io.fs,
		platform: 'darwin',
		launcherContext: { home, iconDirectory: join(home, 'icons'), io },
		store,
	})
	await apps.migrateLaunchers()
	const initial = await helperMarker(plan.path, io.fs)
	assert.equal(initial.link, plan.link)
	assert.equal(await macHelperCurrent(plan, io), true)
	assert.equal(
		(await io.fs.stat(join(plan.path, 'Contents', 'MacOS', 'Kody'))).isFile(),
		true,
	)
	assert.equal(
		store.get(installed.owner, installed.packageName).permissions[
			'https://weather.example'
		].notifications,
		'granted',
	)
	await apps.migrateLaunchers()
	assert.equal(commands.filter(([file]) => file === '/bin/cp').length, 1)
	await io.fs.writeFile(
		join(host, 'Contents', 'Resources', 'app', 'main.cjs'),
		'new code',
	)
	assert.equal(await macHelperCurrent(plan, io), false)
	await apps.migrateLaunchers()
	assert.notEqual((await helperMarker(plan.path, io.fs)).build, initial.build)
	assert.equal(await macHelperCurrent(plan, io), true)
	await apps.uninstall(installed)
	assert.equal(store.get(installed.owner, installed.packageName), null)
	assert.equal(await launcherStatus(plan, io), 'missing')
	assert.ok(
		commands.some(
			([file, action, path]) =>
				file.endsWith('/lsregister') && action === '-u' && path === plan.path,
		),
	)
})

test('does not overwrite a foreign bundle or leave an incomplete clone on signing failure', async (t) => {
	const { home, io } = await fixture(t)
	const plan = launcherPlan({ platform: 'darwin', home, app: installed })
	await io.fs.mkdir(plan.path, { recursive: true })
	await assert.rejects(replaceLauncher(plan, null, io), /already uses/)
	await removeLauncher(plan, { fs: io.fs })
	await writeLauncher(plan, { fs: io.fs })
	const failed = {
		...io,
		run(file, args) {
			if (file === '/usr/bin/codesign') throw new Error('signing failed')
			return io.run(file, args)
		},
	}
	await assert.rejects(replaceLauncher(plan, plan, failed), /signing failed/)
	assert.equal(await launcherStatus(plan, io), 'owned')
	assert.equal(await helperMarker(plan.path, io.fs), null)
})

test('a stale directly opened helper asks the registered Kody host to repair it', async (t) => {
	const { home, host, executable, io, commands } = await fixture(t)
	const plan = launcherPlan({ platform: 'darwin', home, app: installed })
	const helper = join(plan.path, 'Contents', 'MacOS', 'Kody')
	await replaceLauncher(plan, null, io)
	assert.deepEqual(await preflightMacHelper(executable, io), { mode: 'host' })
	assert.equal((await preflightMacHelper(helper, io)).mode, 'package-app')
	await io.fs.writeFile(
		join(host, 'Contents', 'Resources', 'app', 'main.cjs'),
		'new host',
	)
	assert.deepEqual(await preflightMacHelper(helper, io), { mode: 'repair' })
	assert.deepEqual(commands.at(-1), [
		'/usr/bin/open',
		'-g',
		'-b',
		'codes.kody.desktop',
		plan.link,
	])
})
