const { Tray, Menu, nativeImage, nativeTheme } = require('electron')
const {
	readFileSync,
	writeFileSync,
	renameSync,
	mkdirSync,
} = require('node:fs')
const { join } = require('node:path')
const { createTrayIcon } = require('./tray-icon.cjs')

class DesktopPresence {
	constructor({ app, dialog, show, windows, changed, loginChanged }) {
		Object.assign(this, { app, dialog, show, windows, changed, loginChanged })
		this.background = false
		this.chosen = false
		this.launch = false
	}
	start() {
		if (!['darwin', 'win32'].includes(process.platform)) return
		this.path = join(this.app.getPath('userData'), 'presence.json')
		try {
			const saved = JSON.parse(readFileSync(this.path, 'utf8'))
			this.launch = process.platform === 'darwin' && saved?.launch === true
			this.chosen =
				saved?.chosen === true && typeof saved?.background === 'boolean'
			this.background = this.chosen && saved.background
		} catch (error) {
			if (error.code !== 'ENOENT' && !(error instanceof SyntaxError))
				throw error
			this.background = false
			this.chosen = false
		}
		this.tray = new Tray(createTrayIcon(nativeImage, nativeTheme))
		this.tray.setToolTip('Kody')
		this.tray.on('double-click', () => void this.show())
		this.themeListener = () => {
			if (!this.tray) return
			this.tray.setImage(createTrayIcon(nativeImage, nativeTheme))
		}
		nativeTheme.on('updated', this.themeListener)
		this.apply()
	}
	menuItems() {
		if (!this.tray) return []
		return [
			...(process.platform === 'darwin'
				? [
						{
							label: 'Open Kody at Login',
							type: 'checkbox',
							checked: this.launch,
							click: () => this.save(this.background, !this.launch),
						},
					]
				: []),
			{
				label: 'Run in background',
				type: 'checkbox',
				checked: this.background,
				click: () => this.setBackground(!this.background),
			},
		]
	}
	setBackground(value) {
		this.save(value, this.launch)
	}
	save(value, launch) {
		try {
			mkdirSync(this.app.getPath('userData'), { recursive: true })
			writeFileSync(
				`${this.path}.tmp`,
				JSON.stringify({ background: value, chosen: true, launch }),
				{ mode: 0o600 },
			)
			renameSync(`${this.path}.tmp`, this.path)
			const loginChanged = launch !== this.launch
			this.launch = launch
			if (loginChanged) this.loginChanged()
			this.background = value
			this.chosen = true
			this.apply()
			this.changed()
			if (!value && !loginChanged) void this.show()
		} catch (error) {
			this.dialog.showErrorBox(
				'Could not save background setting',
				error.message,
			)
		}
	}
	applyWindow(window) {
		if (process.platform === 'win32') window.setSkipTaskbar(this.background)
	}
	apply() {
		// Keep the tray available before removing the app's other entry point.
		this.tray.setContextMenu(
			Menu.buildFromTemplate([
				{ label: 'Open Kody', click: () => void this.show() },
				...this.menuItems(),
				{ type: 'separator' },
				{ label: 'Quit Kody', click: () => this.app.quit() },
			]),
		)
		for (const window of this.windows()) this.applyWindow(window)
		if (process.platform === 'darwin') {
			this.app.setActivationPolicy(this.background ? 'accessory' : 'regular')
		}
	}
	async onboard() {
		if (!this.tray || this.chosen) return
		const location = process.platform === 'darwin' ? 'menu bar' : 'system tray'
		const launcher = process.platform === 'darwin' ? 'Dock' : 'taskbar'
		const { response } = await this.dialog.showMessageBox({
			type: 'question',
			message: 'Keep Kody running in the background?',
			detail: `Keep local execution running with the window closed and the ${launcher} icon hidden. Open Kody, change this setting, or quit from the ${location}. Your computer must stay awake.`,
			buttons: ['Run in background', 'Keep in ' + launcher],
			defaultId: 0,
			cancelId: 1,
		})
		this.setBackground(response === 0)
	}
}
module.exports = { DesktopPresence }
