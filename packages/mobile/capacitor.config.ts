import type { CapacitorConfig } from '@capacitor/cli'
import { KeyboardResize } from '@capacitor/keyboard'

// The shell loads the live Kody website, like packages/desktop does. Website
// deploys update the UI; store releases only update the native shell.
const appUrl = process.env.KODY_MOBILE_APP_URL ?? 'https://kody.codes'

const config: CapacitorConfig = {
	appId: 'codes.kody.mobile',
	appName: 'Kody',
	webDir: 'www',
	appendUserAgent: 'KodyMobile/0',
	// Kody's phone frame (start/components/mobile-app.tsx) pads for the status
	// bar and home indicator itself, so the web view fills the whole screen.
	ios: { contentInset: 'never' },
	plugins: {
		SystemBars: { initialViewportFitValueHint: 'cover' },
		// Only here to remove iOS's form bar. CapacitorView.swift and Android's
		// own insets make room for the keyboard.
		Keyboard: { resize: KeyboardResize.None },
		// Foreground deliveries use the in-app toast. Android also treats "list"
		// as a request to display a second system notification.
		PushNotifications: { presentationOptions: [] },
	},
	server: {
		url: appUrl,
		// The app opens on conversations, not the marketing page.
		appStartPath: '/account/chat',
		// No allowNavigation: Capacitor trusts those hosts with the native bridge.
		// Outside links open in the browser. Sandboxed package apps only run
		// as subframes and never need bridge access.
		errorPath: 'offline.html',
	},
}

export default config
