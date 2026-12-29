/** @jsxImportSource @emotion/react */
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { createClientOnlyFn } from '@tanstack/react-start'
import {
	lazy,
	Suspense,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from 'react'
import {
	accountRailOrgSlug,
	workspaceHomeHref,
} from '#client/routes/account-rail.ts'
import type { SessionInfo } from '#client/session.ts'
import { orgResourcePath, orgSlugFromPathname } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { desktopAlerts } from '../desktop-shell.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import { isInMobileApp, isPurchasePath } from '../mobile-shell.ts'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { Stack } from './layout.tsx'

// Dynamic imports alone still put the native shell code in the Worker.
const MobileAppTabBar = lazy(
	createClientOnlyFn(() =>
		import('./mobile-app-tabs.tsx').then((module) => ({
			default: module.MobileAppTabBar,
		})),
	),
)
const loadMobileAppEvents = createClientOnlyFn(
	() => import('../mobile-app-events.ts'),
)

const subscribeClientOnly = () => () => {}

function needsMobileAppTabBar() {
	return isInMobileApp() || Boolean(desktopAlerts())
}

/** Bottom tabs for the phone app and Mac desktop alert hooks. Never SSR'd. */
export function MobileAppTabs({
	session,
	preview = false,
	...props
}: {
	session: SessionInfo
	person: string | null
	pathname: string
	/** Show the phone tabs in the UI gallery after hydration. */
	preview?: boolean
}) {
	const active = useSyncExternalStore(
		subscribeClientOnly,
		() => preview || needsMobileAppTabBar(),
		() => false,
	)
	const [recent, setRecent] = useState<string | null>(null)
	if (!active) return null
	const organizations = session.organizations ?? []
	// Chats and You belong to no workspace. Keep the tabs on the last one used.
	const pathOrg = orgSlugFromPathname(props.pathname)
	const here = organizations.find((o) => o.slug === pathOrg)?.slug
	if (here && here !== recent) setRecent(here)
	const slug = accountRailOrgSlug({
		orgSlug: here ?? recent,
		organizations,
		username: session.username,
	})
	const org = organizations.find((entry) => entry.slug === slug)
	return (
		<Suspense fallback={null}>
			<MobileAppTabBar
				{...props}
				session={session}
				appsHref={org?.role ? orgResourcePath(org.slug, 'apps') : null}
				waitingHref={
					slug ? routes.orgWaiting.href({ orgSlug: slug }) : '/account/waiting'
				}
				workspaceHref={workspaceHomeHref({
					slug: slug ?? session.username,
					personal: org?.personal ?? true,
					role: org?.role,
				})}
			/>
		</Suspense>
	)
}

/**
 * Listens to the phone: opened links, and this phone's push registration.
 * Only the app downloads this code.
 */
export function useMobileApp(person: string | null) {
	const router = useRouter()
	const client = useQueryClient()
	useResourceLifetime(() => {
		if (!isInMobileApp()) return () => {}
		let stop: (() => void) | undefined
		let ended = false
		loadMobileAppEvents().then(
			({ startMobileApp }) => {
				if (!ended) stop = startMobileApp(router, person, client)
			},
			(error: unknown) => console.warn('phone app code failed to load', error),
		)
		return () => {
			ended = true
			stop?.()
		}
	}, [router, person, client])
}

/** Stands in for pages that sell something, which the app does not do. */
export function AppPurchaseGate({
	pathname,
	children,
}: {
	pathname: string
	children: ReactNode
}) {
	const inApp = useInMobileApp()
	if (!inApp || !isPurchasePath(pathname)) return children
	return (
		<Stack
			align="center"
			gap="sm"
			css={{ margin: 'auto', padding: spacing.xl, textAlign: 'center' }}
		>
			<h1 css={{ margin: 0, fontSize: '1.35rem' }}>
				Plans aren’t available in the app
			</h1>
			<p css={{ margin: 0, color: colors.textMuted }}>
				You can’t view or change a plan here.
			</p>
		</Stack>
	)
}
