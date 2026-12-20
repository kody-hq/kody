import { css, type TokenamiProperties } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'
import {
	dismissOpenPopoverPanel,
	isPopoverOpen,
	showPopoverPanel,
} from '#client/popover-open.ts'

import { useCallback, useRef, useState } from 'react'
import { useCloseOnNavigation } from './close-on-navigation.ts'
import { SiteLink } from './site-link.tsx'
import { renderIcon } from './icon.tsx'
import {
	colors,
	layoutMaxWidths,
	pageGutter,
	shadows,
	spacing,
} from '#universal/styles/tokens.ts'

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
					className={overviewClass}
				>
					<span>Explore all features</span>
					<span aria-hidden="true">↗</span>
				</SiteLink>
				<div className={gridClass}>
					{featureMenuItems.map((feature) => (
						<SiteLink
							key={feature.id}
							href={`/features/${feature.id}`}
							aria-current={
								props.currentPathname === `/features/${feature.id}`
									? 'page'
									: undefined
							}
							className={featureClass}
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
		<details
			ref={mobileRef}
			id="features-navigation-mobile"
			className={mobileClass}
		>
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
				className={triggerClass}
			>
				Features{' '}
				<span
					aria-hidden="true"
					{...css({
						'--display': 'inline-flex',
						'--rotate': open ? '180deg' : '0deg',
					})}
				>
					{renderIcon('chevron-down', { size: '0.85rem' })}
				</span>
			</button>
			<div
				id={panelId}
				ref={panelRef}
				popover="auto"
				aria-label="Features"
				{...css(panelCss)}
				onToggle={(event) => setOpen(event.nativeEvent.newState === 'open')}
			>
				{links()}
			</div>
		</div>
	)
}

const [triggerClass] = css.compose({
	'--anchor-name': '--features-navigation',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding': 0,
	'--min-height': '44px',
	'--border': '0',
	'--background': 'none',
	'--cursor': 'pointer',
	'--font': '500 .98rem/1 var(--font_body)',
	'--color': 'var(--color_text-muted)',
	'--{&:hover,&[aria-expanded="true"],&[data-current]}_color':
		'var(--color_text)',
	'--focus-visible_outline': '2px solid var(--color_primary-text)',
	'--focus-visible_outline-offset': '5px',
	'--focus-visible_border-radius': '.2rem',
})()
const panelCss: TokenamiProperties = {
	'--position': 'fixed',
	'--inset': 'auto',
	'--top': '4.5rem',
	'--left': `max(${pageGutter}, calc((100% - ${layoutMaxWidths.extended}) / 2 + ${pageGutter}))`,
	'--width': 'min(36rem, calc(100vw - 2.5rem))',
	'--max-height': 'calc(100dvh - 6rem)',
	'--overflow-y': 'auto',
	'--margin': 0,
	'--padding': spacing.sm,
	'--box-sizing': 'border-box',
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '1rem',
	'--background': colors.surface,
	'--color': colors.text,
	'--box-shadow': shadows.md,
	'--anchor_position-anchor': '--features-navigation',
	'--anchor_top': 'anchor(bottom)',
	'--anchor_left': 'anchor(start)',
	'--anchor_margin-top': spacing.md,
	'--anchor_position-try-fallbacks': 'flip-inline',
	'--{&:popover-open}_display': 'block',
	'--max-820_display': 'none',
	'--max-820_{&:popover-open}_display': 'none',
	'--{&_a:focus-visible}_outline': `2px solid ${colors.primaryText}`,
	'--{&_a:focus-visible}_outline-offset': '-2px',
}
const [overviewClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--padding': 'var(--space_md)',
	'--text-decoration': 'none',
	'--color': 'var(--color_text)',
	'--font-weight': 600,
	'--border-radius': '.6rem',
	'--{&:hover,&[aria-current]}_background': 'var(--color_primary-softest)',
	'--{&:hover,&[aria-current]}_color': 'var(--color_primary-text)',
})()
const [gridClass] = css.compose({
	'--display': 'grid',
	'--grid-template-columns': '1fr 1fr',
	'--gap': 'var(--space_xs)',
	'--border-top': '1px solid var(--color_border)',
	'--padding-top': 'var(--space_sm)',
	'--margin-top': 'var(--space_xs)',
})()
const [featureClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_md)',
	'--border-radius': '.6rem',
	'--text-decoration': 'none',
	'--color': 'var(--color_text)',
	'--{&>span}_display': 'grid',
	'--{&>span}_gap': 'var(--space_xs)',
	// Full orbs need room for the white glyph; keep a 16px floor.
	'--{&_img}_flex-shrink': 0,
	'--{&_img}_min-width': '16px',
	'--{&_img}_min-height': '16px',
	'--{&_strong}_font-weight': 600,
	'--{&_strong}_font-size': '.95rem',
	'--{&_small}_font-size': '.8rem',
	'--{&_small}_line-height': 1.4,
	'--{&_small}_color': 'var(--color_text-muted)',
	'--{&:hover,&[aria-current]}_background': 'var(--color_primary-softest)',
	'--{&:hover,&[aria-current]}_color': 'var(--color_primary-text)',
})()
const [mobileClass] = css.compose({
	'--{&_summary}_display': 'flex',
	'--{&_summary}_align-items': 'center',
	'--{&_summary}_justify-content': 'space-between',
	'--{&_summary}_min-height': '44px',
	'--{&_summary}_padding': '0 var(--space_md)',
	'--{&_summary}_font-weight': 550,
	'--{&_summary}_cursor': 'pointer',
	'--{&_summary}_list-style': 'none',
	'--{&_summary::-webkit-details-marker}_display': 'none',
	'--{&_summary>span}_display': 'inline-flex',
	'--{&[open]_summary>span}_rotate': '180deg',
	'--{&_small}_display': 'none',
	'--{&_img}_width': '32px',
	'--{&_img}_height': '32px',
	'--{&_img}_min-width': '16px',
	'--{&_img}_min-height': '16px',
	'--{&_a}_font-size': '.9rem',
	'--{&_a}_min-height': '44px',
	'--{&_summary:focus-visible}_outline': '2px solid var(--color_primary-text)',
	'--{&_summary:focus-visible}_outline-offset': '-2px',
	'--{&_summary:focus-visible}_border-radius': '.5rem',
})()
