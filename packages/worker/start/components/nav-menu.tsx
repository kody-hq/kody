/** @jsxImportSource @emotion/react */
import {
	dismissOpenPopoverPanel,
	isPopoverOpen,
	showPopoverPanel,
} from '#client/popover-open.ts'
import type { CSSObject } from '@emotion/react'
import { type ReactNode, useCallback, useRef, useState } from 'react'
import { useCloseOnNavigation } from './close-on-navigation.ts'
import { SiteLink } from './site-link.tsx'
import { renderIcon } from './icon.tsx'
import {
	colors,
	shadows,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	pageGutter,
	layoutMaxWidths,
} from '#universal/styles/style-primitives.ts'

export type NavMenuItem = {
	href: string
	name: string
	description: string
	/** 40px decorative visual; shrinks to 32px in the mobile menu. */
	visual?: ReactNode
}

export type NavMenuGroup = {
	id: string
	label: string
	items: ReadonlyArray<NavMenuItem>
}

type Props = {
	/** Unique per menu: drives the popover id and CSS anchor name. */
	id: string
	label: string
	/** Marks the trigger current for any pathname under this prefix. */
	pathPrefix: string
	/** Link the label separately from the disclosure arrow. */
	labelHref?: string
	overview?: { href: string; label: string }
	/**
	 * A flat list, or categories for menus too long to show at once: a category
	 * rail beside its links on desktop, nested disclosures on mobile.
	 */
	content:
		| { items: ReadonlyArray<NavMenuItem> }
		| { groups: ReadonlyArray<NavMenuGroup> }
	currentPathname: string
	mobile?: boolean
}

/**
 * Header dropdown: hover-to-open popover on desktop, `<details>` disclosure
 * in the mobile menu.
 */
export function NavMenu(props: Props) {
	const panelId = `${props.id}-navigation`
	const anchorName = `--${props.id}-navigation`
	const [open, setOpen] = useState(false)
	const [chosenGroupId, setChosenGroupId] = useState<string | null>(null)
	const panel = useRef<HTMLDivElement>(null)
	const trigger = useRef<HTMLButtonElement>(null)
	const lastPointerType = useRef<string>('mouse')
	const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
		undefined,
	)
	function cancelClose() {
		clearTimeout(closeTimer.current)
	}
	function openOnHover() {
		cancelClose()
		showPopoverPanel(panel.current)
	}
	function closeAfterLeaving() {
		cancelClose()
		closeTimer.current = setTimeout(() => {
			if (!panel.current?.contains(document.activeElement)) {
				dismissOpenPopoverPanel(panel.current)
			}
		}, 180)
	}
	const triggerRef = useCallback((node: HTMLButtonElement | null) => {
		trigger.current = node
		if (!node) return
		return () => {
			trigger.current = null
			clearTimeout(closeTimer.current)
		}
	}, [])
	const mobile = useRef<HTMLDetailsElement>(null)
	const closeMenus = useCallback(() => {
		clearTimeout(closeTimer.current)
		dismissOpenPopoverPanel(panel.current)
		if (mobile.current) mobile.current.open = false
	}, [])
	const mobileRef = useCloseOnNavigation(closeMenus, { ref: mobile })
	const panelRef = useCloseOnNavigation(closeMenus, { ref: panel })

	function itemGrid(items: ReadonlyArray<NavMenuItem>) {
		return (
			<div
				css={
					'items' in props.content || !props.mobile
						? [gridCss, twoColumnCss]
						: gridCss
				}
			>
				{items.map((item) => (
					<SiteLink
						key={item.href}
						href={item.href}
						aria-current={
							props.currentPathname === item.href ? 'page' : undefined
						}
						css={itemCss}
					>
						{item.visual ? (
							<span aria-hidden="true" css={visualCss}>
								{item.visual}
							</span>
						) : null}
						<span>
							<strong>{item.name}</strong>
							{/* Hidden so the link is named by the item alone. An
							    aria-label here would also match form-field lookups
							    such as the Email input. */}
							<small aria-hidden="true">{item.description}</small>
						</span>
					</SiteLink>
				))}
			</div>
		)
	}

	function mobileGroups(groups: ReadonlyArray<NavMenuGroup>) {
		return groups.map((group) => (
			<details key={group.id} css={mobileGroupCss}>
				<summary>
					{group.label}{' '}
					<span aria-hidden="true">
						{renderIcon('chevron-down', { size: '1rem' })}
					</span>
				</summary>
				{itemGrid(group.items)}
			</details>
		))
	}

	function desktopGroups(groups: ReadonlyArray<NavMenuGroup>) {
		const activeGroup =
			groups.find((group) => group.id === chosenGroupId) ??
			groups.find((group) =>
				group.items.some((item) => item.href === props.currentPathname),
			) ??
			groups[0]
		return (
			<div css={groupsCss}>
				<div css={railCss}>
					{groups.map((group) => (
						// oxlint-disable-next-line kody-custom/prefer-shared-button -- category row styled as a menu item
						<button
							key={group.id}
							type="button"
							aria-expanded={group === activeGroup}
							aria-controls={`${panelId}-${group.id}`}
							onPointerEnter={(event) => {
								if (event.pointerType === 'mouse') setChosenGroupId(group.id)
							}}
							onClick={() => setChosenGroupId(group.id)}
							css={railButtonCss}
						>
							{group.label}
							<span aria-hidden="true">
								{renderIcon('chevron-right', { size: '.85rem' })}
							</span>
						</button>
					))}
				</div>
				{/* Every group shares one grid cell so the panel keeps its size
				    while the pointer moves down the rail. */}
				<div css={groupStackCss}>
					{groups.map((group) => (
						<div
							key={group.id}
							id={`${panelId}-${group.id}`}
							role="group"
							aria-label={group.label}
							css={{
								gridArea: '1 / 1',
								visibility: group === activeGroup ? undefined : 'hidden',
							}}
						>
							{itemGrid(group.items)}
						</div>
					))}
				</div>
			</div>
		)
	}

	function links() {
		const { content, overview } = props
		return (
			<>
				{overview ? (
					<SiteLink
						href={overview.href}
						aria-current={
							props.currentPathname === overview.href ? 'page' : undefined
						}
						css={overviewCss}
					>
						<span>{overview.label}</span>
						<span aria-hidden="true">↗</span>
					</SiteLink>
				) : null}
				<div css={overview ? dividerCss : undefined}>
					{'items' in content
						? itemGrid(content.items)
						: props.mobile
							? mobileGroups(content.groups)
							: desktopGroups(content.groups)}
				</div>
			</>
		)
	}
	const current =
		props.currentPathname === props.labelHref ||
		props.currentPathname === props.pathPrefix ||
		props.currentPathname.startsWith(`${props.pathPrefix}/`)
	const toggleLabel = props.labelHref ? `${props.label} menu` : undefined
	if (props.mobile) {
		const menu = (
			<details ref={mobileRef} id={`${panelId}-mobile`} css={mobileCss}>
				<summary aria-label={toggleLabel}>
					{!props.labelHref && props.label}
					<span aria-hidden="true">
						{renderIcon('chevron-down', { size: '1rem' })}
					</span>
				</summary>
				{links()}
			</details>
		)
		return props.labelHref ? (
			<div css={mobileSplitCss}>
				<SiteLink href={props.labelHref}>{props.label}</SiteLink>
				{menu}
			</div>
		) : (
			menu
		)
	}
	return (
		<div
			css={{ anchorName, display: 'flex', alignItems: 'center' }}
			onPointerEnter={(event) => {
				if (event.pointerType === 'mouse') openOnHover()
			}}
			onPointerLeave={(event) => {
				if (event.pointerType === 'mouse') closeAfterLeaving()
			}}
			onFocusCapture={cancelClose}
			onBlur={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget))
					closeAfterLeaving()
			}}
			onKeyDown={(event) => {
				if (event.key === 'Escape' && isPopoverOpen(panel.current)) {
					event.preventDefault()
					dismissOpenPopoverPanel(panel.current)
					trigger.current?.focus()
				}
			}}
		>
			{props.labelHref ? (
				<SiteLink
					href={props.labelHref}
					onClick={closeMenus}
					data-current={current || open ? '' : undefined}
					css={[triggerCss, { textDecoration: 'none' }]}
				>
					{props.label}
				</SiteLink>
			) : null}
			{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- nav menu trigger styled as a nav link */}
			<button
				ref={triggerRef}
				onPointerDown={(event) => {
					lastPointerType.current = event.pointerType
				}}
				onClick={(event) => {
					// Mouse hover devices: suppress the native popover toggle and open
					// on hover instead. Touch taps must keep toggle behavior even when
					// the device also reports `(hover: hover)`.
					if (event.detail > 0 && lastPointerType.current === 'mouse') {
						event.preventDefault()
						openOnHover()
					}
				}}
				type="button"
				popoverTarget={panelId}
				aria-expanded={open}
				aria-controls={panelId}
				aria-label={toggleLabel}
				data-current={current ? '' : undefined}
				css={[
					triggerCss,
					props.labelHref && { minWidth: '28px', justifyContent: 'center' },
				]}
			>
				{!props.labelHref && props.label}
				<span
					aria-hidden="true"
					css={{
						display: 'inline-flex',
						rotate: open ? '180deg' : '0deg',
					}}
				>
					{renderIcon('chevron-down', { size: '0.85rem' })}
				</span>
			</button>
			<div
				id={panelId}
				ref={panelRef}
				popover="auto"
				aria-label={props.label}
				css={[
					panelCss,
					{
						'--panel-width':
							'groups' in props.content
								? 'min(51rem, calc(100vw - 2.5rem))'
								: 'min(36rem, calc(100vw - 2.5rem))',
						'@supports (anchor-name: --a)': { positionAnchor: anchorName },
					},
				]}
				onToggle={(event) => {
					const nextOpen = event.nativeEvent.newState === 'open'
					setOpen(nextOpen)
					if (!nextOpen) setChosenGroupId(null)
				}}
			>
				{links()}
			</div>
		</div>
	)
}

const triggerCss: CSSObject = {
	display: 'inline-flex',
	alignItems: 'center',
	gap: spacing.sm,
	padding: 0,
	minHeight: '44px',
	border: 0,
	background: 'none',
	cursor: 'pointer',
	font: `500 .98rem/1 ${typography.fontFamily}`,
	color: colors.textMuted,
	'&:hover, &[aria-expanded="true"], &[data-current]': { color: colors.text },
	'&:focus-visible': {
		outline: `2px solid ${colors.primaryText}`,
		outlineOffset: '5px',
		borderRadius: '.2rem',
	},
}
const panelCss: CSSObject = {
	position: 'fixed' as const,
	inset: 'auto',
	top: '4.5rem',
	left: `max(${pageGutter}, calc((100% - ${layoutMaxWidths.extended}) / 2 + ${pageGutter}))`,
	width: 'var(--panel-width)',
	maxHeight: 'calc(100dvh - 6rem)',
	overflowY: 'auto' as const,
	margin: 0,
	padding: spacing.sm,
	boxSizing: 'border-box' as const,
	border: `1px solid ${colors.border}`,
	borderRadius: '1rem',
	background: colors.surface,
	color: colors.text,
	boxShadow: shadows.md,
	'@supports (anchor-name: --a)': {
		top: 'anchor(bottom)',
		// Aligned to the trigger, but never past the right edge.
		left: 'min(anchor(start), calc(100vw - var(--panel-width) - 1.25rem))',
		marginTop: spacing.md,
	},
	'&:popover-open': { display: 'block' },
	'@media(max-width:820px)': {
		display: 'none',
		'&:popover-open': { display: 'none' },
	},
	'& a:focus-visible': {
		outline: `2px solid ${colors.primaryText}`,
		outlineOffset: '-2px',
	},
}
const overviewCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.md,
	padding: spacing.md,
	textDecoration: 'none',
	color: colors.text,
	fontWeight: 600,
	borderRadius: '.6rem',
	'&:hover, &[aria-current]': {
		background: colors.primarySoftest,
		color: colors.primaryText,
	},
}
const gridCss: CSSObject = {
	display: 'grid',
	gap: spacing.xs,
}
const twoColumnCss: CSSObject = { gridTemplateColumns: '1fr 1fr' }
const dividerCss: CSSObject = {
	borderTop: `1px solid ${colors.border}`,
	paddingTop: spacing.sm,
	marginTop: spacing.xs,
}
const visualCss: CSSObject = {
	flexShrink: 0,
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	width: 40,
	height: 40,
	color: colors.primaryText,
}
const groupsCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'max-content minmax(0, 1fr)',
	gap: spacing.sm,
}
const railCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	gap: spacing.xs,
	paddingRight: spacing.sm,
	borderRight: `1px solid ${colors.border}`,
}
const railButtonCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: spacing.md,
	minHeight: '44px',
	padding: `0 ${spacing.md}`,
	border: 0,
	borderRadius: '.6rem',
	background: 'none',
	cursor: 'pointer',
	font: `500 .95rem/1.2 ${typography.fontFamily}`,
	textAlign: 'left',
	color: colors.text,
	'& > span': { display: 'inline-flex' },
	'&[aria-expanded="true"]': {
		background: colors.primarySoftest,
		color: colors.primaryText,
	},
	'&:focus-visible': {
		outline: `2px solid ${colors.primaryText}`,
		outlineOffset: '-2px',
	},
}
const groupStackCss: CSSObject = {
	display: 'grid',
	alignContent: 'start',
	'& a': { alignItems: 'flex-start' },
	'& small': { textWrap: 'balance' },
}
const mobileGroupCss: CSSObject = {
	paddingLeft: spacing.md,
	'& a': { padding: `0 ${spacing.lg}` },
}
const itemCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	padding: spacing.md,
	borderRadius: '.6rem',
	textDecoration: 'none',
	color: colors.text,
	'& > span': { display: 'grid', gap: spacing.xs },
	// Full orbs need room for the white glyph; keep a 16px floor.
	'& img': { flexShrink: 0, minWidth: 16, minHeight: 16 },
	'& strong': { fontWeight: 600, fontSize: '.95rem' },
	'& small': { fontSize: '.8rem', lineHeight: 1.4, color: colors.textMuted },
	'&:hover, &[aria-current]': {
		background: colors.primarySoftest,
		color: colors.primaryText,
	},
}
// Keep the link and disclosure as separate focus targets. Only the summary
// shares the first row with the link, so the expanded list uses the full width.
const mobileSplitCss: CSSObject = {
	position: 'relative',
	'& > a': {
		position: 'absolute',
		insetInline: '0 48px',
		display: 'flex',
		alignItems: 'center',
		minHeight: '44px',
		paddingInline: spacing.md,
		color: colors.text,
		fontWeight: 550,
		textDecoration: 'none',
	},
	'& > a[aria-current="page"]': { color: colors.primaryText },
	'& > details > summary': {
		width: '48px',
		marginLeft: 'auto',
		justifyContent: 'center',
		padding: 0,
	},
}
const mobileCss: CSSObject = {
	'& summary': {
		display: 'flex',
		alignItems: 'center',
		justifyContent: 'space-between',
		minHeight: '44px',
		padding: `0 ${spacing.md}`,
		fontWeight: 550,
		cursor: 'pointer',
		listStyle: 'none',
	},
	'& summary::-webkit-details-marker': { display: 'none' },
	'& summary > span': { display: 'inline-flex' },
	'& details[open] > summary > span, &[open] > summary > span': {
		rotate: '180deg',
	},
	'& small': { display: 'none' },
	'& img, & a > span[aria-hidden]': {
		width: '32px',
		height: '32px',
		minWidth: 16,
		minHeight: 16,
	},
	'& a': { fontSize: '.9rem', minHeight: '44px' },
	'& summary:focus-visible': {
		outline: `2px solid ${colors.primaryText}`,
		outlineOffset: '-2px',
		borderRadius: '.5rem',
	},
}
