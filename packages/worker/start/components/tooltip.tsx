import { css } from '@tokenami/css'
import {
	useState,
	type CSSProperties,
	type ReactElement,
	type ReactNode,
} from 'react'
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import { overlayPopupCss, overlayPositionerCss } from './overlay-styles.ts'

export type TooltipProps = {
	/**
	 * Stable id; point the trigger's `aria-describedby` at it. Pass a fixed
	 * string, not `useId`: tree-position ids shift between server and client.
	 */
	id: string
	/** `top` (default) sits above the trigger; `bottom` below it. */
	side?: 'top' | 'bottom'
	/** `start` and `end` anchor to that edge so tips near a gutter stay on screen. */
	align?: 'center' | 'start' | 'end'
	/** Layout overrides only, such as a different edge on mobile. */
	className?: string
	style?: CSSProperties
	children: ReactNode
}

/**
 * Hover and focus hint. Render it as the last child of its trigger and
 * point the trigger's `aria-describedby` at `id`. It ships in the server
 * HTML, so it works before hydration, and Escape hides it until the
 * pointer or focus leaves (WCAG 1.4.13).
 */
export function Tooltip({
	id,
	side = 'top',
	align = 'center',
	children,
	...props
}: TooltipProps) {
	const [className, style] = tooltipCss({ side, align }, props)
	return (
		<span
			ref={attachTooltipDismiss}
			id={id}
			role="tooltip"
			// Read through the trigger's aria-describedby, not as page text.
			aria-hidden="true"
			className={className}
			style={style}
			data-kody-tooltip=""
		>
			{children}
		</span>
	)
}

// The global trigger rule anchors this span without overriding a trigger's
// own positioning. Both activation selectors exclude dismissed triggers.
const tooltipCss = css.compose({
	'--position': 'absolute',
	'--z-index': 2,
	'--width': 'max-content',
	'--max-width': 'min(16rem, calc(100vw - 2rem))',
	'--padding': 'var(--space_xs) var(--space_sm)',
	'--box-sizing': 'border-box',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_surface)',
	'--box-shadow': 'var(--shadow_md)',
	'--color': 'var(--color_text)',
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_normal)',
	'--line-height': 1.4,
	'--text-align': 'left',
	'--white-space': 'normal',
	'--pointer-events': 'none',
	'--opacity': 0,
	'--visibility': 'hidden',
	'--after_content': '""',
	'--after_position': 'absolute',
	'--after_border': '6px solid transparent',
	'--fine-pointer_tip-hover_opacity': 1,
	'--fine-pointer_tip-hover_visibility': 'visible',
	'--tip-focus_opacity': 1,
	'--tip-focus_visibility': 'visible',
	variants: {
		side: {
			top: {
				'--bottom': 'calc(100% + 0.45rem)',
				'--after_top': '100%',
				'--after_border-top-color': 'var(--color_surface)',
			},
			bottom: {
				'--top': 'calc(100% + 0.45rem)',
				'--after_bottom': '100%',
				'--after_border-bottom-color': 'var(--color_surface)',
			},
		},
		align: {
			center: {
				'--left': '50%',
				'--transform': 'translateX(-50%)',
				'--after_left': '50%',
				'--after_transform': 'translateX(-50%)',
			},
			start: { '--left': '0px', '--after_left': '1rem' },
			end: { '--right': '0px', '--after_right': '1rem' },
		},
	},
})

function attachTooltipDismiss(node: HTMLSpanElement | null) {
	const trigger = node?.parentElement
	if (!trigger) return
	// On the document in the capture phase: a hovered trigger without focus
	// never gets the key, and the Escape that hides a focused tooltip must be
	// consumed before surrounding Escape shortcuts (close, go back) see it.
	function onKeyDown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || 'tooltipDismissed' in trigger!.dataset) return
		// A trigger inside a focused link or button shows on that focus too.
		const focused = trigger!.closest<HTMLElement>(':focus-visible')
		if (!focused && !trigger!.matches(':hover')) return
		const visible = getComputedStyle(node!).visibility === 'visible'
		trigger!.dataset.tooltipDismissed = ''
		if (focused && focused !== trigger)
			focused.addEventListener('blur', reset, { once: true })
		if (focused && visible) event.preventDefault()
	}
	function reset() {
		delete trigger!.dataset.tooltipDismissed
	}
	document.addEventListener('keydown', onKeyDown, true)
	trigger.addEventListener('blur', reset)
	trigger.addEventListener('pointerenter', reset)
	trigger.addEventListener('pointerleave', reset)
	return () => {
		document.removeEventListener('keydown', onKeyDown, true)
		trigger.removeEventListener('blur', reset)
		trigger.removeEventListener('pointerenter', reset)
		trigger.removeEventListener('pointerleave', reset)
	}
}

export function ControlTooltip({
	trigger,
	children,
	forceOpen,
}: {
	trigger: ReactElement
	children: ReactNode
	forceOpen?: boolean
}) {
	const [open, setOpen] = useState(false)
	return (
		<BaseTooltip.Root
			open={forceOpen === undefined ? undefined : forceOpen || open}
			onOpenChange={forceOpen === undefined ? undefined : setOpen}
		>
			<BaseTooltip.Trigger render={trigger} delay={350} />
			<BaseTooltip.Portal>
				<BaseTooltip.Positioner
					side="bottom"
					sideOffset={6}
					{...css(overlayPositionerCss)}
				>
					<BaseTooltip.Popup
						{...css(overlayPopupCss, {
							'--padding': 'var(--space_xs) var(--space_sm)',
							'--font-size': '12px',
							'--color': 'var(--color_text)',
						})}
					>
						{children}
					</BaseTooltip.Popup>
				</BaseTooltip.Positioner>
			</BaseTooltip.Portal>
		</BaseTooltip.Root>
	)
}
