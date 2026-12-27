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
	let tabBarLoads = 0
	vi.doMock('./mobile-app-tabs.tsx', () => {
		tabBarLoads += 1
		return {
			MobileAppTabBar: ({
				appsHref,
				waitingHref,
				workspaceHref,
			}: {
				appsHref: string | null
				waitingHref: string
				workspaceHref: string
			}) => (
				<div
					data-testid="mock-mobile-app-tab-bar"
					data-apps-href={appsHref}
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

test('the phone app links Apps, Workspace and Waiting to the active workspace', async () => {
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
	expect(html).toContain('data-apps-href="/@acme/-/apps"')
	expect(html).toContain('data-waiting-href="/@acme/-/waiting"')
	expect(html).toContain('data-workspace-href="/@acme/-/home"')
})

test('the web gallery loads phone tabs only after hydration', async () => {
	stubClientEnvironment()
	const { MobileAppTabs, getTabBarLoads } = await loadMobileAppWithSpy()
	const preview = (
		<MobileAppTabs
			preview
			session={testSession}
			person={null}
			pathname="/@acme/-/apps"
		/>
	)

	snapshotMode = 'server'
	expect(await renderHtml(preview)).toBe('')
	expect(getTabBarLoads()).toBe(0)

	snapshotMode = 'client'
	expect(await renderHtml(preview)).toContain('data-apps-href="/@acme/-/apps"')
	expect(getTabBarLoads()).toBe(1)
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
