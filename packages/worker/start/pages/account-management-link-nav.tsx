/** @jsxImportSource @emotion/react */
import {
	closeDetails,
	closeDetailsOnLinkClick,
	useCloseOnNavigation,
} from '../components/close-on-navigation.ts'
import type { CSSObject } from '@emotion/react'
import {
	Fragment,
	useContext,
	useRef,
	useState,
	type ReactNode,
	type ContextType,
	type PointerEvent,
} from 'react'
import type { AppLauncher } from '../app-launch.ts'
import { WorkspaceGuideContext } from '../workspace-guide.ts'
import { NavigationTip } from './workspace-navigation-guide.tsx'
import { IdentityIconMark } from '../components/identity-icon-mark.tsx'
import { SiteLink } from '../components/site-link.tsx'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { ExperimentBadge } from '../components/experiment-badge.tsx'
import { renderIcon, type IconName } from '../components/icon.tsx'
import {
	colors,
	radius,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'
import {
	accountRailGapBelowHeader,
	visuallyHiddenCss,
	hoverMq,
	siteHeaderHeight,
} from '#universal/styles/style-primitives.ts'
import {
	WorkspaceSwitcher,
	type WorkspaceSwitcherData,
} from '../components/workspace-switcher.tsx'

/** Account nav collapses to a wrapping row below this width. */
export const accountManagementNarrowMq = '@media (max-width: 600px)'

type AccountManagementLinkNavItem = {
	id?: string
	href: string
	label: string
	active: boolean
	icon?: IconName
	mark?: { name: string; iconUrl: string | null }
	launch?: ReturnType<AppLauncher['link']>
	/** Marks a feature that is still an experiment. */
	experiment?: boolean
	/** Names the item to `onReorder` in a group the person can rearrange. */
	reorderKey?: string
}

type AccountManagementLinkNavGroup = {
	disclosureIcon?: IconName
	note?: string
	label: string | null
	items: Array<AccountManagementLinkNavItem>
	/** Lets the person drag items, or press Alt+Up/Down, to set their order. */
	onReorder?: (keys: Array<string>) => void
}

type AccountManagementLinkNavProps = {
	mobileFooter?: ReactNode
	label: string
	/** Names whose settings these are: "Account", or "Workspace" plus `@slug`. */
	heading?: { eyebrow: string; name?: string }
	/** Draws the heading as the organization switcher (workspace rails). */
	workspaceSwitcher?: WorkspaceSwitcherData
	/**
	 * Where to render `workspaceSwitcher`. `drawer` keeps the mobile menu
	 * switcher when the desktop rail copy lives outside this component.
	 */
	workspaceSwitcherPlacement?: 'both' | 'rail' | 'drawer'
	groups: Array<AccountManagementLinkNavGroup>
	/**
	 * Names the open page in the phone menu bar when no link is selected,
	 * such as Settings in a personal organization, which has no rail link.
	 */
	currentFallback?: string
}

type AccountManagementInlineLinkNavProps = {
	label: string
	items: Array<AccountManagementLinkNavItem>
}

const railHeadingCss = {
	display: 'grid',
	gap: '0.1rem',
	padding: `0 ${spacing.sm} ${spacing.sm}`,
	margin: 0,
	minWidth: 0,
}

const railEyebrowCss = {
	fontSize: typography.fontSize.xs,
	fontWeight: 650,
	letterSpacing: '0.06em',
	textTransform: 'uppercase' as const,
	color: colors.textMuted,
}

const railNameCss = {
	fontWeight: 650,
	fontSize: typography.fontSize.base,
	color: colors.text,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
}

const railGroupLabelCss = {
	margin: 0,
	padding: `${spacing.md} ${spacing.sm} ${spacing.xs}`,
	fontSize: typography.fontSize.xs,
	fontWeight: 650,
	letterSpacing: '0.06em',
	textTransform: 'uppercase' as const,
	color: colors.textMuted,
}

const railGroupCss = {
	display: 'flex',
	flexDirection: 'column' as const,
	gap: '0.1rem',
}

function renderRailHeading(heading: AccountManagementLinkNavProps['heading']) {
	if (!heading) return null
	return (
		<p css={railHeadingCss} data-account-nav-heading>
			<span css={railEyebrowCss}>{heading.eyebrow}</span>
			{heading.name ? <span css={railNameCss}>{heading.name}</span> : null}
		</p>
	)
}

function renderRailGroups(
	groups: Array<AccountManagementLinkNavGroup>,
	linkCss: CSSObject,
	guide: ContextType<typeof WorkspaceGuideContext>,
) {
	const target = guide?.step?.target
	return groups.map((group, index) =>
		group.disclosureIcon ? (
			<details
				key={group.label}
				onToggle={(event) => {
					if (target === group.label && !event.currentTarget.open)
						guide?.show(null)
				}}
				open={group.label === target || group.items.some((item) => item.active)}
				css={{
					'& > summary': {
						...linkCss,
						listStyle: 'none',
						cursor: 'pointer',
						'&::-webkit-details-marker': { display: 'none' },
					},
					'& > summary > span:last-child': {
						marginLeft: 'auto',
						display: 'flex',
					},
					'&[open] > summary > span:last-child': { transform: 'rotate(90deg)' },
					'&[open] > summary': { color: colors.text },
					'& > div': {
						...railGroupCss,
						marginLeft: spacing.sm,
						borderLeft: '1px solid ' + colors.border,
						paddingLeft: spacing.xs,
					},
				}}
			>
				<summary title={group.label ?? undefined}>
					{renderIcon(group.disclosureIcon, { size: '1.05em' })}
					<span data-rail-label>{group.label}</span>
					<span data-rail-label aria-hidden="true">
						{renderIcon('chevron-right', { size: '0.8rem' })}
					</span>
				</summary>
				{target === group.label ? <NavigationTip /> : null}
				<div>{renderAccountNavLinks(group.items, linkCss)}</div>
			</details>
		) : (
			<div
				key={group.label ?? `group-${index}`}
				role={group.label ? 'group' : undefined}
				aria-label={group.label ?? undefined}
				css={[
					railGroupCss,
					index > 0 &&
						!group.label && {
							marginTop: spacing.sm,
							borderTop: '1px solid ' + colors.border,
							paddingTop: spacing.sm,
						},
				]}
			>
				{group.label ? (
					<p data-rail-section aria-hidden="true" css={railGroupLabelCss}>
						<span data-rail-label>{group.label}</span>
					</p>
				) : null}
				{group.note ? (
					<p
						css={{
							margin: 0,
							padding: `${spacing.xs} ${spacing.sm} ${spacing.sm}`,
							fontSize: typography.fontSize.sm,
							lineHeight: 1.4,
							color: colors.textMuted,
						}}
						data-rail-label
						data-testid="account-rail-group-note"
					>
						{group.note}
					</p>
				) : null}
				{group.onReorder ? (
					<ReorderableNavLinks
						items={group.items}
						linkCss={linkCss}
						onReorder={group.onReorder}
					/>
				) : (
					renderAccountNavLinks(group.items, linkCss, target)
				)}
			</div>
		),
	)
}

const reorderItemCss: CSSObject = {
	position: 'relative',
	'&::before': {
		content: '""',
		position: 'absolute',
		insetInline: spacing.sm,
		height: 2,
		borderRadius: 1,
		backgroundColor: colors.primary,
		pointerEvents: 'none',
		display: 'none',
	},
	'&[data-drop="before"]::before': { display: 'block', top: -1 },
	'&[data-drop="after"]::before': { display: 'block', bottom: -1 },
	// Keep the iOS link callout and text selection out of a hold.
	'& > a': { WebkitTouchCallout: 'none', userSelect: 'none' },
	'&[data-dragging]': {
		position: 'relative',
		zIndex: 1,
		opacity: 0.85,
		cursor: 'grabbing',
		'& > a': { backgroundColor: colors.surface },
	},
}

function moveKey(keys: Array<string>, key: string, to: number) {
	const next = keys.filter((other) => other !== key)
	next.splice(Math.max(0, Math.min(to, next.length)), 0, key)
	return next
}

/** Mouse drags start after this much movement. */
const mouseDragDistance = 4
/** Touch drags start after a still hold this long; moving first scrolls. */
const touchHoldMs = 350
const touchSlop = 8

type ReorderGesture = {
	pointerId: number
	key: string
	touch: boolean
	startX: number
	startY: number
	active: boolean
	timer: ReturnType<typeof setTimeout> | undefined
	element: HTMLElement
	list: HTMLElement
	stop: () => void
}

/**
 * The slot a pointer at `y` would drop into, counted in the current list:
 * before every item whose middle is below it.
 */
function slotAt(list: HTMLElement, y: number) {
	const items = list.querySelectorAll<HTMLElement>(
		':scope > [data-reorder-item]',
	)
	let slot = 0
	for (const item of items) {
		const box = item.getBoundingClientRect()
		if (y > box.top + box.height / 2) slot++
	}
	return slot
}

/**
 * Rail links the person can drag with a mouse, hold and drag on touch, or
 * move with Alt+Up/Down, into their own order. Pointer events rather than
 * native drag and drop, which links and touch screens don't reliably fire.
 */
function ReorderableNavLinks({
	items,
	linkCss,
	onReorder,
}: {
	items: Array<AccountManagementLinkNavItem>
	linkCss: CSSObject
	onReorder: (keys: Array<string>) => void
}) {
	const [dragging, setDragging] = useState<string | null>(null)
	// The slot the dragged item would land in: before item `index`.
	const [slot, setSlot] = useState<number | null>(null)
	const gesture = useRef<ReorderGesture | null>(null)
	// Window listeners outlive the render that started the gesture.
	const latestReorder = useRef(onReorder)
	useExternalInstanceSync(() => {
		latestReorder.current = onReorder
	}, [onReorder])
	// A refresh can remove the list mid-gesture: drop it with the list.
	useResourceLifetime(
		() => () => {
			const current = gesture.current
			if (!current) return
			gesture.current = null
			clearTimeout(current.timer)
			current.stop()
			current.element.style.transform = ''
		},
		[],
	)
	const keys = items.map((item) => item.reorderKey ?? item.href)
	const commit = (from: Array<string>, key: string, to: number) => {
		const next = moveKey(from, key, to)
		if (next.some((other, index) => other !== from[index]))
			latestReorder.current(next)
	}

	function end(drop: { y: number } | null) {
		const current = gesture.current
		if (!current) return
		gesture.current = null
		clearTimeout(current.timer)
		current.stop()
		current.element.style.transform = ''
		if (current.active) {
			// The pointer is released over a link; that click is the drop.
			const swallow = (event: MouseEvent) => {
				event.preventDefault()
				event.stopPropagation()
			}
			window.addEventListener('click', swallow, { capture: true, once: true })
			setTimeout(() => window.removeEventListener('click', swallow, true), 0)
			if (drop) {
				// Read the list as it is now: a refresh may have changed it.
				const latest = Array.from(
					current.list.querySelectorAll<HTMLElement>(
						':scope > [data-reorder-item]',
					),
					(item) => item.dataset.reorderKey ?? '',
				)
				const from = latest.indexOf(current.key)
				const to = slotAt(current.list, drop.y)
				if (from !== -1) commit(latest, current.key, to > from ? to - 1 : to)
			}
		}
		setDragging(null)
		setSlot(null)
	}

	function activate(current: ReorderGesture) {
		current.active = true
		setDragging(current.key)
		setSlot(slotAt(current.list, current.startY))
	}

	function start(event: PointerEvent<HTMLAnchorElement>, key: string) {
		if (event.button !== 0 || gesture.current) return
		const element = event.currentTarget.parentElement
		const list = element?.parentElement
		if (!element || !list) return
		const touch = event.pointerType !== 'mouse'
		const move = (next: globalThis.PointerEvent) => {
			const current = gesture.current
			if (!current || next.pointerId !== current.pointerId) return
			const dx = next.clientX - current.startX
			const dy = next.clientY - current.startY
			if (!current.active) {
				const distance = Math.hypot(dx, dy)
				if (current.touch) {
					// Moving before the hold ends is a scroll.
					if (distance > touchSlop) end(null)
					return
				}
				if (distance < mouseDragDistance) return
				activate(current)
			}
			next.preventDefault()
			// Measure where it sits, as the drop does, not where it's drawn.
			current.element.style.transform = ''
			const slot = slotAt(current.list, next.clientY)
			current.element.style.transform = `translateY(${dy}px)`
			setSlot(slot)
		}
		const up = (next: globalThis.PointerEvent) => {
			if (next.pointerId === gesture.current?.pointerId)
				end({ y: next.clientY })
		}
		const cancel = (next: globalThis.PointerEvent) => {
			if (next.pointerId === gesture.current?.pointerId) end(null)
		}
		// Once a touch drag starts, keep the page from scrolling under it.
		const holdScroll = (next: TouchEvent) => {
			if (gesture.current?.active) next.preventDefault()
		}
		const escape = (next: KeyboardEvent) => {
			if (next.key === 'Escape') end(null)
		}
		window.addEventListener('pointermove', move, { passive: false })
		window.addEventListener('pointerup', up)
		window.addEventListener('pointercancel', cancel)
		window.addEventListener('touchmove', holdScroll, { passive: false })
		window.addEventListener('keydown', escape)
		const current: ReorderGesture = {
			pointerId: event.pointerId,
			key,
			touch,
			startX: event.clientX,
			startY: event.clientY,
			active: false,
			timer: undefined,
			element,
			list,
			stop: () => {
				window.removeEventListener('pointermove', move)
				window.removeEventListener('pointerup', up)
				window.removeEventListener('pointercancel', cancel)
				window.removeEventListener('touchmove', holdScroll)
				window.removeEventListener('keydown', escape)
			},
		}
		if (touch)
			current.timer = setTimeout(() => {
				if (gesture.current === current) activate(current)
			}, touchHoldMs)
		gesture.current = current
	}

	return items.map((item, index) => {
		const key = keys[index]!
		const draggingThis = dragging === key
		return (
			<div
				key={item.href}
				data-reorder-item
				data-reorder-key={key}
				data-dragging={draggingThis || undefined}
				data-drop={
					dragging === null || draggingThis
						? undefined
						: slot === index
							? 'before'
							: slot === index + 1 && index === items.length - 1
								? 'after'
								: undefined
				}
				css={reorderItemCss}
			>
				<SiteLink
					{...navLinkProps(item)}
					aria-current={item.active ? 'page' : undefined}
					aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
					draggable={false}
					onPointerDown={(event) => start(event, key)}
					onContextMenu={(event) => {
						// A touch hold reorders instead of opening the link menu.
						if (gesture.current?.touch) event.preventDefault()
					}}
					onKeyDown={(event) => {
						if (
							!event.altKey ||
							event.shiftKey ||
							event.metaKey ||
							event.ctrlKey ||
							(event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
						)
							return
						event.preventDefault()
						commit(keys, key, index + (event.key === 'ArrowUp' ? -1 : 1))
					}}
					css={linkCss}
				>
					{renderNavLinkContent(item)}
				</SiteLink>
			</div>
		)
	})
}

/** `.account-nav a` — quiet link pills; only the current one goes green. */
const accountNavLinkCss: CSSObject = {
	position: 'relative',
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	padding: `${spacing.xs} ${spacing.sm}`,
	borderRadius: radius.md,
	color: colors.textMuted,
	fontWeight: 400,
	fontSize: typography.fontSize.base,
	textDecoration: 'none',
	transition: `color ${transitions.fast}, background-color ${transitions.fast}`,
	'& [data-icon]': {
		flex: 'none',
	},
	[hoverMq]: {
		'&:hover': {
			color: colors.text,
			backgroundColor: colors.surface,
			transition: 'none',
		},
	},
	'&[aria-current]': {
		fontWeight: 500,
		color: colors.primaryText,
		backgroundColor: colors.primarySoft,
	},
}

const accountMobileNavLinkCss: CSSObject = {
	...accountNavLinkCss,
	display: 'flex',
	alignItems: 'center',
	minHeight: '44px',
	padding: `${spacing.sm} ${spacing.md}`,
	borderRadius: '0.45rem',
}

const accountMobileMenuCss: CSSObject = {
	'[data-compact-mobile-nav] &': {
		position: 'static',
		'& > summary': {
			paddingInline: spacing.xs,
			gap: spacing.xs,
			'& [data-icon]': { maxWidth: 20, maxHeight: 20 },
			'& > span:last-child': {
				minWidth: 0,
				overflow: 'hidden',
				textOverflow: 'ellipsis',
				whiteSpace: 'nowrap',
			},
		},
		'& > summary [data-nav-heading]': visuallyHiddenCss,
	},
	display: 'none',
	position: 'relative',
	border: `1px solid ${colors.border}`,
	borderRadius: '0.75rem',
	background: colors.surface,
	'& > summary': {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.sm,
		minHeight: '44px',
		padding: `${spacing.sm} ${spacing.md}`,
		cursor: 'pointer',
		fontWeight: 650,
		color: colors.text,
		listStyle: 'none',
	},
	'& > summary::-webkit-details-marker': { display: 'none' },
	'& > summary::marker': { content: '""' },
	'& > summary [data-icon]': {
		flex: 'none',
		color: colors.textMuted,
	},
	'& > div': {
		position: 'absolute',
		top: '100%',
		insetInline: 0,
		zIndex: 1,
		maxHeight: '65dvh',
		overflowY: 'auto',
		border: `1px solid ${colors.border}`,
		borderRadius: '0.75rem',
		background: colors.surface,
	},
	'& nav': {
		display: 'grid',
		gap: '0.1rem',
		padding: `${spacing.sm} ${spacing.sm} ${spacing.sm}`,
	},
	[accountManagementNarrowMq]: {
		display: 'block',
	},
}

const accountMobileMenuCurrentCss: CSSObject = {
	color: colors.textMuted,
	fontWeight: 500,
	fontSize: typography.fontSize.base,
}

function navLinkProps(item: AccountManagementLinkNavItem) {
	return {
		href: item.href,
		resetScroll: item.mark ? true : undefined,
		reloadDocument: Boolean(item.launch),
		...item.launch,
	}
}

function renderNavLinkContent(item: AccountManagementLinkNavItem) {
	return (
		<>
			{item.mark ? (
				<IdentityIconMark
					name={item.mark.name}
					iconUrl={item.mark.iconUrl}
					size="rail"
				/>
			) : item.icon ? (
				renderIcon(item.icon, { size: '1.05em' })
			) : null}
			<span
				data-rail-label
				css={
					item.mark
						? {
								overflow: 'hidden',
								textOverflow: 'ellipsis',
								whiteSpace: 'nowrap',
							}
						: undefined
				}
				title={item.mark?.name}
			>
				{item.label}
				{item.experiment ? (
					<ExperimentBadge id={`experiment-rail-${item.href}`} superscript />
				) : null}
			</span>
		</>
	)
}

function renderAccountNavLinks(
	items: Array<AccountManagementLinkNavItem>,
	linkCss: CSSObject,
	target?: string,
) {
	return items.map((item) => (
		<Fragment key={item.href}>
			<SiteLink
				{...navLinkProps(item)}
				aria-current={item.active ? 'page' : undefined}
				css={linkCss}
			>
				{renderNavLinkContent(item)}
			</SiteLink>
			{target && item.id === target ? <NavigationTip /> : null}
		</Fragment>
	))
}

export function AccountManagementLinkNav(props: AccountManagementLinkNavProps) {
	const guide = useContext(WorkspaceGuideContext)
	const target = guide?.step?.target
	const closeOnNavigation = useCloseOnNavigation(closeDetails)
	{
		const current =
			props.groups
				.flatMap((group) => group.items)
				.find((item) => item.active) ??
			(props.currentFallback ? { label: props.currentFallback } : undefined)
		const switcherPlacement = props.workspaceSwitcherPlacement ?? 'both'
		const showRailSwitcher =
			Boolean(props.workspaceSwitcher) &&
			(switcherPlacement === 'both' || switcherPlacement === 'rail')
		const showDrawerSwitcher =
			Boolean(props.workspaceSwitcher) &&
			(switcherPlacement === 'both' || switcherPlacement === 'drawer')
		return (
			<>
				<nav
					aria-label={props.label}
					data-account-nav
					css={{
						// Normal flow reserves the full rail height in server-rendered HTML.
						height: '100%',
						width: '200px',
						[accountManagementNarrowMq]: {
							display: 'none',
						},
					}}
				>
					<div
						css={{
							// Sticks at the header bottom so natural and sticky
							// tops match (no short-list jump). Padding restores
							// the established long-list breathing room so the
							// first rail content lands at `accountRailContentTop`.
							position: 'sticky',
							top: siteHeaderHeight,
							paddingTop: accountRailGapBelowHeader,
							display: 'flex',
							flexDirection: 'column',
							gap: '0.1rem',
						}}
					>
						{showRailSwitcher && props.workspaceSwitcher ? (
							<WorkspaceSwitcher
								{...props.workspaceSwitcher}
								placement="rail"
							/>
						) : (
							renderRailHeading(props.heading)
						)}
						{renderRailGroups(props.groups, accountNavLinkCss, guide)}
					</div>
				</nav>
				<details
					css={accountMobileMenuCss}
					open={target ? true : undefined}
					onToggle={(event) => {
						if (target && !event.currentTarget.open) guide?.show(null)
					}}
					ref={closeOnNavigation}
					onClickCapture={closeDetailsOnLinkClick}
				>
					<summary>
						{renderIcon('menu', { size: '1.05em' })}
						<span data-nav-heading={current ? true : undefined}>
							{props.heading?.name ?? props.heading?.eyebrow ?? props.label}
						</span>
						{current ? (
							<span css={accountMobileMenuCurrentCss}>{current.label}</span>
						) : null}
					</summary>
					<div>
						<nav aria-label={props.label}>
							{showDrawerSwitcher && props.workspaceSwitcher ? (
								<WorkspaceSwitcher
									{...props.workspaceSwitcher}
									placement="drawer"
								/>
							) : null}
							{renderRailGroups(props.groups, accountMobileNavLinkCss, guide)}
						</nav>
						{props.mobileFooter}
					</div>
				</details>
			</>
		)
	}
}

/**
 * In-flow pill row for filters and other secondary link sets. Do not use
 * `AccountManagementLinkNav` for this — that component is the unique
 * `[data-account-nav]` rail rendered in the shell navigation column.
 */
export function AccountManagementInlineLinkNav(
	props: AccountManagementInlineLinkNavProps,
) {
	return (
		<nav
			aria-label={props.label}
			css={{
				display: 'flex',
				flexWrap: 'wrap',
				alignItems: 'center',
				gap: spacing.xs,
			}}
		>
			{props.items.map((item) => (
				<SiteLink
					key={item.href}
					href={item.href}
					aria-current={item.active ? 'page' : undefined}
					css={accountMobileNavLinkCss}
				>
					{item.label}
					{item.experiment ? (
						<ExperimentBadge id={`experiment-menu-${item.href}`} />
					) : null}
				</SiteLink>
			))}
		</nav>
	)
}
