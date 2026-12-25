const { contextBridge, ipcRenderer } = require('electron')
const origin = process.argv
	.find((arg) => arg.startsWith('--kody-app-origin='))
	?.slice('--kody-app-origin='.length)

// Only the main Kody document gets this bridge, never an embedded frame or a
// sign-in provider. Machine controls expose fixed actions, never CLI arguments,
// filesystem access, tokens, or shell commands.
if (process.isMainFrame && location.origin === origin) {
	contextBridge.exposeInMainWorld('kodyDesktop', {
		version: 1,
		...(process.argv.includes('--kody-mac-alerts')
			? {
					alerts: {
						badge: (person, count) =>
							ipcRenderer.invoke('kody:alerts', 'badge', { person, count }),
						show: (input) => ipcRenderer.invoke('kody:alerts', 'show', input),
					},
				}
			: {}),
		...(process.argv.includes('--kody-browser-login')
			? {
					authentication: {
						signIn: async (mode, adding) => {
							const result = await ipcRenderer.invoke(
								'kody:authentication',
								mode,
								adding,
							)
							if (result?.error) throw new Error(result.error)
						},
						cancel: () => ipcRenderer.invoke('kody:authentication', 'cancel'),
						supportsCliLogin: true,
					},
				}
			: {}),
		apps: {
			embedded: true,
			install: (app) => ipcRenderer.invoke('kody:package-apps', 'install', app),
			list: () => ipcRenderer.invoke('kody:package-apps', 'list'),
			uninstall: (app) =>
				ipcRenderer.invoke('kody:package-apps', 'uninstall', app),
		},
		execution: {
			// Machine sign-in approves in an app window when the session allows.
			approvesInApp: true,
			commandsStatus: () =>
				ipcRenderer.invoke('kody:execution', 'commands-status'),
			enableCommands: () => ipcRenderer.invoke('kody:execution', 'commands-on'),
			disableCommands: () =>
				ipcRenderer.invoke('kody:execution', 'commands-off'),
			getState: () => ipcRenderer.invoke('kody:execution', 'state'),
			forgetSetup: () => ipcRenderer.invoke('kody:execution', 'forget'),
			signIn: () => ipcRenderer.invoke('kody:execution', 'sign-in'),
			connect: (name) => ipcRenderer.invoke('kody:execution', 'connect', name),
			start: () => ipcRenderer.invoke('kody:execution', 'start'),
			stop: () => ipcRenderer.invoke('kody:execution', 'stop'),
			restart: () => ipcRenderer.invoke('kody:execution', 'restart'),
			enableAutoUpdate: () =>
				ipcRenderer.invoke('kody:execution', 'auto-update-on'),
			disableAutoUpdate: () =>
				ipcRenderer.invoke('kody:execution', 'auto-update-off'),
			dismissOnboarding: () => ipcRenderer.invoke('kody:execution', 'dismiss'),
			completeOnboarding: () =>
				ipcRenderer.invoke('kody:execution', 'complete'),
			// The native Machine menu asks the page to pause, resume, update, or
			// show the log; the page takes the request so a reload cannot repeat it.
			takeMenuCommand: () => ipcRenderer.invoke('kody:machine-menu'),
			onMenuCommand: (callback) => {
				const listener = () => callback()
				ipcRenderer.on('kody:machine-menu', listener)
				return () => ipcRenderer.removeListener('kody:machine-menu', listener)
			},
		},
		architecture: {
			initialState: ipcRenderer.sendSync('kody:architecture-initial-state'),
			download: () => ipcRenderer.invoke('kody:architecture-download'),
			onChange: (callback) => {
				const listener = (_event, state) => callback(state)
				ipcRenderer.on('kody:architecture-state', listener)
				return () =>
					ipcRenderer.removeListener('kody:architecture-state', listener)
			},
		},
		navigation: {
			initialState: ipcRenderer.sendSync('kody:navigation-initial-state'),
			getState: () => ipcRenderer.invoke('kody:navigation', 'state'),
			back: () => ipcRenderer.invoke('kody:navigation', 'back'),
			forward: () => ipcRenderer.invoke('kody:navigation', 'forward'),
			home: () => ipcRenderer.invoke('kody:navigation', 'home'),
			copyAddress: () => ipcRenderer.invoke('kody:navigation', 'copy-address'),
			openInBrowser: () =>
				ipcRenderer.invoke('kody:navigation', 'open-browser'),
			onChange: (callback) => {
				const listener = (_event, state) => callback(state)
				ipcRenderer.on('kody:navigation-state', listener)
				return () =>
					ipcRenderer.removeListener('kody:navigation-state', listener)
			},
		},
	})
}
