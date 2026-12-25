/** @jsxImportSource @emotion/react */
import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { lazy, Suspense, useState, type ReactNode } from 'react'
import {
	accountRailOrgSlug,
	workspaceHomeHref,
} from '#client/routes/account-rail.ts'
import type { SessionInfo } from '#client/session.ts'
import { orgResourcePath, orgSlugFromPathname } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import { isInMobileApp, isPurchasePath } from '../mobile-shell.ts'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { Stack } from './layout.tsx'
import { useHydrated } from './use-hydrated.ts'

const MobileAppTabBar = lazy(() =>
	import('./mobile-app-tabs.tsx').then((module) => ({
		default: module.MobileAppTabBar,
	})),
)

type MobileAppTabsProps = {
	session: SessionInfo
	person: string | null
	pathname: string
}

/** The Mac uses the same module for alerts. A browser needs neither.
 * Mount it on the client so a quick navigation cannot change the active
 * tab while the lazy module is still hydrating the previous page. */
export function NativeAppControls(props: MobileAppTabsProps) {
	const hydrated = useHydrated()
	if (!hydrated || (!isInMobileApp() && !window.kodyDesktop?.alerts))
		return null
	return <MobileAppTabs {...props} />
}

export function MobileAppTabs({ session, ...props }: MobileAppTabsProps) {
	const organizations = session.organizations ?? []
	// Chats and You belong to no workspace. Keep the tabs on the last one used.
	const pathOrg = orgSlugFromPathname(props.pathname)
	const here = organizations.find((o) => o.slug === pathOrg)?.slug
	const [recent, setRecent] = useState<string | null>(null)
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
		import('../mobile-app-events.ts').then(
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
