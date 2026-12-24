/** @jsxImportSource @emotion/react */
import { Fragment, type KeyboardEvent } from 'react'
import { workspaceSwitchHref } from '#client/routes/account-rail.ts'
import { actorColor } from '#universal/collaboration-color.ts'
import {
	orderOrganizations,
	orgIdentity,
	type OrganizationSummary,
} from '#universal/org-pages.ts'
import { routes } from '#universal/routes.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { BrandContextMenu } from './brand-context-menu.tsx'
import { Button } from './button.tsx'
import { ControlTooltip } from './control-tooltip.tsx'
import { renderIcon } from './icon.tsx'
import { KodyMark } from './kody-mark.tsx'
import { Menu, MenuContent, MenuLinkItem, MenuTrigger } from './menu.tsx'
import { SiteLink } from './site-link.tsx'
import { UserAvatar } from './user-avatar.tsx'
import {
	switcherOrganizations,
	useWorkspaceMenu,
	type WorkspaceSwitcherData,
} from './workspace-switcher.tsx'

export const organizationRailMq = '@media (min-width: 1280px)'
export const organizationRailWidth = 60
const tileSize = 38
const tileInset = (organizationRailWidth - tileSize) / 2

export function OrganizationTitle({ data }: { data: WorkspaceSwitcherData }) {
	const { current } = switcherOrganizations(data)
	const identity = orgIdentity(current, data)
	return (
		<span
			data-org-title
			title={identity.handle}
			css={{
				display: 'none',
				[organizationRailMq]: { display: 'block' },
				minWidth: 0,
				paddingInlineStart: spacing.sm,
				overflow: 'hidden',
				whiteSpace: 'nowrap',
				textOverflow: 'ellipsis',
				font: `680 ${typography.fontSize['2xl']}/1.15 ${typography.fontFamilyDisplay}`,
				letterSpacing: '-0.025em',
			}}
		>
			{current.personal ? 'Personal' : identity.name}
		</span>
	)
}

/** Keep the current tile visible on deep links and when the rail reappears. */
function revealCurrentTile(link: HTMLAnchorElement | null) {
	const list = link?.parentElement
	if (!link || !list) return
	const observer = new ResizeObserver(() => {
		if (!list.clientHeight) return
		// Scroll only this list, leaving the workspace and page position alone.
		const top = link.offsetTop
		if (
			top < list.scrollTop ||
			top + link.offsetHeight > list.scrollTop + list.clientHeight
		) {
			list.scrollTop = top - (list.clientHeight - link.offsetHeight) / 2
		}
	})
	observer.observe(list)
	return () => observer.disconnect()
}

function moveTileFocus(event: KeyboardEvent<HTMLAnchorElement>) {
	if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
	const link = event.currentTarget
	const list = link.parentElement
	if (!list) return
	const links = Array.from(list.querySelectorAll('a'))
	const index = links.indexOf(link)
	let next: number
	switch (event.key) {
		case 'ArrowDown':
			next = (index + 1) % links.length
			break
		case 'ArrowUp':
			next = (index + links.length - 1) % links.length
			break
		case 'Home':
			next = 0
			break
		case 'End':
			next = links.length - 1
			break
		default:
			return
	}
	event.preventDefault()
	links[next]?.focus()
}

function OrganizationTile({
	org,
	data,
}: {
	org: OrganizationSummary
	data: WorkspaceSwitcherData
}) {
	const identity = orgIdentity(org, data)
	const name = org.personal ? 'Personal' : identity.name
	const label = name === identity.handle ? name : `${name} (${identity.handle})`
	const selected = org.slug === data.currentSlug
	return (
		<ControlTooltip
			side="right"
			trigger={
				<SiteLink
					ref={selected ? revealCurrentTile : undefined}
					href={workspaceSwitchHref(data.switchTarget, org)}
					aria-current={selected}
					aria-label={label}
					onKeyDown={moveTileFocus}
					css={tileCss}
				>
					<UserAvatar
						variant="tile"
						size={tileSize}
						displayName={identity.avatarName}
						avatarUrl={identity.avatarUrl}
						tint={actorColor(org.slug)}
						twoLetters={!org.personal}
					/>
				</SiteLink>
			}
		>
			{label}
		</ControlTooltip>
	)
}

function OrganizationActions({ inviteCount }: { inviteCount: number }) {
	const {
		menuActions,
		setOpen,
		triggerRef,
		inviteCount: invites,
	} = useWorkspaceMenu(inviteCount)
	return (
		<Menu actionsRef={menuActions} onOpenChange={setOpen}>
			<MenuTrigger
				ref={triggerRef}
				render={
					<Button
						variant="ghost"
						iconOnly
						aria-label="Add organization"
						title="Add organization"
						css={{
							flexShrink: 0,
							width: tileSize,
							height: tileSize,
							border: `1px dashed ${colors.border}`,
							borderRadius: radius.xl,
							marginBlock: `${spacing.sm} ${spacing.md}`,
							color: colors.textMuted,
							'&:hover, &[aria-expanded=true]': {
								color: colors.primaryText,
								borderColor: 'currentColor',
								background: colors.primarySoftest,
							},
						}}
					/>
				}
			>
				{renderIcon('plus', { size: '16px' })}
			</MenuTrigger>
			<MenuContent
				aria-label="Organization actions"
				side="right"
				sideOffset={14}
			>
				<MenuLinkItem href={routes.accountOrganizationsNew.href()}>
					{renderIcon('plus')}Create organization
				</MenuLinkItem>
				<MenuLinkItem href={`${routes.accountOrganizations.href()}#invites`}>
					{renderIcon('mail')}Invites{invites > 0 ? ` (${invites})` : null}
				</MenuLinkItem>
				<MenuLinkItem href={routes.accountOrganizations.href()}>
					{renderIcon('settings')}Manage organizations
				</MenuLinkItem>
			</MenuContent>
		</Menu>
	)
}

export function OrganizationRail({
	data,
	showAdminLink,
}: {
	data: WorkspaceSwitcherData
	showAdminLink?: boolean
}) {
	// Grant-only orgs (shared work, no membership) have no workspace to open;
	// they stay on the Organizations page.
	const organizations = switcherOrganizations(data).organizations.filter(
		(org) => org.role !== null,
	)
	return (
		<nav
			aria-label="Organizations"
			css={{
				display: 'none',
				[organizationRailMq]: { display: 'flex' },
				flexDirection: 'column',
				alignItems: 'center',
				position: 'sticky',
				top: 'var(--desktop-toolbar-height, 0px)',
				width: organizationRailWidth,
				height: 'calc(100dvh - var(--desktop-toolbar-height, 0px))',
				maxHeight: '100%',
				background: `color-mix(in srgb, ${colors.text} 3%, ${colors.background})`,
				'@media (prefers-color-scheme: dark)': {
					background: `color-mix(in srgb, ${colors.background} 82%, black)`,
				},
				boxShadow: `inset -1px 0 ${colors.borderSubtle}`,
				zIndex: 10,
			}}
		>
			<BrandContextMenu>
				<SiteLink
					href="/"
					aria-label="Kody home"
					css={{
						display: 'grid',
						placeItems: 'center',
						flexShrink: 0,
						width: tileSize,
						height: `calc(${tileSize}px + 2 * ${spacing.md})`,
						color: colors.text,
					}}
				>
					<KodyMark size={22} />
				</SiteLink>
			</BrandContextMenu>
			<div
				css={{
					position: 'relative',
					display: 'flex',
					flexDirection: 'column',
					alignItems: 'center',
					width: '100%',
					overflowY: 'auto',
					overscrollBehavior: 'contain',
					scrollbarWidth: 'none',
					paddingBlock: spacing.sm,
					gap: spacing.md,
				}}
			>
				{orderOrganizations(organizations).map((org) => (
					<Fragment key={org.slug}>
						<OrganizationTile org={org} data={data} />
						{org.personal ? (
							<div
								aria-hidden="true"
								css={{
									width: 30,
									height: 1,
									flexShrink: 0,
									background: colors.border,
								}}
							/>
						) : null}
					</Fragment>
				))}
			</div>
			<OrganizationActions inviteCount={data.inviteCount} />
			{showAdminLink ? (
				<div
					css={{
						display: 'grid',
						justifyItems: 'center',
						alignSelf: 'stretch',
						flexShrink: 0,
						marginBlockStart: 'auto',
						borderTop: `1px solid ${colors.borderSubtle}`,
						paddingBlock: spacing.md,
					}}
				>
					<ControlTooltip
						side="right"
						trigger={
							<SiteLink
								href={routes.adminUsers.href()}
								aria-label="Admin"
								css={tileCss}
							>
								{renderIcon('shield', { size: '20px' })}
							</SiteLink>
						}
					>
						Admin
					</ControlTooltip>
				</div>
			) : null}
		</nav>
	)
}

const tileCss = {
	display: 'grid',
	placeItems: 'center',
	flexShrink: 0,
	position: 'relative',
	width: tileSize,
	height: tileSize,
	scrollMarginBlock: spacing.sm,
	borderRadius: radius.xl,
	textDecoration: 'none',
	background: colors.surface,
	color: colors.textMuted,
	boxShadow: `inset 0 0 0 1px ${colors.borderSubtle}`,
	'&:hover:not([aria-current=true], [aria-current=page])': {
		outline: `2px solid ${colors.border}`,
		outlineOffset: 2,
	},
	'&:is([aria-current=true], [aria-current=page])': {
		boxShadow: `0 0 0 2px ${colors.background}, 0 0 0 4px ${colors.primary}`,
		'&::before': {
			content: '""',
			position: 'absolute',
			left: -tileInset,
			width: 3,
			height: 20,
			background: colors.primary,
			borderRadius: '0 4px 4px 0',
		},
	},
	'&:focus-visible': { outline: `2px solid ${colors.text}`, outlineOffset: 4 },
} as const
