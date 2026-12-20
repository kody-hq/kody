import { compactCorners, controlCorners } from './control-corners.ts'
import { css } from '@tokenami/css'
import {
	Children,
	isValidElement,
	createContext,
	useContext,
	useId,
	useState,
	type ComponentProps,
	type ReactNode,
} from 'react'

type TabsSize = 'md' | 'lg'
/**
 * `segmented` is a pill track for switching views of one thing;
 * `underline` is a quiet row for sections of a panel. Size only applies
 * to `segmented`.
 */
type TabsLook =
	| { variant?: 'segmented'; size?: TabsSize }
	| { variant: 'underline'; size?: never }
type ContextValue = {
	id: string
	active: string | undefined
	disabled: boolean
	variant: 'segmented' | 'underline'
	select: (name: string) => void
}

const TabsContext = createContext<ContextValue | null>(null)

function useTabs() {
	const context = useContext(TabsContext)
	if (!context) throw new Error('Tabs components must be inside Tabs.')
	return context
}

function firstTabName(children: ReactNode): string | undefined {
	for (const child of Children.toArray(children)) {
		if (
			!isValidElement<{
				name?: string
				disabled?: boolean
				children?: ReactNode
			}>(child)
		)
			continue
		if (child.type === Tab && !child.props.disabled) return child.props.name
		const nested = firstTabName(child.props.children)
		if (nested) return nested
	}
	return undefined
}

/**
 * WAI-ARIA tabs with automatic activation: arrow keys, Home, and End move
 * focus and select. Controlled with `activeTab`, otherwise starts on
 * `defaultActiveTab` or the first enabled tab.
 */
export function Tabs({
	activeTab,
	defaultActiveTab,
	disabled = false,
	onActiveTabChange,
	variant = 'segmented',
	size = 'md',
	children,
	id,
	...props
}: Omit<ComponentProps<'div'>, 'children'> &
	TabsLook & {
		activeTab?: string
		defaultActiveTab?: string
		disabled?: boolean
		onActiveTabChange?: (active: string) => void
		children?: ReactNode
	}) {
	const generatedId = useId()
	const [local, setLocal] = useState(defaultActiveTab ?? firstTabName(children))
	const active = activeTab ?? local
	const [className, style] = tabsRoot({ size, variant }, props)
	return (
		<TabsContext
			value={{
				id: id ?? generatedId,
				active,
				disabled,
				variant,
				select(name) {
					if (disabled) return
					setLocal(name)
					onActiveTabChange?.(name)
				},
			}}
		>
			<div id={id} {...props} className={className} style={style}>
				{children}
			</div>
		</TabsContext>
	)
}

/** A tablist needs a name: visible text via `aria-labelledby`, or `aria-label`. */
type TabListName =
	| { 'aria-label': string; 'aria-labelledby'?: never }
	| { 'aria-labelledby': string; 'aria-label'?: never }

export function TabList({
	onKeyDown,
	...props
}: Omit<ComponentProps<'div'>, 'aria-label' | 'aria-labelledby'> &
	TabListName) {
	const context = useTabs()
	const list = context.variant === 'segmented' ? segmentedList : underlineList
	const [className, style] = list({
		style: props.style,
		className: props.className,
	})
	return (
		<div
			role="tablist"
			tabIndex={-1}
			aria-disabled={context.disabled || undefined}
			{...props}
			className={className}
			style={style}
			onKeyDown={(event) => {
				onKeyDown?.(event)
				if (event.defaultPrevented || context.disabled) return
				if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key))
					return
				const tabs = Array.from(
					event.currentTarget.querySelectorAll<HTMLButtonElement>(
						'[role="tab"]:not(:disabled)',
					),
				)
				const index = tabs.indexOf(document.activeElement as HTMLButtonElement)
				if (index < 0 || !tabs.length) return
				event.preventDefault()
				const next =
					event.key === 'Home'
						? 0
						: event.key === 'End'
							? tabs.length - 1
							: (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) %
								tabs.length
				tabs[next]?.focus()
				tabs[next]?.click()
			}}
		/>
	)
}

export function Tab({
	name,
	disabled = false,
	onClick,
	...props
}: Omit<ComponentProps<'button'>, 'name'> & { name: string }) {
	const context = useTabs()
	const selected = context.active === name
	const [className, style] =
		context.variant === 'segmented'
			? segmentedTab({ selected }, props)
			: underlineTab(props)
	return (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- tab trigger primitive owns its element and tab styles
		<button
			type="button"
			id={context.id + '-tab-' + name}
			role="tab"
			aria-selected={selected}
			aria-controls={context.id + '-panel-' + name}
			disabled={disabled || context.disabled}
			tabIndex={selected ? 0 : -1}
			data-state={selected ? 'active' : 'inactive'}
			{...props}
			className={className}
			style={style}
			onClick={(event) => {
				onClick?.(event)
				if (!event.defaultPrevented) context.select(name)
			}}
		/>
	)
}

export function TabPanel({
	name,
	...props
}: ComponentProps<'div'> & { name: string }) {
	const context = useTabs()
	const panel =
		context.variant === 'segmented' ? segmentedPanel : underlinePanel
	const [className, style] = panel(props)
	return (
		<div
			id={context.id + '-panel-' + name}
			role="tabpanel"
			aria-labelledby={context.id + '-tab-' + name}
			hidden={context.active !== name}
			tabIndex={0}
			{...props}
			className={className}
			style={style}
		/>
	)
}
const [, selectedShadow] = css.compose({
	'---tabs-tab-shadow':
		'0 0 0 0.5px light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.12)), 0 1px 1px -0.5px rgba(0, 0, 0, 0.12), 0 2px 2px -1px rgba(0, 0, 0, 0.12), 0 4px 4px -2px rgba(0, 0, 0, 0.12), inset 0 0 2px 1px light-dark(#FFFFFF, rgba(255, 255, 255, 0.08))',
})()

const tabsRoot = css.compose({
	'---tabs-height': '32px',
	'---tabs-track-padding': '2px',
	'---tabs-tab-padding-inline': '12px',
	'---tabs-tab-shadow': '0 0 0 0 rgba(0, 0, 0, 0)',
	'---tabs-tab-font-size': '12px',
	'---tabs-tab-line-height': '17px',
	'---tabs-gap': '12px',
	'--box-sizing': 'border-box',
	'--display': 'grid',
	'--gap': 'var(---tabs-gap)',
	'--min-width': '0',
	variants: {
		size: {
			md: {},
			lg: {
				'---tabs-height': '36px',
				'---tabs-tab-padding-inline': '14px',
				'---tabs-tab-font-size': '13px',
				'---tabs-tab-line-height': '20px',
				'---tabs-gap': '14px',
			},
		},
		variant: { segmented: {}, underline: { '--gap': 0 } },
	},
})

const segmentedList = css.compose({
	'--box-sizing': 'border-box',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': '2px',
	'--width': 'max-content',
	'--max-width': '100%',
	'--min-height': 'var(---tabs-height)',
	'--padding': 'var(---tabs-track-padding)',
	'--border': '0',
	includes: [controlCorners],
	'--background':
		'linear-gradient(180deg, light-dark(rgba(0, 0, 0, 0.06), rgba(255, 255, 255, 0.08)) 0%, rgba(0, 0, 0, 0) 100%), light-dark(#EBEBEB, #2c2c2c)',
	'--box-shadow':
		'inset 0 0 4px 1px rgba(0, 0, 0, 0.08), inset 0 1px 1px rgba(0, 0, 0, 0.02), inset 0 2px 2px rgba(0, 0, 0, 0.02)',
	'--overflow-x': 'auto',
	'--scrollbar-width': 'none',
	'--{&::-webkit-scrollbar}_display': 'none',
	'--aria-disabled_opacity': 0.55,
})

const segmentedTab = css.compose({
	'---tabs-tab-focus-shadow':
		'0 0 0 1px light-dark(#3573F6, #6eaaff), var(---tabs-tab-shadow), 0 0 0 4px light-dark(rgba(53, 115, 246, 0.1), rgba(110, 170, 255, 0.18)), 0 6px 32px 4px light-dark(rgba(53, 115, 246, 0.08), rgba(110, 170, 255, 0.14)), inset 0 0 8px 1px light-dark(rgba(53, 115, 246, 0.05), rgba(110, 170, 255, 0.1))',
	'--appearance': 'none',
	'--margin': 0,
	'--box-sizing': 'border-box',
	'--position': 'relative',
	'--cursor': 'pointer',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--flex-direction': 'row',
	'--gap': 'var(--space_xs)',
	'--width': 'max-content',
	'--max-width': '100%',
	'--min-width': '0',
	'--height': 'calc(var(---tabs-height) - (var(---tabs-track-padding) * 2))',
	'--min-height':
		'calc(var(---tabs-height) - (var(---tabs-track-padding) * 2))',
	'--padding-block': 0,
	'--padding-inline': 'var(---tabs-tab-padding-inline)',
	'--border': '0',
	includes: [compactCorners],
	'--background': 'transparent',
	'--box-shadow': 'var(---tabs-tab-shadow)',
	'--color': 'light-dark(#595959, #b3b3b3)',
	'--font-family':
		'"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
	'--font-style': 'normal',
	'--font-weight': 500,
	'--font-size': 'var(---tabs-tab-font-size)',
	'--line-height': 'var(---tabs-tab-line-height)',
	'--font-feature-settings': '"ss01" on, "cv01" on',
	'--letter-spacing': '0',
	'--text-align': 'center',
	'--text-decoration': 'none',
	'--text-shadow': 'none',
	'--user-select': 'none',
	'--vertical-align': 'top',
	'--white-space': 'nowrap',
	'--inactive-tab-hover_background':
		'light-dark(rgba(16, 16, 16, 0.05), rgba(236, 236, 236, 0.1))',
	'--inactive-tab-hover_color': 'light-dark(#101010, #ececec)',
	'--inactive-tab-active_background':
		'light-dark(rgba(16, 16, 16, 0.08), rgba(236, 236, 236, 0.14))',
	'--inactive-tab-active_color': 'light-dark(#101010, #ececec)',
	'--state-active_background':
		'linear-gradient(180deg, rgba(0, 0, 0, 0) 33%, light-dark(rgba(0, 0, 0, 0.04), rgba(255, 255, 255, 0.08)) 100%), light-dark(#FFFFFF, #1a1a1a)',
	'--state-active_color': 'light-dark(#101010, #ececec)',
	'--state-active_text-shadow':
		'0 1px 0 light-dark(#FFFFFF, rgb(0 0 0 / 0.35))',
	'--unavailable_cursor': 'not-allowed',
	'--unavailable_opacity': 0.55,
	'--focus-visible_outline': '0',
	'--focus-visible_box-shadow': 'var(---tabs-tab-focus-shadow)',
	variants: { selected: { true: selectedShadow } },
})

const segmentedPanel = css.compose({
	'--min-width': '0',
	'--color': 'light-dark(#101010, #ececec)',
	'--font-family':
		'"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
	'--font-size': '13px',
	'--line-height': '20px',
	'--letter-spacing': '0',
	'--hidden_display': 'none',
})

const underlineList = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_lg)',
	'--min-width': '0',
	'--border-bottom': '1px solid var(--color_border)',
	'--overflow-x': 'auto',
	'--scrollbar-width': 'none',
	'--aria-disabled_opacity': 0.55,
})

const underlineTab = css.compose({
	'--appearance': 'none',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--min-height': '32px',
	'--margin': 0,
	'--padding': 'var(--space_md) 0',
	'--border': '0',
	'--border-bottom': '2px solid transparent',
	'--border-radius': '0',
	'--background': 'transparent',
	'--color': 'var(--color_text-muted)',
	'--white-space': 'nowrap',
	'--cursor': 'pointer',
	'--coarse_min-height': '40px',
	'--state-active_border-bottom-color': 'var(--color_primary)',
	'--state-active_color': 'var(--color_text)',
	'--disabled_cursor': 'not-allowed',
	'--disabled_opacity': 0.55,
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
})

const underlinePanel = css.compose({
	'--min-width': '0',
	'--hidden_display': 'none',
})
