/** @jsxImportSource @emotion/react */
import { useInboxRooms } from '../chat-inbox-live.ts'
import { lazy, Suspense, useState } from 'react'
import { showAlertsEvent, type MobileAlert } from '../mobile-alerts.ts'
import { useMatches, useRouter } from '@tanstack/react-router'
import { useMacAlerts, useMacSettings } from './mac-notifications.tsx'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isFeatureFlagEnabled } from '#client/feature-flags.ts'
import type { SessionInfo } from '#client/session.ts'
import { inboxUnreadCount } from '#universal/chat-inbox.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { chatInboxQuery, inboxPollMs } from '../chat-inbox-query.ts'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { mobileShell } from '../mobile-shell.ts'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { renderIcon, type IconName } from './icon.tsx'
import { SiteLink } from './site-link.tsx'

const AlertPanel = lazy(() =>
	import('./mobile-alert-panel.tsx').then((m) => ({
		default: m.MobileAlertPanel,
	})),
)
type Tab = {
	id: 'chat' | 'waiting' | 'apps' | 'workspace' | 'you'
	label: string
	icon: IconName
	href: string
}

function activeTab(pathname: string): Tab['id'] {
	if (/^\/(account|@[^/]+\/-)\/chat(\/|$)/.test(pathname)) return 'chat'
	if (/^\/(account|@[^/]+\/-)\/waiting(\/|$)/.test(pathname)) return 'waiting'
	if (/^\/@[^/]+\/-\/apps(\/|$)/.test(pathname)) return 'apps'
	return /^\/account(\/|$)/.test(pathname) ? 'you' : 'workspace'
}

/** The tab bar itself, in its own file to keep it off the homepage. */
export function MobileAppTabBar({
	session,
	person,
	pathname,
	appsHref,
	waitingHref,
	workspaceHref,
}: {
	session: SessionInfo
	person: string | null
	pathname: string
	appsHref: string | null
	waitingHref: string
	workspaceHref: string
}) {
	const inApp = useInMobileApp()
	const mac = useMacAlerts()
	const { enabled } = useMacSettings(mac ? person : null)
	const router = useRouter()
	const client = useQueryClient()
	useResourceLifetime(() => {
		if (!mac || !person || !enabled) return () => {}
		let ended = false
		let close: (() => void) | undefined
		void import('../desktop-alerts.ts')
			.then(({ connectDesktopAlerts }) => {
				if (!ended)
					close = connectDesktopAlerts(
						mac,
						person,
						client,
						(href) => void router.navigate({ href }),
					)
			})
			.catch((error: unknown) =>
				console.warn('Could not start Mac notifications', error),
			)
		return () => {
			ended = true
			close?.()
		}
	}, [mac, person, enabled, router, client])
	useResourceLifetime(
		() => () => {
			void mac?.badge(null, 0)
		},
		[mac],
	)
	const [panel, setPanel] = useState<{ person: string; item?: MobileAlert }>()
	useResourceLifetime(() => {
		function open(event: Event) {
			if ((inApp || mac) && person)
				setPanel({ person, item: (event as CustomEvent<MobileAlert>).detail })
		}
		window.addEventListener(showAlertsEvent, open)
		return () => window.removeEventListener(showAlertsEvent, open)
	}, [inApp, mac, person])
	const inbox = useQuery({
		...chatInboxQuery(person, {}),
		enabled:
			Boolean(inApp || mac) &&
			person !== null &&
			isFeatureFlagEnabled(session, 'kody-chat'),
		refetchInterval: inboxPollMs,
		refetchIntervalInBackground: Boolean(mac),
		retry: false,
	})
	const unread = inboxUnreadCount(useInboxRooms(person, inbox.data?.rooms))
	const known = inbox.data !== undefined
	useExternalInstanceSync(() => {
		if (mac) void mac.badge(person, unread)
		if (known)
			void mobileShell()
				?.push?.setBadge(unread)
				.catch(() => {}) // A missing badge is not worth an error.
	}, [known, unread, mac, person])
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
			href: waitingHref,
		},
		...(appsHref
			? [
					{
						id: 'apps' as const,
						label: 'Apps',
						icon: 'apps' as const,
						href: appsHref,
					},
				]
			: []),
		{
			id: 'workspace',
			label: 'Workspace',
			icon: 'briefcase',
			href: workspaceHref,
		},
		{ id: 'you', label: 'You', icon: 'user', href: routes.account.href() },
	]
	// Follow the rendered matches, including a pending history destination.
	const renderedPath = useMatches({
		select: (matches) => matches.at(-1)?.pathname,
	})
	const active = activeTab(renderedPath ?? pathname)
	return (
		<>
			{panel && person === panel.person ? (
				<Suspense fallback={null}>
					<AlertPanel
						person={person}
						initial={panel.item}
						close={() => setPanel(undefined)}
					/>
				</Suspense>
			) : null}
			<nav
				aria-label="App"
				data-app-tabs
				css={{
					display: 'none',
					position: 'fixed',
					insetInline: 0,
					bottom: 0,
					zIndex: 30,
					gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))`,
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
						aria-current={tab.id === active ? 'page' : false}
						onClick={(event) => {
							if (
								!inApp ||
								event.metaKey ||
								event.ctrlKey ||
								event.shiftKey ||
								event.altKey
							)
								return
							void mobileShell()?.haptics?.tap()
							if (
								router.state.isLoading ||
								router.state.resolvedLocation?.href !== tab.href
							)
								return
							event.preventDefault()
							window.scrollTo({
								top: 0,
								behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
									? 'instant'
									: 'smooth',
							})
						}}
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
							'&[aria-current="page"]': { color: colors.primaryText },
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
		</>
	)
}
