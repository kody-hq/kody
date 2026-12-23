/** @jsxImportSource @emotion/react */
import { useQuery } from '@tanstack/react-query'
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
import { chatInboxQuery } from '../chat-inbox-query.ts'
import { useExternalInstanceSync } from '../lib/primitives.ts'
import { mobileShell } from '../mobile-shell.ts'
import { useInMobileApp } from '../use-in-mobile-app.ts'
import { renderIcon, type IconName } from './icon.tsx'
import { SiteLink } from './site-link.tsx'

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

/** The tab bar itself, in its own file to keep it off the homepage. */
export function MobileAppTabBar({
	session,
	person,
	pathname,
	waitingHref,
	workspaceHref,
}: {
	session: SessionInfo
	person: string | null
	pathname: string
	waitingHref: string
	workspaceHref: string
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
		{
			id: 'workspace',
			label: 'Workspace',
			icon: 'briefcase',
			href: workspaceHref,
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
