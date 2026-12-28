const { posix, win32 } = require('node:path')
const { buildPackageAppLink } = require('./package-app-links.cjs')
const {
	cloneMacHelper,
	ownsMacHelper,
	registerMacHelper,
} = require('./package-app-mac.cjs')

const launcherFolder = 'Kody Apps'

/** Filesystem- and shortcut-safe display name. */
function launcherName(name) {
	const safe = Array.from(String(name), (char) =>
		char.charCodeAt(0) < 32 ? ' ' : char,
	)
		.join('')
		.replace(/[<>:"/\\|?*]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[. ]+$/, '')
	return safe.slice(0, 64) || 'Kody App'
}

function launcherIdentity(owner, packageName) {
	// `leaf@app` becomes `leaf.app`: handles and leaves have no dots, so a
	// named app never shares an identity with a package named `leaf-app`.
	return `codes.kody.desktop.app.${owner}.${packageName}`
		.replace('@', '.')
		.replace(/[^a-zA-Z0-9.-]/g, '-')
}

function xmlEscape(value) {
	return String(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
}

function shellQuote(value) {
	return `'${String(value).replace(/'/g, `'\\''`)}'`
}

function desktopEntryEscape(value) {
	return String(value).replace(/[\r\n]+/g, ' ')
}

function desktopExecArg(value) {
	return `"${String(value)
		.replace(/(["`$\\])/g, '\\$1')
		.replace(/%/g, '%%')}"`
}

/**
 * The files one launcher needs. Pure, so each platform layout is testable
 * without touching the disk; {@link writeLauncher} applies a plan.
 */
function launcherPlan(input) {
	const { platform, home, app } = input
	const { join } = platform === 'win32' ? win32 : posix
	const name = launcherName(app.name)
	const fileName = launcherName(input.fileName ?? name)
	const link = buildPackageAppLink(app.owner, app.packageName)
	const id = launcherIdentity(app.owner, app.packageName)
	if (platform === 'darwin') {
		const bundle = join(home, 'Applications', launcherFolder, `${fileName}.app`)
		return {
			kind: 'mac-app',
			name,
			id,
			link,
			path: bundle,
			iconPath: join(bundle, 'Contents', 'Resources', 'AppIcon.icns'),
			files: [
				{
					path: join(bundle, 'Contents', 'Info.plist'),
					content: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDisplayName</key><string>${xmlEscape(name)}</string>
	<key>CFBundleName</key><string>${xmlEscape(name)}</string>
	<key>CFBundleIdentifier</key><string>${xmlEscape(id)}</string>
	<key>CFBundleExecutable</key><string>launch</string>
	<key>CFBundleIconFile</key><string>AppIcon</string>
	<key>CFBundlePackageType</key><string>APPL</string>
	<key>CFBundleShortVersionString</key><string>1.0</string>
	<key>LSUIElement</key><true/>
</dict>
</plist>
`,
				},
				{
					path: join(bundle, 'Contents', 'MacOS', 'launch'),
					content: `#!/bin/sh\nexec /usr/bin/open ${shellQuote(link)}\n`,
					mode: 0o755,
				},
			],
		}
	}
	if (platform === 'win32') {
		return {
			kind: 'windows-shortcut',
			id,
			link,
			path: join(
				input.appData,
				'Microsoft',
				'Windows',
				'Start Menu',
				'Programs',
				launcherFolder,
				`${/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(fileName) ? `Kody ${fileName}` : fileName}.lnk`,
			),
			iconPath: join(
				input.iconDirectory,
				`${app.owner}.${app.packageName}.ico`,
			),
			shortcut: {
				target: join(input.systemRoot, 'explorer.exe'),
				args: link,
				description: `Open ${name} in Kody`,
				appUserModelId: id,
			},
			files: [],
		}
	}
	const file = join(
		input.dataHome ?? join(home, '.local', 'share'),
		'applications',
		`kody-app-${app.owner}.${app.packageName}.desktop`,
	)
	const iconPath = join(
		input.iconDirectory,
		`${app.owner}.${app.packageName}.png`,
	)
	return {
		kind: 'linux-desktop-entry',
		id,
		link,
		path: file,
		iconPath,
		files: [
			{
				path: file,
				content: `[Desktop Entry]
Type=Application
Version=1.5
Name=${desktopEntryEscape(name)}
Comment=${desktopEntryEscape(`Open ${name} in Kody`)}
Exec=${desktopExecArg(input.executable)} ${desktopExecArg(link)}
Icon=${desktopEntryEscape(iconPath)}
Terminal=false
Categories=Network;
StartupWMClass=${id}
`,
				mode: 0o755,
			},
		],
	}
}

/**
 * ICO container around one PNG image. Windows Vista and later read PNG
 * payloads inside ICO files, so no pixel conversion is needed.
 */
function pngToIco(png) {
	const header = Buffer.alloc(22)
	header.writeUInt16LE(0, 0)
	header.writeUInt16LE(1, 2)
	header.writeUInt16LE(1, 4)
	const width = png.readUInt32BE(16)
	const height = png.readUInt32BE(20)
	header.writeUInt8(width >= 256 ? 0 : width, 6)
	header.writeUInt8(height >= 256 ? 0 : height, 7)
	header.writeUInt8(0, 8)
	header.writeUInt8(0, 9)
	header.writeUInt16LE(1, 10)
	header.writeUInt16LE(32, 12)
	header.writeUInt32LE(png.length, 14)
	header.writeUInt32LE(22, 18)
	return Buffer.concat([header, png])
}

/**
 * Writes a launcher plan. `fs` is `node:fs/promises`; `icon` is a PNG
 * buffer or null; `shell` is Electron's shell (Windows shortcuts);
 * `run` executes a program (macOS icon conversion).
 */
async function writeLauncher(
	plan,
	{ fs, icon, shell, run, tempPath, keepIcon },
) {
	const { dirname } = plan.kind === 'windows-shortcut' ? win32 : posix
	for (const file of plan.files) {
		await fs.mkdir(dirname(file.path), { recursive: true })
		await fs.writeFile(file.path, file.content, { mode: file.mode ?? 0o644 })
	}
	if (icon) {
		await fs.mkdir(dirname(plan.iconPath), { recursive: true })
		if (plan.kind === 'mac-app') {
			await fs.mkdir(dirname(tempPath), { recursive: true })
			await fs.writeFile(tempPath, icon)
			await run('/usr/bin/sips', [
				'-s',
				'format',
				'icns',
				tempPath,
				'--out',
				plan.iconPath,
			]).catch((error) => {
				// The bundle still opens the app, with the default icon.
				console.warn(`Kody could not convert the app icon: ${error.message}`)
			})
			await fs.rm(tempPath, { force: true })
		} else if (plan.kind === 'windows-shortcut') {
			await fs.writeFile(plan.iconPath, pngToIco(icon))
		} else {
			await fs.writeFile(plan.iconPath, icon)
		}
	}
	if (plan.kind === 'windows-shortcut') {
		await fs.mkdir(dirname(plan.path), { recursive: true })
		const written = shell.writeShortcutLink(plan.path, 'create', {
			...plan.shortcut,
			...(icon || keepIcon ? { icon: plan.iconPath, iconIndex: 0 } : {}),
		})
		if (!written)
			throw new Error('Windows did not create the Start Menu shortcut.')
	}
	if (plan.kind === 'mac-app') {
		// Finder caches bundle icons; touching the bundle refreshes it.
		const now = new Date()
		await fs.utimes(plan.path, now, now).catch(() => {})
	}
}

async function launcherStatus(plan, io) {
	const { fs, shell } = io
	let stat
	try {
		stat = await fs.lstat(plan.path)
	} catch (error) {
		if (error.code === 'ENOENT') return 'missing'
		throw error
	}
	try {
		if (plan.kind === 'mac-app' && stat.isDirectory()) {
			if (io.macHost && (await ownsMacHelper(plan, io))) return 'owned'
			const plist = await fs.readFile(
				posix.join(plan.path, 'Contents', 'Info.plist'),
				'utf8',
			)
			const script = await fs.readFile(
				posix.join(plan.path, 'Contents', 'MacOS', 'launch'),
				'utf8',
			)
			const id = plist.match(
				/<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/,
			)?.[1]
			if (
				id === plan.id &&
				script === `#!/bin/sh\nexec /usr/bin/open ${shellQuote(plan.link)}\n`
			)
				return 'owned'
		} else if (plan.kind === 'windows-shortcut' && stat.isFile()) {
			const shortcut = shell.readShortcutLink(plan.path)
			if (
				shortcut.appUserModelId === plan.id &&
				shortcut.args === plan.link &&
				shortcut.target.toLowerCase() === plan.shortcut.target.toLowerCase()
			)
				return 'owned'
		} else if (plan.kind === 'linux-desktop-entry' && stat.isFile()) {
			const entry = await fs.readFile(plan.path, 'utf8')
			const commands = entry.match(/^Exec=.*$/gm)
			if (
				commands?.length === 1 &&
				commands[0].endsWith(` ${desktopExecArg(plan.link)}`) &&
				entry.split('\n').includes(`StartupWMClass=${plan.id}`)
			)
				return 'owned'
		}
	} catch {
		return 'foreign'
	}
	return 'foreign'
}

async function replaceLauncher(plan, previous, io) {
	const { fs } = io
	const status = await launcherStatus(plan, io)
	if (status === 'foreign')
		throw new Error('Another item already uses this launcher path.')
	if (plan.kind !== 'mac-app') {
		let keepIcon = false
		if (plan.kind === 'windows-shortcut' && previous && !io.icon)
			keepIcon = await fs.lstat(plan.iconPath).then(
				(stat) => stat.isFile(),
				() => false,
			)
		try {
			await writeLauncher(plan, { ...io, keepIcon })
		} catch (error) {
			if (status === 'missing') await removeLauncher(plan, { fs })
			throw error
		}
		return
	}
	const parent = posix.dirname(plan.path)
	await fs.mkdir(parent, { recursive: true })
	const staging = await fs.mkdtemp(posix.join(parent, '.kody-launcher-'))
	const stagedPath = posix.join(staging, posix.basename(plan.path))
	const staged = (path) =>
		posix.join(stagedPath, posix.relative(plan.path, path))
	const backup = posix.join(staging, '.previous')
	let preserveBackup = false
	try {
		const iconPath = staged(plan.iconPath)
		if (!io.macHost && previous && !io.icon) {
			await fs.mkdir(posix.dirname(iconPath), { recursive: true })
			await fs.copyFile(previous.iconPath, iconPath).catch((error) => {
				if (error.code !== 'ENOENT') throw error
			})
		}
		const stagedPlan = {
			...plan,
			path: stagedPath,
			iconPath,
			files: plan.files.map((file) => ({ ...file, path: staged(file.path) })),
		}
		if (io.macHost)
			await cloneMacHelper(stagedPlan, previous, {
				...io,
				tempPath: posix.join(staging, 'icon.png'),
			})
		else await writeLauncher(stagedPlan, io)
		if ((await launcherStatus(plan, io)) !== status)
			throw new Error('The launcher path changed during installation.')
		if (status === 'owned') await fs.rename(plan.path, backup)
		let installed = false
		try {
			await fs.rename(stagedPath, plan.path)
			installed = true
			if (io.macHost) await registerMacHelper(plan.path, io.run)
		} catch (error) {
			try {
				if (installed) await fs.rename(plan.path, stagedPath)
				if (status === 'owned') await fs.rename(backup, plan.path)
			} catch (restoreError) {
				if (status !== 'owned') throw restoreError
				preserveBackup = true
				throw new AggregateError(
					[error, restoreError],
					`Could not replace or restore the launcher. The original is at ${backup}.`,
				)
			}
			throw error
		}
	} finally {
		if (!preserveBackup) await fs.rm(staging, { recursive: true, force: true })
	}
}

async function removeLauncher(plan, { fs, macHost, run }) {
	if (plan.kind === 'mac-app' && macHost)
		await registerMacHelper(plan.path, run, true)
	await fs.rm(plan.path, { recursive: true, force: true })
	if (plan.kind !== 'mac-app') await fs.rm(plan.iconPath, { force: true })
}

module.exports = {
	launcherIdentity,
	launcherName,
	launcherPlan,
	launcherStatus,
	pngToIco,
	removeLauncher,
	replaceLauncher,
	writeLauncher,
}
