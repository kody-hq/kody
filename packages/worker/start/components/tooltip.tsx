/** @jsxImportSource @emotion/react */
import { useState, type ReactElement, type ReactNode } from 'react'
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import { overlayPopupCss, overlayPositionerCss } from './overlay-styles.ts'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { hoverMq } from '#universal/styles/style-primitives.ts'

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
	className,
	children,
}: TooltipProps) {
	return (
		<span
			ref={attachTooltipDismiss}
			id={id}
			role="tooltip"
			// Read through the trigger's aria-describedby, not as page text.
			aria-hidden="true"
			className={className}
			css={[tooltipCss, sideCss[side], alignCss[align]]}
		>
			{children}
		</span>
	)
}

const shownCss = { opacity: 1, visibility: 'visible' as const }

const tooltipCss = {
	position: 'absolute' as const,
	zIndex: 2,
	width: 'max-content',
	maxWidth: 'min(16rem, calc(100vw - 2rem))',
	padding: `${spacing.xs} ${spacing.sm}`,
	boxSizing: 'border-box' as const,
	borderRadius: radius.md,
	border: `1px solid ${colors.border}`,
	backgroundColor: colors.surface,
	boxShadow: shadows.md,
	color: colors.text,
	fontSize: typography.fontSize.sm,
	fontWeight: 400,
	lineHeight: 1.4,
	textAlign: 'left' as const,
	whiteSpace: 'normal' as const,
	pointerEvents: 'none' as const,
	opacity: 0,
	visibility: 'hidden' as const,
	'&::after': {
		content: '""',
		position: 'absolute' as const,
		border: '6px solid transparent',
	},
	// A leading `*` stops Emotion from reading `:` as a pseudo of `&`.
	[hoverMq]: { '*:hover > &': shownCss },
	'*:focus-visible > &': shownCss,
	'[data-tooltip-dismissed] > &': { opacity: 0, visibility: 'hidden' as const },
	// Anchor to the trigger without outranking a trigger's own `position`.
	// A universal `*:has()` subject breaks Chrome scroll anchoring page-wide.
	// One key per tag: Emotion splits commas inside `:where()` and prefixes
	// keys that start with `:`.
	'a:where(:has(> &))': { position: 'relative' as const },
	'button:where(:has(> &))': { position: 'relative' as const },
	'span:where(:has(> &))': { position: 'relative' as const },
}

const sideCss = {
	top: {
		bottom: 'calc(100% + 0.45rem)',
		'&::after': { top: '100%', borderTopColor: colors.surface },
	},
	bottom: {
		top: 'calc(100% + 0.45rem)',
		'&::after': { bottom: '100%', borderBottomColor: colors.surface },
	},
}

const alignCss = {
	center: {
		left: '50%',
		transform: 'translateX(-50%)',
		'&::after': { left: '50%', transform: 'translateX(-50%)' },
	},
	start: { left: 0, '&::after': { left: '1rem' } },
	end: { right: 0, '&::after': { right: '1rem' } },
}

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
					css={overlayPositionerCss}
				>
					<BaseTooltip.Popup
						css={{
							...overlayPopupCss,
							padding: `${spacing.xs} ${spacing.sm}`,
							fontSize: 12,
							color: colors.text,
						}}
					>
						{children}
					</BaseTooltip.Popup>
				</BaseTooltip.Positioner>
			</BaseTooltip.Portal>
		</BaseTooltip.Root>
	)
}
