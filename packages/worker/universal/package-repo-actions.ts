import type { ViewerListingInstall } from './community-public-types.ts'
export type PackageRepoForkAction = {
	/** Null when forking a package the viewer can read that has no listing. */
	listingId: string | null
	/**
	 * Set for a package the viewer can read without a listing (private, or
	 * shared with Read or more). Forks through the package, not a listing.
	 */
	source?: { username: string; kodyId: string } | null
	/**
	 * The viewer owns this package. Forking their own package is a side
	 * action, so Fork draws outlined and leaves the filled button to
	 * Publish changes or Open app.
	 */
	viewerIsOwner?: boolean
	trusted: boolean
	loggedIn: boolean
	loginHref: string
	viewerInstall: ViewerListingInstall | null
}

/**
 * Everything the repository action group can offer on any tab (Repo, Files,
 * Settings). Built on the server from the package page so each tab renders
 * the same group; null fields render nothing.
 */
export type PackageRepoActions = {
	/**
	 * Visitors on a listed package, or signed-in readers of a package with no
	 * listing. Owners never fork their own listing.
	 */
	fork: PackageRepoForkAction | null
	/** Owner: default-branch HEAD is ahead of the last publish. */
	publishHref: string | null
	/**
	 * Open app. Someone who may run the app (`app:execute`) gets
	 * `/@{user}/packages/{name}/open`, which hands off to the hosted origin
	 * (verified app custom hostname when one exists, else the kody.run
	 * subdomain). Everyone else gets that same hosted origin only when the
	 * app is approved for anonymous serving. Inline deployments use the path
	 * mount. There is no second host-labeled button.
	 */
	packageAppHref: string | null
	/**
	 * Reserved for settings/details that once showed a second hosted-origin
	 * link. Always null from `resolvePackageAppLinks`; Open app is the only
	 * control.
	 */
	packageAppOriginHref?: string | null
	/**
	 * Install as a desktop app: set with Open app when the app has its own
	 * hosted origin and the viewer's flag is enabled in the owner's org.
	 */
	packageAppInstall?: PackageAppInstallTarget | null
	/** The package's named apps, each with its own Open link and install. */
	packageNamedApps?: Array<{
		appId: string
		openHref: string
		install: PackageAppInstallTarget | null
	}>
	follow?: PackageRepoFollowAction | null
}

/** What the desktop shell needs to install one hosted package app. */
export type PackageAppInstallTarget = {
	owner: string
	packageName: string
	name: string
	/** The fallback name can be refined by the app's web manifest. */
	nameFromWebManifest?: boolean
	/** Initial allowed origin. Also allows Kody handoff/sign-in pages and handoff destinations, including custom domains. */
	appOrigin: string
	iconUrl: string | null
	/** `kody.app.desktop.icon` on the app origin, for the launcher. */
	installIconUrl?: string | null
	/** Null clears a publisher-declared item, not an item set by `menuBar.set`. Omission preserves either. */
	menuBar?: { path: string; tooltip?: string } | null
	desktop?: DesktopPackageAppSettings | null
}

type DesktopPackageAppSettings = {
	window?: {
		width?: number
		height?: number
		minWidth?: number
		minHeight?: number
		resizable?: boolean
		titleBarStyle?: 'default' | 'hidden' | 'hiddenInset'
	}
	backgroundColor?: string
	menu?: Array<
		| { label: string; path: string }
		| { type: 'separator' }
		| {
				role:
					| 'undo'
					| 'redo'
					| 'cut'
					| 'copy'
					| 'paste'
					| 'selectAll'
					| 'reload'
					| 'togglefullscreen'
		  }
	>
}

export type PackageRepoFollowAction = {
	kind: 'package' | 'repo'
	loggedIn: boolean
	loginHref: string
	repoHref: string
	following: boolean
}
export const PACKAGE_FOLLOW_PANEL_ID = 'package-follow-panel'
export const PACKAGE_FOLLOW_HASH = '#follow'
