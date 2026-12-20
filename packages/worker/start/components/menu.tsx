import { css } from '@tokenami/css'
import { Menu as BaseMenu } from '@base-ui/react/menu'
import {
	useId,
	type ComponentProps,
	type CSSProperties,
	type ReactNode,
} from 'react'
import { HotkeysProvider } from '@tanstack/react-hotkeys'
import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	overlayItemCss,
	overlayPopupCss,
	overlayPositionerCss,
} from './overlay-styles.ts'
import { SiteLink } from './site-link.tsx'

export type MenuActions = BaseMenu.Root.Actions

/**
 * Menu of actions or links (WAI-ARIA menu button). Arrow keys move the
 * highlight, typing jumps to an item, Escape closes and returns focus to
 * the trigger. Non-modal by default so the page keeps scrolling.
 */
export function Menu({
	modal = false,
	onOpenChange,
	...props
}: ComponentProps<typeof BaseMenu.Root>) {
	return (
		<BaseMenu.Root
			modal={modal}
			{...props}
			onOpenChange={(open, details) => {
				// Escape belongs to the menu that closes, even when its focus
				// is restored before an enclosing shortcut sees the event.
				if (!open && details.reason === 'escape-key')
					details.event.preventDefault()
				onOpenChange?.(open, details)
			}}
		/>
	)
}

/**
 * Opens the menu. Pass `render={<Button ... />}` to use the shared Button
 * look; otherwise style the trigger for layout only.
 */
export const MenuTrigger = BaseMenu.Trigger

export type MenuContentProps = Omit<
	ComponentProps<typeof BaseMenu.Popup>,
	'aria-label' | 'children'
> & {
	/** Names the menu for assistive tech. */
	'aria-label': string
	align?: 'start' | 'center' | 'end'
	side?: 'top' | 'bottom' | 'left' | 'right' | 'inline-start' | 'inline-end'
	sideOffset?: number
	/** Point or element to open next to instead of the trigger (context menus). */
	anchor?: ComponentProps<typeof BaseMenu.Positioner>['anchor']
	/** Portal target; defaults to the document body. */
	container?: ComponentProps<typeof BaseMenu.Portal>['container']
	children: ReactNode
	scopeHotkeys?: boolean
}

/** The floating panel, with optional exclusive hotkeys while open. */
export function MenuContent({
	align = 'start',
	side,
	sideOffset = 4,
	anchor,
	container,
	scopeHotkeys = false,
	children,
	...props
}: MenuContentProps) {
	const scope = useId()
	return (
		<BaseMenu.Portal container={container}>
			<BaseMenu.Positioner
				align={align}
				side={side}
				sideOffset={sideOffset}
				anchor={anchor}
				{...css(overlayPositionerCss)}
			>
				<BaseMenu.Popup
					{...props}
					{...menuPart(menuPopup, props)}
					render={
						scopeHotkeys
							? (elementProps, { open }) => (
									<div {...elementProps}>
										<HotkeysProvider
											scope={'menu-' + scope}
											exclusive
											enabled={open}
										>
											{children}
										</HotkeysProvider>
									</div>
								)
							: props.render
					}
				>
					{children}
				</BaseMenu.Popup>
			</BaseMenu.Positioner>
		</BaseMenu.Portal>
	)
}

type ItemTone = { tone?: 'default' | 'danger' }

/** Runs an action when chosen. */
export function MenuItem({
	tone = 'default',
	...props
}: ComponentProps<typeof BaseMenu.Item> & ItemTone) {
	// A custom render row draws its own look.
	if (props.render) return <BaseMenu.Item {...props} />
	const item = tone === 'danger' ? dangerItem : menuItem
	return <BaseMenu.Item {...props} {...menuPart(item, props)} />
}

/** Navigates. Renders a `SiteLink`, so client routing and `reloadDocument` work. */
export function MenuLinkItem({
	href,
	reloadDocument,
	render,
	...props
}: Omit<ComponentProps<typeof BaseMenu.LinkItem>, 'href'> & {
	href: string
	reloadDocument?: boolean
}) {
	return (
		<BaseMenu.LinkItem
			// A custom `render` row draws its own look.
			{...props}
			{...(render ? {} : menuPart(menuItem, props))}
			render={
				render ?? <SiteLink href={href} reloadDocument={reloadDocument} />
			}
		/>
	)
}

/** Toggles a setting; draws its own check. */
export function MenuCheckboxItem({
	children,
	...props
}: ComponentProps<typeof BaseMenu.CheckboxItem>) {
	return (
		<BaseMenu.CheckboxItem {...props} {...menuPart(menuItem, props)}>
			<span aria-hidden="true" {...css(checkSlotCss)}>
				<BaseMenu.CheckboxItemIndicator>✓</BaseMenu.CheckboxItemIndicator>
			</span>
			{children}
		</BaseMenu.CheckboxItem>
	)
}

export function MenuSeparator(
	props: ComponentProps<typeof BaseMenu.Separator>,
) {
	return <BaseMenu.Separator {...props} {...menuPart(separator, props)} />
}

/** Groups related items with an optional label. */
export function MenuGroup({
	label,
	children,
	...props
}: ComponentProps<typeof BaseMenu.Group> & { label?: ReactNode }) {
	return (
		<BaseMenu.Group {...props}>
			{label != null && (
				<BaseMenu.GroupLabel {...css(groupLabelCss)}>
					{label}
				</BaseMenu.GroupLabel>
			)}
			{children}
		</BaseMenu.Group>
	)
}

export const MenuRadioGroup = BaseMenu.RadioGroup
export const MenuRadioItem = BaseMenu.RadioItem
export const MenuRadioItemIndicator = BaseMenu.RadioItemIndicator

// Base UI accepts state callbacks for both props. Resolve the pair together
// so a Tokenami override can contribute a class as well as inline values.
function menuPart<State>(
	compose: (
		props: Pick<ComponentProps<'div'>, 'className' | 'style'>,
	) => readonly [string | undefined, CSSProperties],
	{
		className,
		style,
	}: {
		className?: string | ((state: State) => string | undefined)
		style?: CSSProperties | ((state: State) => CSSProperties | undefined)
	},
) {
	if (typeof className !== 'function' && typeof style !== 'function') {
		const [classes, values] = compose({ className, style })
		return { className: classes, style: values }
	}
	let previous: State
	let result: ReturnType<typeof compose> | undefined
	function resolve(state: State) {
		if (result && state === previous) return result
		previous = state
		result = compose({
			className: typeof className === 'function' ? className(state) : className,
			style: typeof style === 'function' ? style(state) : style,
		})
		return result
	}
	return {
		className: (state: State) => resolve(state)[0],
		style: (state: State) => resolve(state)[1],
	}
}

const menuPopup = css.compose({
	includes: [css(overlayPopupCss)],
	'--min-width': '170px',
	'--transition':
		'opacity 160ms var(--ease_out), translate 160ms var(--ease_out)',
	'--{&[data-starting-style],&[data-ending-style]}_opacity': 0,
	'--{&[data-starting-style],&[data-ending-style]}_translate': '0 -6px',
	'--reduce-motion_transition': 'none',
})

const menuItem = css.compose({
	includes: [css(overlayItemCss)],
	'--min-height': '32px',
	'--coarse_min-height': '44px',
})

const dangerItem = css.compose({
	includes: [menuItem],
	'--color': 'var(--color_danger)',
})

const checkSlotCss = { '--display': 'inline-block', '--width': '1rem' }

const separator = css.compose({
	'--height': '1px',
	'--margin': 'var(--space_xs) 0',
	'--border': '0',
	'--background': 'var(--color_border)',
})

const groupLabelCss = {
	'--padding': `${spacing.sm} ${spacing.sm} 2px`,
	'--font-size': '12px',
	'--font-weight': 600,
	'--color': colors.textMuted,
}
