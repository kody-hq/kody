import type { MobileShell } from './mobile-shell.ts'
import type { PackageAppInstallTarget } from '#universal/package-repo-actions.ts'

export type DesktopExecutionState = {
	name: string
	platform: string
	supported: boolean
	signedIn: boolean
	busy: boolean
	commandsEnabled: boolean | null
	hasSetup: boolean
	contextId: string | null
	running: boolean
	/** Who runs this machine's runner. Older desktop apps omit these fields. */
	runner?: {
		mode: 'desktop' | 'service' | 'external' | 'none'
		label: string
		canRestart: boolean
	} | null
	/** Daemon auto-update (the CLI's local policy); null when unknown. */
	autoUpdate?: boolean | null
	/** A registration the kody CLI already holds on this machine. */
	existingContext?: { id: string; name: string | null } | null
	needsVerification: boolean
	blocked: boolean
	onboardingSeen: boolean
	cliReady: boolean
	error: string | null
}
type DesktopPackageAppInstall = PackageAppInstallTarget & {
	/** Absolute URL on the app origin or the matching Kody Open app handoff. */
	openUrl: string
}
type DesktopInstalledPackageApp = {
	owner: string
	packageName: string
	name: string
}
/** Manage locally installed package apps from the main Kody window. */
export type DesktopAppsBridge = {
	/** Keeps app frames inside Kody and sends /open links to the browser. */
	embedded?: boolean
	install: (app: DesktopPackageAppInstall) => Promise<void>
	list: () => Promise<Array<DesktopInstalledPackageApp>>
	uninstall: (app: { owner: string; packageName: string }) => Promise<void>
}
export type DesktopExecutionBridge = {
	/** Sign-in approves in an app window when it can. Older apps omit this. */
	approvesInApp?: boolean
	commandsStatus: () => Promise<DesktopExecutionState>
	enableCommands: () => Promise<DesktopExecutionState>
	disableCommands: () => Promise<DesktopExecutionState>
	forgetSetup: () => Promise<DesktopExecutionState>
	getState: () => Promise<DesktopExecutionState>
	signIn: () => Promise<DesktopExecutionState>
	connect: (name: string) => Promise<DesktopExecutionState>
	start: () => Promise<DesktopExecutionState>
	stop: () => Promise<DesktopExecutionState>
	restart?: () => Promise<DesktopExecutionState>
	enableAutoUpdate?: () => Promise<DesktopExecutionState>
	disableAutoUpdate?: () => Promise<DesktopExecutionState>
	dismissOnboarding: () => Promise<DesktopExecutionState>
	completeOnboarding: () => Promise<DesktopExecutionState>
	takeMenuCommand?: () => Promise<DesktopMachineMenuCommand | null>
	onMenuCommand?: (callback: () => void) => () => void
}
export type DesktopMachineMenuCommand = 'pause' | 'resume' | 'update' | 'logs'
export type DesktopNavigationState = {
	platform: string
	integratedTitlebar: boolean
	canGoBack: boolean
	canGoForward: boolean
	url: string
	fullscreen: boolean
}
export type DesktopArchitectureState = {
	/** Node's `process.platform` for the desktop build. */
	platform: string
	arch: string
	native: string
	/** `switching` installs the native build through updates; the others need a manual download. */
	status: 'switching' | 'failed' | 'manual'
	downloadUrl: string
}
export type DesktopShell = {
	alerts?: {
		badge: (person: string | null, count: number) => Promise<void>
		show: (item: {
			person: string
			id: string
			title: string
			body: string
			url: string
			sound: boolean
			allowIdle: boolean
			deadline: number
		}) => Promise<'shown' | 'away' | 'unavailable' | 'foreground'>
	}
	version: 1
	/** Present when this build runs translated on a host with another architecture. */
	architecture?: {
		initialState?: DesktopArchitectureState | null
		/** Opens the native build's download in the default browser. */
		download: () => Promise<void>
		onChange: (
			callback: (state: DesktopArchitectureState | null) => void,
		) => () => void
	}
	execution?: DesktopExecutionBridge
	/** Older desktop shells omit this bridge. */
	apps?: DesktopAppsBridge
	authentication?: {
		signIn: (
			mode: 'login' | 'signup' | 'cli',
			adding?: boolean,
		) => Promise<void>
		cancel: () => Promise<void>
		supportsCliLogin?: boolean
	}
	navigation: {
		initialState?:
			| (DesktopNavigationState & { browserSections?: Array<string> })
			| null
		getState: () => Promise<DesktopNavigationState>
		back: () => Promise<DesktopNavigationState>
		forward: () => Promise<DesktopNavigationState>
		home: () => Promise<DesktopNavigationState>
		copyAddress: () => Promise<DesktopNavigationState>
		openInBrowser: () => Promise<DesktopNavigationState>
		onChange: (callback: (state: DesktopNavigationState) => void) => () => void
	}
}
export function desktopAlerts(): DesktopShell['alerts'] | undefined {
	return typeof window === 'undefined' ? undefined : window.kodyDesktop?.alerts
}

declare global {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface Window {
		kodyDesktop?: DesktopShell
		/** The Kody iOS and Android shell (packages/mobile). */
		kodyMobile?: MobileShell
	}
}
