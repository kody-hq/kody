/** @jsxImportSource @emotion/react */
import { Global } from '@emotion/react'
import { useQuery } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import {
	accountRailOrgSlug,
	workspaceHomeHref,
} from '#client/routes/account-rail.ts'
import type { SessionInfo } from '#client/session.ts'
import { authuserParam, stripAccountHint } from '#universal/authuser-link.ts'
import { inboxUnreadCount } from '#universal/chat-inbox.ts'
import { orgSlugFromPathname } from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { chatInboxQuery } from '../chat-inbox-query.ts'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { syncMobilePush } from '../mobile-push.ts'
import {
	inMobileApp,
	isInMobileApp,
	isPurchasePath,
	mobileBackEvent,
	mobileOpenEvent,
	mobileShell,
	purchaseLinkSelector,
} from '../mobile-shell.ts'
import { appChromeFrame } from './app-chrome-frame.ts'
import { renderIcon, type IconName } from './icon.tsx'
import { Stack } from './layout.tsx'
import { SiteLink } from './site-link.tsx'

const narrow = '@media (max-width: 600px)'
const tabsHeight = '3.5rem'
const typing =
	':is(textarea, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=button], [type=submit])):focus'

const subscribe = () => () => {}
export function useInMobileApp() {
	return useSyncExternalStore(subscribe, isInMobileApp, () => false)
}

/**
 * The frame around every page in the phone app: room for the status bar and
 * home indicator, and the bottom tabs. It is all CSS under `data-kody-app`, so
 * the server renders the same HTML for the app and the website.
 */
export function MobileAppFrame() {
	return (
		<>
			<Global
				styles={{
					// Only a phone on its side has these insets, in the app or not.
					body: {
						paddingInline:
							'env(safe-area-inset-left, 0px) env(safe-area-inset-right, 0px)',
					},
					...appChromeFrame(inMobileApp),
					[inMobileApp]: {
						'--desktop-toolbar-height': 'env(safe-area-inset-top, 0px)',
						'--app-frame-min-height': '0px',
						'--app-tabs-height': '0px',
						// The app is not a document: no rubber-band past its frame,
						// no gray flash on every tap.
						overscrollBehavior: 'none',
						WebkitTapHighlightColor: 'transparent',
						WebkitTextSizeAdjust: '100%',
					},
					[`${inMobileApp} body`]: {
						display: 'flex',
						flexDirection: 'column',
						minHeight: '100dvh',
						boxSizing: 'border-box',
						paddingBottom: 'var(--app-tabs-height)',
						overscrollBehavior: 'none',
					},
					[`${inMobileApp} [data-app-status-bar]`]: { display: 'block' },
					[`${inMobileApp} [data-app-frame]`]: { flex: 1, minHeight: 0 },
					[`${inMobileApp} [data-workspace-layout]`]: { minHeight: 0 },
					[`${inMobileApp} [data-site-footer]`]: { display: 'none' },
					[`${inMobileApp} :is(${purchaseLinkSelector})`]: { display: 'none' },
					[narrow]: {
						[`${inMobileApp}:has([data-app-tabs])`]: {
							'--app-tabs-height': `calc(${tabsHeight} + env(safe-area-inset-bottom, 0px))`,
						},
						[`${inMobileApp} [data-app-tabs]`]: { display: 'grid' },
						// An open conversation or the keyboard needs the room more.
						[`${inMobileApp}:has([data-app-immersive=room]), ${inMobileApp}:has(${typing})`]:
							{ '--app-tabs-height': '0px' },
						[`${inMobileApp}:has([data-app-immersive=room]) [data-app-tabs], ${inMobileApp}:has(${typing}) [data-app-tabs]`]:
							{ display: 'none' },
						[`${inMobileApp}:has([data-app-immersive]) [data-workspace-layout] > aside`]:
							{ display: 'none' },
						[`${inMobileApp}:has([data-app-immersive]) [data-workspace-layout][data-workspace-files]`]:
							{ gridTemplateRows: 'minmax(0, 1fr)' },
						// The tabs already say "Kody": fold the brand row into the
						// sections menu so every page starts one row higher.
						[`${inMobileApp} [data-workspace-layout] > aside > div`]: {
							flexDirection: 'row-reverse',
							alignItems: 'center',
							height: 'auto',
						},
						[`${inMobileApp} [data-rail-header] > :first-child`]: {
							display: 'none',
						},
						[`${inMobileApp} [data-rail-header]`]: {
							paddingInlineStart: 0,
							paddingBlock: spacing.sm,
						},
						// Name the page you are on, not the menu.
						[`${inMobileApp} [data-account-navigation] summary:has(> span + span) > span:first-of-type`]:
							{ display: 'none' },
						[`${inMobileApp} [data-account-navigation] summary > span`]: {
							color: colors.text,
							whiteSpace: 'nowrap',
							overflow: 'hidden',
							textOverflow: 'ellipsis',
						},
						[`${inMobileApp} [data-workspace-scroll]`]: {
							flex: '1 1 0',
							minWidth: 0,
							paddingBlock: spacing.sm,
						},
					},
				}}
			/>
			<div
				data-app-status-bar
				css={{
					display: 'none',
					position: 'sticky',
					top: 0,
					flexShrink: 0,
					height: 'var(--desktop-toolbar-height, 0px)',
					zIndex: 100,
					background: colors.background,
				}}
			/>
		</>
	)
}

type Tab = {
	id: 'chat' | 'waiting' | 'workspace' | 'you'
	label: string
	icon: IconName
	href: string
}

function activeTab(pathname: string): Tab['id'] {
	if (/^\/(account|@[^/]+\/-)\/chat(\/|$)/.test(pathname)) return 'chat'
	if (/^\/(account|@[^/]+\/-)\/waiting(\/|$)/.test(pathname)) return 'waiting'
	return /^\/account(\/|$)/.test(pathname) ? 'you' : 'workspace'
}

/** Bottom tabs for the phone app. The website never shows them. */
export function MobileAppTabs({
	session,
	person,
	pathname,
}: {
	session: SessionInfo
	person: string | null
	pathname: string
}) {
	const inApp = useInMobileApp()
	const inbox = useQuery({
		...chatInboxQuery(person, {}),
		enabled:
			inApp && person !== null && isFeatureFlagEnabled(session, 'kody-chat'),
		refetchInterval: 30_000,
		retry: false,
	})
	const unread = inboxUnreadCount(inbox.data?.rooms ?? [])
	const known = inbox.data !== undefined
	useExternalInstanceSync(() => {
		if (known)
			void mobileShell()
				?.push?.setBadge(unread)
				.catch(() => {}) // A missing badge is not worth an error.
	}, [known, unread])
	const organizations = session.organizations ?? []
	// Chats and You belong to no workspace. Keep the tabs on the last one used.
	const pathOrg = orgSlugFromPathname(pathname)
	const here = organizations.find((o) => o.slug === pathOrg)?.slug
	const [recent, setRecent] = useState<string | null>(null)
	if (here && here !== recent) setRecent(here)
	const slug = accountRailOrgSlug({
		// The server renders once, so `recent` alone would not match on hydration.
		orgSlug: here ?? recent,
		organizations,
		username: session.username,
	})
	const org = organizations.find((entry) => entry.slug === slug)
	const tabs: Array<Tab> = [
		{
			id: 'chat',
			label: 'Chats',
			icon: 'message',
			href: routes.accountChat.href(),
		},
		{
			id: 'waiting',
			label: 'Waiting',
			icon: 'inbox',
			href: slug
				? routes.orgWaiting.href({ orgSlug: slug })
				: '/account/waiting',
		},
		{
			id: 'workspace',
			label: 'Workspace',
			icon: 'briefcase',
			href: workspaceHomeHref({
				slug: slug ?? session.username,
				personal: org?.personal ?? true,
				role: org?.role,
			}),
		},
		{ id: 'you', label: 'You', icon: 'user', href: routes.account.href() },
	]
	const active = activeTab(pathname)
	return (
		<nav
			aria-label="App"
			data-app-tabs
			css={{
				display: 'none',
				position: 'fixed',
				insetInline: 0,
				bottom: 0,
				zIndex: 30,
				gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
				boxSizing: 'border-box',
				height: 'var(--app-tabs-height)',
				paddingBottom: 'env(safe-area-inset-bottom, 0px)',
				background: colors.surface,
				borderTop: `1px solid ${colors.borderSubtle}`,
				userSelect: 'none',
			}}
		>
			{tabs.map((tab) => (
				<SiteLink
					key={tab.id}
					href={tab.href}
					aria-current={tab.id === active ? 'page' : undefined}
					onClick={() => void mobileShell()?.haptics?.tap()}
					css={{
						display: 'flex',
						flexDirection: 'column',
						alignItems: 'center',
						justifyContent: 'center',
						gap: spacing.xs,
						color: colors.textMuted,
						textDecoration: 'none',
						fontSize: '0.6875rem',
						fontWeight: 600,
						'&[aria-current]': { color: colors.primaryText },
					}}
				>
					<span css={{ position: 'relative', display: 'flex' }}>
						{renderIcon(tab.icon, { size: '1.4rem' })}
						{tab.id === 'chat' && unread > 0 ? (
							<span
								css={{
									position: 'absolute',
									top: -4,
									insetInlineStart: '60%',
									minWidth: 17,
									height: 17,
									boxSizing: 'border-box',
									paddingInline: spacing.xs,
									borderRadius: radius.full,
									background: colors.danger,
									color: 'white',
									fontSize: '0.625rem',
									lineHeight: '17px',
									textAlign: 'center',
									fontVariantNumeric: 'tabular-nums',
									fontFamily: typography.fontFamily,
								}}
								aria-label={`${unread} unread`}
							>
								{unread > 99 ? '99+' : unread}
							</span>
						) : null}
					</span>
					{tab.label}
				</SiteLink>
			))}
		</nav>
	)
}

/** Listens to the phone: opened links, and this phone's push registration. */
export function useMobileApp(person: string | null) {
	const router = useRouter()
	useResourceLifetime(() => {
		function open(event: Event) {
			const target = new URL(
				(event as CustomEvent<{ url: string }>).detail.url,
				location.origin,
			)
			if (target.origin !== location.origin) return
			const hint = target.searchParams.get(authuserParam)
			// Someone else's notification needs the server's account switch.
			if (!person || (hint && hint !== person)) return
			event.preventDefault()
			target.search = stripAccountHint(target)
			void router.navigate({
				href: target.pathname + target.search + target.hash,
			})
		}
		// "New tab" would leave the app for a browser that is not signed in.
		function keepInApp(event: MouseEvent) {
			const link =
				event.target instanceof Element
					? event.target.closest<HTMLAnchorElement>('a[target=_blank]')
					: null
			if (link && !link.download && link.origin === location.origin)
				link.removeAttribute('target')
		}
		// Escape already closes whatever is on top, in every overlay we have.
		function back(event: Event) {
			if (
				!document.querySelector(
					':is([role=dialog], [role=alertdialog], [role=menu], [role=listbox])[data-open]',
				)
			)
				return
			event.preventDefault()
			const target = document.activeElement ?? document.body
			target.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
			)
		}
		window.addEventListener(mobileBackEvent, back)
		window.addEventListener(mobileOpenEvent, open)
		if (isInMobileApp()) document.addEventListener('click', keepInApp, true)
		return () => {
			window.removeEventListener(mobileBackEvent, back)
			window.removeEventListener(mobileOpenEvent, open)
			document.removeEventListener('click', keepInApp, true)
		}
	}, [router, person])
	useResourceLifetime(() => {
		mobileShell()
			?.setAccount?.(person)
			.catch((error: unknown) =>
				console.warn('phone account sync failed', error),
			)
		const sync = () => {
			if (document.hidden) return
			syncMobilePush(person).catch((error: unknown) =>
				console.warn('phone notification sync failed', error),
			)
		}
		sync()
		// Permission can change in Settings while the app is in the background.
		document.addEventListener('visibilitychange', sync)
		return () => document.removeEventListener('visibilitychange', sync)
	}, [person])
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
