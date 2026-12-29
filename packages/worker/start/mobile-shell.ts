import type { AppPushRegistration } from '#universal/app-push.ts'
import { freePricingCopyReleased } from '#universal/free-plan.ts'
import type { DesktopShell } from './desktop-shell.ts'

/**
 * What the Kody phone app (packages/mobile) offers the page. Installed apps
 * outlive website deploys, so everything past `version` is optional: check for
 * a part before using it, and never rename one.
 */
export type MobileShell = {
	version: 1
	/** Only shells with a main-frame-only native bridge can host apps. */
	embeddedApps?: boolean
	/** Opens a canonical package /open path in the system browser. */
	openAppInBrowser?: (path: string) => Promise<void>
	platform?: 'ios' | 'android'
	authentication?: DesktopShell['authentication']
	/** Missing when this build has no push service, such as a local Android build. */
	push?: {
		permission: () => Promise<'granted' | 'denied' | 'prompt'>
		/** Asks the person when needed. Rejects when they say no. */
		register: () => Promise<AppPushRegistration>
		/** The system settings page for Kody, for someone who said no earlier. */
		openSettings: () => Promise<void>
		setBadge: (count: number) => Promise<void>
	}
	/** Who is signed in, or null. The app keeps its widget in step. */
	setAccount?: (id: string | null) => Promise<void>
	haptics?: { tap: () => Promise<void> }
}

/**
 * The app asks the page to open a link (a tapped notification, a kody.codes
 * link) with a cancelable `kody:open` event. Unhandled ones load normally.
 */
export const mobileOpenEvent = 'kody:open'

/** A non-cancelable notification arrival, not a tap that opens a link. */
export const mobileNotificationEvent = 'kody:notification'

/** Android's back button, before it leaves the page. Cancel it when handled. */
export const mobileBackEvent = 'kody:back'

export function mobileShell(): MobileShell | undefined {
	return typeof window === 'undefined' ? undefined : window.kodyMobile
}

/** Set by public/page-init.js before first paint, so CSS can rely on it. */
export function isInMobileApp() {
	return document.documentElement.hasAttribute('data-kody-app')
}

/**
 * Apple and Google take a cut of plans sold inside an app and reject links
 * that work around them, so the app shows no prices and sells nothing.
 * public/styles.css hides the links to these pages.
 */
export function isPurchasePath(pathname: string) {
	return (
		// The pricing page sells nothing once it describes the Free plan.
		(!freePricingCopyReleased && /^\/pricing\/?$/.test(pathname)) ||
		/^\/(account|@[^/]+\/-)\/(billing|credits)(\/|$)/.test(pathname)
	)
}
