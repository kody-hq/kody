/** @jsxImportSource @emotion/react */
import { publicAsset } from '../public-assets.ts'
import {
	dismissOpenPopoverPanel,
	isPopoverOpen,
	showPopoverPanel,
} from '#client/popover-open.ts'
import type { CSSObject } from '@emotion/react'
import { useCallback, useRef, useState } from 'react'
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

export const featureMenuItems = [
	{
		id: 'memory',
		name: 'Memory',
		description: 'Context that comes with you.',
	},
	{
		id: 'packages',
		name: 'Packages',
		description: 'Keep the software your agent builds.',
	},
	{
		id: 'triggers',
		name: 'Triggers',
		description: 'Run work when something happens.',
	},
	{
		id: 'credentials',
		name: 'Credentials',
		description: 'Keys and OAuth your agents use, never see.',
	},
	{
		id: 'apps',
		name: 'Apps',
		description: 'Give your work an interface.',
	},
	{
		id: 'skills',
		name: 'Skills',
		description: 'Playbooks that ship with your packages.',
	},
	{
		id: 'agent-profiles',
		name: 'Agent profiles',
		description: 'A scoped identity for each agent.',
	},
	{
		id: 'context',
		name: 'Execution contexts',
		description: 'Run work on your own machine.',
	},
	{
		id: 'email',
		name: 'Email',
		description: 'An inbox your agents can work from.',
	},
	{
		id: 'files',
		name: 'Files',
		description: 'Pages and files you edit together.',
	},
] as const
const panelId = 'features-navigation'

type Props = { currentPathname: string; mobile?: boolean }

export function FeaturesMenu(props: Props) {
	const [open, setOpen] = useState(false)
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

	function links() {
		return (
			<>
				<SiteLink
					href="/features"
					aria-current={
						props.currentPathname === '/features' ? 'page' : undefined
					}
					css={overviewCss}
				>
					<span>Explore all features</span>
					<span aria-hidden="true">↗</span>
				</SiteLink>
				<div css={gridCss}>
					{featureMenuItems.map((feature) => (
						<SiteLink
							key={feature.id}
							href={`/features/${feature.id}`}
							aria-current={
								props.currentPathname === `/features/${feature.id}`
									? 'page'
									: undefined
							}
							css={featureCss}
						>
							<img
								src={publicAsset(`/images/features/${feature.id}.svg`)}
								width="40"
								height="40"
								alt=""
							/>
							<span>
								<strong>{feature.name}</strong>
								{/* Hidden so the link is named by the feature alone. An
								    aria-label here would also match form-field lookups
								    such as the Email input. */}
								<small aria-hidden="true">{feature.description}</small>
							</span>
						</SiteLink>
					))}
				</div>
			</>
		)
	}
	return props.mobile ? (
		<details ref={mobileRef} id="features-navigation-mobile" css={mobileCss}>
			<summary>
				Features{' '}
				<span aria-hidden="true">
					{renderIcon('chevron-down', { size: '1rem' })}
				</span>
			</summary>
			{links()}
		</details>
	) : (
		<div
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
				data-current={
					props.currentPathname.startsWith('/features') ? '' : undefined
				}
				css={triggerCss}
			>
				Features{' '}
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
				aria-label="Features"
				css={panelCss}
				onToggle={(event) => setOpen(event.nativeEvent.newState === 'open')}
			>
				{links()}
			</div>
		</div>
	)
}

const triggerCss: CSSObject = {
	anchorName: '--features-navigation',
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
	width: 'min(36rem, calc(100vw - 2.5rem))',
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
		positionAnchor: '--features-navigation',
		top: 'anchor(bottom)',
		left: 'anchor(start)',
		marginTop: spacing.md,
		positionTryFallbacks: 'flip-inline',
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
	gridTemplateColumns: '1fr 1fr',
	gap: spacing.xs,
	borderTop: `1px solid ${colors.border}`,
	paddingTop: spacing.sm,
	marginTop: spacing.xs,
}
const featureCss: CSSObject = {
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
	'&[open] summary > span': { rotate: '180deg' },
	'& small': { display: 'none' },
	'& img': { width: '32px', height: '32px', minWidth: 16, minHeight: 16 },
	'& a': { fontSize: '.9rem', minHeight: '44px' },
	'& summary:focus-visible': {
		outline: `2px solid ${colors.primaryText}`,
		outlineOffset: '-2px',
		borderRadius: '.5rem',
	},
}
