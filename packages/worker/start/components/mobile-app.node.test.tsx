import type * as React from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import type { SessionInfo } from '#client/session.ts'
import type { DesktopShell } from '../desktop-shell.ts'

let snapshotMode: 'client' | 'server' = 'client'

vi.mock('react', async (importOriginal) => ({
	...(await importOriginal<typeof React>()),
	useSyncExternalStore: (
		_subscribe: unknown,
		getSnapshot: () => unknown,
		getServerSnapshot?: () => unknown,
	) => (snapshotMode === 'server' ? getServerSnapshot?.() : getSnapshot()),
}))

const testSession: SessionInfo = {
	email: 'alex@example.com',
	emailVerified: true,
	emailVerificationDelivery: null,
	username: 'alex',
	avatarUrl: null,
	roles: ['user'],
	permissions: [],
	featureFlags: {} as SessionInfo['featureFlags'],
	organizations: [
		{
			slug: 'alex',
			displayName: 'Alex',
			personal: true,
			role: 'owner',
			avatarUrl: null,
		},
		{
			slug: 'acme',
			displayName: 'Acme',
			personal: false,
			role: 'admin',
			avatarUrl: null,
		},
	],
}

const mockMacAlerts: NonNullable<DesktopShell['alerts']> = {
	badge: async () => {},
	show: async () => 'shown',
}

function stubClientEnvironment({
	inMobileApp = false,
	kodyDesktop,
}: {
	inMobileApp?: boolean
	kodyDesktop?: Partial<DesktopShell>
} = {}) {
	vi.stubGlobal('document', {
		documentElement: {
			hasAttribute: (name: string) => name === 'data-kody-app' && inMobileApp,
		},
	})
	vi.stubGlobal('window', kodyDesktop ? { kodyDesktop } : {})
}

async function loadMobileAppWithSpy() {
	// Select the same Vite build as the React snapshot simulated above.
	vi.stubEnv('SSR', snapshotMode === 'server')
	let tabBarLoads = 0
	vi.doMock('./mobile-app-tabs.tsx', () => {
		tabBarLoads += 1
		return {
			MobileAppTabBar: ({
				waitingHref,
				workspaceHref,
			}: {
				waitingHref: string
				workspaceHref: string
			}) => (
				<div
					data-testid="mock-mobile-app-tab-bar"
					data-waiting-href={waitingHref}
					data-workspace-href={workspaceHref}
				/>
			),
		}
	})
	const { MobileAppTabs } = await import('./mobile-app.tsx')
	return {
		MobileAppTabs,
		getTabBarLoads: () => tabBarLoads,
	}
}

async function renderHtml(element: React.ReactElement) {
	const stream = await renderToReadableStream(element)
	await stream.allReady
	return new Response(stream).text()
}

afterEach(() => {
	snapshotMode = 'client'
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	vi.doUnmock('./mobile-app-tabs.tsx')
	vi.resetModules()
})

test('plain web browsers render nothing and do not load the mobile-app-tabs chunk', async () => {
	stubClientEnvironment({ inMobileApp: false })
	const { MobileAppTabs, getTabBarLoads } = await loadMobileAppWithSpy()

	const html = await renderHtml(
		<MobileAppTabs
			session={testSession}
			person="person-1"
			pathname="/@acme/-"
		/>,
	)

	expect(html).toBe('')
	expect(getTabBarLoads()).toBe(0)
})

test('non-Mac desktop shells without alerts do not load the mobile-app-tabs chunk', async () => {
	stubClientEnvironment({
		inMobileApp: false,
		kodyDesktop: { version: 1 },
	})
	const { MobileAppTabs, getTabBarLoads } = await loadMobileAppWithSpy()

	const html = await renderHtml(
		<MobileAppTabs
			session={testSession}
			person="person-1"
			pathname="/@acme/-"
		/>,
	)

	expect(html).toBe('')
	expect(getTabBarLoads()).toBe(0)
})

test('the phone app loads MobileAppTabBar with workspace and waiting links', async () => {
	stubClientEnvironment({ inMobileApp: true })
	const { MobileAppTabs, getTabBarLoads } = await loadMobileAppWithSpy()

	const html = await renderHtml(
		<MobileAppTabs
			session={testSession}
			person="person-1"
			pathname="/@acme/-"
		/>,
	)

	expect(getTabBarLoads()).toBe(1)
	expect(html).toContain('data-testid="mock-mobile-app-tab-bar"')
	expect(html).toContain('data-waiting-href="/@acme/-/waiting"')
	expect(html).toContain('data-workspace-href="/@acme/-/home"')
})

test('the Mac desktop app loads MobileAppTabBar for alert and dock badge hooks', async () => {
	stubClientEnvironment({
		inMobileApp: false,
		kodyDesktop: { version: 1, alerts: mockMacAlerts },
	})
	const { MobileAppTabs, getTabBarLoads } = await loadMobileAppWithSpy()

	const html = await renderHtml(
		<MobileAppTabs
			session={testSession}
			person="person-1"
			pathname="/@acme/-"
		/>,
	)

	expect(getTabBarLoads()).toBe(1)
	expect(html).toContain('data-testid="mock-mobile-app-tab-bar"')
})

test('SSR renders nothing and does not load MobileAppTabBar even when app globals exist', async () => {
	snapshotMode = 'server'
	stubClientEnvironment({
		inMobileApp: true,
		kodyDesktop: { version: 1, alerts: mockMacAlerts },
	})
	const { MobileAppTabs, getTabBarLoads } = await loadMobileAppWithSpy()

	const html = await renderHtml(
		<MobileAppTabs
			session={testSession}
			person="person-1"
			pathname="/@acme/-"
		/>,
	)

	expect(html).toBe('')
	expect(getTabBarLoads()).toBe(0)
})

test('desktopAlerts reads window.kodyDesktop.alerts safely across environments', async () => {
	const { desktopAlerts } = await import('../desktop-shell.ts')

	expect(desktopAlerts()).toBeUndefined()

	vi.stubGlobal('window', {})
	expect(desktopAlerts()).toBeUndefined()

	vi.stubGlobal('window', { kodyDesktop: { version: 1 } })
	expect(desktopAlerts()).toBeUndefined()

	vi.stubGlobal('window', {
		kodyDesktop: { version: 1, alerts: mockMacAlerts },
	})
	expect(desktopAlerts()).toBe(mockMacAlerts)
})
