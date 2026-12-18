import type { CapacitorConfig } from '@capacitor/cli'

// The shell loads the live Kody website, like packages/desktop does. Website
// deploys update the UI; store releases only update the native shell.
const appUrl = process.env.KODY_MOBILE_APP_URL ?? 'https://kody.codes'

const config: CapacitorConfig = {
	appId: 'codes.kody.mobile',
	appName: 'Kody',
	webDir: 'www',
	appendUserAgent: 'KodyMobile/0',
	ios: {
		// Keep the page out from under the status bar and home indicator. The
		// website does not opt into viewport-fit=cover, so it can't pad itself.
		contentInset: 'always',
	},
	server: {
		url: appUrl,
		// No allowNavigation: Capacitor trusts those hosts with the native bridge.
		// Sign-in runs in the system auth session (KodyAuthPlugin); every other
		// origin opens in Safari.
		errorPath: 'offline.html',
	},
}

export default config
