/** @jsxImportSource @emotion/react */
import { matchQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { toast } from '#client/toast.ts'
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
import { useReorderGesture } from '../lib/reorder-gesture.ts'
import { useResourceLifetime } from '../lib/primitives.ts'
import { updateOrganizationOrder } from '#start/server/account-mutations'
import { invalidateShellQueries, shellQueriesKey } from '../shell-query.ts'
import { accountManagementNarrowMq } from '../pages/account-management-link-nav.tsx'
import {
	switcherOrganizations,
	useWorkspaceMenu,
	type WorkspaceSwitcherData,
} from './workspace-switcher.tsx'

export const organizationRailWidth = 60
/** Phones get a slimmer strip with smaller tiles. */
export const organizationRailNarrowWidth = 48
const tileSize = 38
const narrowTileSize = 32
const tileInset = (organizationRailWidth - tileSize) / 2
const narrowTileInset = (organizationRailNarrowWidth - narrowTileSize) / 2
const slide = '240ms cubic-bezier(.22,1,.36,1)'

export function OrganizationTitle({ data }: { data: WorkspaceSwitcherData }) {
	const { current } = switcherOrganizations(data)
	const identity = orgIdentity(current, data)
	return (
		<span
			data-org-title
			title={identity.handle}
			css={{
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

const tilesSelector = '[data-org-tiles]'

/** Keep the current tile visible on deep links and when the rail reappears. */
function revealCurrentTile(link: HTMLAnchorElement | null) {
	const list = link?.closest<HTMLElement>(tilesSelector)
	if (!link || !list) return
	const observer = new ResizeObserver(() => {
		if (!list.clientHeight) return
		// Scroll only this list, leaving the workspace and page position alone.
		const top =
			link.getBoundingClientRect().top -
			list.getBoundingClientRect().top +
			list.scrollTop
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
	const list = link.closest(tilesSelector)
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

type TileHandleProps = ReturnType<
	ReturnType<typeof useReorderGesture>['handleProps']
>

function OrganizationTile({
	org,
	data,
	handle,
}: {
	org: OrganizationSummary
	data: WorkspaceSwitcherData
	/** Drag and Alt+Up/Down handlers when the tile can be reordered. */
	handle?: TileHandleProps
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
					{...handle}
					onKeyDown={(event) => {
						handle?.onKeyDown(event)
						if (!event.defaultPrevented) moveTileFocus(event)
					}}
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
							width: 'var(--org-tile)',
							height: 'var(--org-tile)',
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

/**
 * The person's own order for their team organizations: shown at once, saved
 * to their account, and kept until the refreshed shell lists it.
 */
function useOrganizationOrder(organizations: Array<OrganizationSummary>) {
	const queryClient = useQueryClient()
	const actorKey = useRouteContext({
		strict: false,
		select: (context) => context.actorKey ?? null,
	})
	// The order to show over the shell's until the shell lists it.
	const [pending, setPending] = useState<Array<string> | null>(null)
	const latest = useRef(0)
	// After a failed refresh: stop waiting for the next shell load.
	const awaitingLoad = useRef<(() => void) | null>(null)
	function stopAwaitingLoad() {
		awaitingLoad.current?.()
		awaitingLoad.current = null
	}
	useResourceLifetime(() => stopAwaitingLoad, [])
	/** Retire the kept order at the next successful shell load. */
	function retireAtNextLoad(attempt: number) {
		stopAwaitingLoad()
		awaitingLoad.current = queryClient.getQueryCache().subscribe((event) => {
			if (
				event.type !== 'updated' ||
				event.action.type !== 'success' ||
				!matchQuery({ queryKey: shellQueriesKey(actorKey) }, event.query)
			)
				return
			stopAwaitingLoad()
			if (attempt === latest.current) setPending(null)
		})
	}
	// Refresh the shell; true once it lists what the server has.
	const refresh = () =>
		invalidateShellQueries(queryClient, actorKey, { throwOnError: true }).then(
			() => true,
			() => false,
		)
	const save = useMutation({
		gcTime: 0,
		// One save at a time, in order, so an older order can't land last.
		scope: { id: 'organization-order' },
		mutationFn: ({ slugs }: { slugs: Array<string>; attempt: number }) =>
			updateOrganizationOrder({ data: { slugs } }),
		// Here rather than per call: a later mutate replaces those callbacks.
		onSuccess: async (_result, { attempt }) => {
			const fresh = await refresh()
			if (attempt !== latest.current) return
			// Keep the saved order shown until the shell next loads.
			if (fresh) setPending(null)
			else retireAtNextLoad(attempt)
		},
		onError: async (error, { attempt }) => {
			await refresh()
			if (attempt !== latest.current) return
			setPending(null)
			toast.error(
				error instanceof Error
					? error.message
					: 'Unable to save the organization order.',
			)
		},
	})
	const ordered = pending
		? [...organizations].sort(
				(left, right) => rank(pending, left.slug) - rank(pending, right.slug),
			)
		: organizations
	function reorder(slugs: Array<string>) {
		const attempt = ++latest.current
		stopAwaitingLoad()
		setPending(slugs)
		save.mutate({ slugs, attempt })
	}
	return { ordered, reorder }
}

/** Position in `slugs`; ones it doesn't name keep their place after them. */
function rank(slugs: Array<string>, slug: string) {
	const index = slugs.indexOf(slug)
	return index === -1 ? slugs.length : index
}

export function OrganizationRail({
	data,
	homeHref,
	tucked,
	tools,
}: {
	data: WorkspaceSwitcherData
	homeHref: string
	/** Search and the account menu, shown at the foot of the strip. */
	tools?: ReactNode
	/** On phones, slide the strip out of view: the page is a detail screen. */
	tucked?: boolean
}) {
	// Grant-only orgs are omitted from the tiles but remain in the dropdown.
	const organizations = orderOrganizations(
		switcherOrganizations(data).organizations.filter(
			(org) => org.role !== null,
		),
	)
	const personal = organizations.find((org) => org.personal)
	const { ordered, reorder } = useOrganizationOrder(
		organizations.filter((org) => !org.personal),
	)
	const keys = ordered.map((org) => org.slug)
	const gesture = useReorderGesture({ keys, onReorder: reorder })
	return (
		<nav
			aria-label="Organizations"
			data-tucked={tucked || undefined}
			css={{
				display: 'flex',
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
				'--org-tile': `${tileSize}px`,
				'--org-tile-inset': `${tileInset}px`,
				[accountManagementNarrowMq]: {
					'--org-tile': `${narrowTileSize}px`,
					'--org-tile-inset': `${narrowTileInset}px`,
					width: organizationRailNarrowWidth,
					// Clear of the phone app's tab bar, which covers the screen's foot.
					height:
						'calc(100dvh - var(--desktop-toolbar-height, 0px) - var(--app-tabs-height, 0px))',
					// Beside both the navigation bar and the page.
					gridRow: '1 / -1',
					transition: `transform ${slide}, visibility 0s`,
					'&[data-tucked]': {
						transform: 'translateX(-100%)',
						// Out of the tab order once it has left.
						visibility: 'hidden',
						transition: `transform ${slide}, visibility 0s 240ms`,
					},
					'@media (prefers-reduced-motion: reduce)': {
						'&, &[data-tucked]': { transition: 'none' },
					},
				},
			}}
		>
			<BrandContextMenu>
				<SiteLink
					href={homeHref}
					aria-label="Kody home"
					css={{
						display: 'grid',
						placeItems: 'center',
						flexShrink: 0,
						width: 'var(--org-tile)',
						height: `calc(var(--org-tile) + 2 * ${spacing.md})`,
						color: colors.text,
					}}
				>
					<KodyMark size={22} />
				</SiteLink>
			</BrandContextMenu>
			<div
				data-org-tiles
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
				{personal ? (
					<>
						<OrganizationTile org={personal} data={data} />
						<div
							aria-hidden="true"
							css={{
								width: 30,
								height: 1,
								flexShrink: 0,
								background: colors.border,
							}}
						/>
					</>
				) : null}
				<div data-org-tile-list css={tileListCss}>
					{ordered.map((org, index) => (
						<div
							key={org.slug}
							data-reorder-item
							data-reorder-key={org.slug}
							data-dragging={gesture.dragging === org.slug || undefined}
							data-drop={gesture.dropAt(org.slug, index)}
							css={tileItemCss}
						>
							<OrganizationTile
								org={org}
								data={data}
								handle={gesture.handleProps(org.slug, index)}
							/>
						</div>
					))}
				</div>
			</div>
			<OrganizationActions inviteCount={data.inviteCount} />
			{tools ? (
				<div
					data-org-rail-tools
					css={{
						flexShrink: 0,
						// The foot of the strip, however few tiles sit above.
						marginTop: 'auto',
						display: 'flex',
						flexDirection: 'column',
						alignItems: 'center',
						gap: spacing.xs,
						width: '100%',
						paddingBlock: spacing.sm,
						borderTop: `1px solid ${colors.borderSubtle}`,
					}}
				>
					{tools}
				</div>
			) : null}
		</nav>
	)
}

const tileListCss = {
	display: 'flex',
	flexDirection: 'column',
	alignItems: 'center',
	gap: spacing.md,
} as const

const tileItemCss = {
	position: 'relative',
	display: 'grid',
	flexShrink: 0,
	'&::before': {
		content: '""',
		position: 'absolute',
		left: 0,
		right: 0,
		height: 2,
		borderRadius: 1,
		backgroundColor: colors.primary,
		pointerEvents: 'none',
		display: 'none',
	},
	'&[data-drop="before"]::before': {
		display: 'block',
		top: `calc(${spacing.md} / -2 - 1px)`,
	},
	'&[data-drop="after"]::before': {
		display: 'block',
		bottom: `calc(${spacing.md} / -2 - 1px)`,
	},
	// Keep the iOS link callout and text selection out of a hold.
	'& a': { WebkitTouchCallout: 'none', userSelect: 'none' },
	'&[data-dragging]': {
		zIndex: 1,
		opacity: 0.85,
		cursor: 'grabbing',
	},
} as const

const tileCss = {
	display: 'grid',
	placeItems: 'center',
	flexShrink: 0,
	position: 'relative',
	width: 'var(--org-tile)',
	height: 'var(--org-tile)',
	[accountManagementNarrowMq]: {
		'& > :is(img, span)': { width: '100%', height: '100%', fontSize: 13 },
	},
	scrollMarginBlock: spacing.sm,
	borderRadius: radius.xl,
	textDecoration: 'none',
	background: colors.surface,
	color: colors.textMuted,
	boxShadow: `inset 0 0 0 1px ${colors.borderSubtle}`,
	'&:hover:not([aria-current=true])': {
		outline: `2px solid ${colors.border}`,
		outlineOffset: 2,
	},
	'&[aria-current=true]': {
		boxShadow: `0 0 0 2px ${colors.background}, 0 0 0 4px ${colors.primary}`,
		'&::before': {
			content: '""',
			position: 'absolute',
			left: 'calc(-1 * var(--org-tile-inset))',
			width: 3,
			height: 20,
			background: colors.primary,
			borderRadius: '0 4px 4px 0',
		},
	},
	'&:focus-visible': { outline: `2px solid ${colors.text}`, outlineOffset: 4 },
} as const
