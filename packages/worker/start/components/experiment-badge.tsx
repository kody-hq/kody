import { css } from '@tokenami/css'
import { Tooltip } from './tooltip.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'

/**
 * Circled "E" after the label of an experimental feature. Hovering it, or
 * focusing the link it sits in, shows an "Experiment" tooltip; screen readers
 * hear "Experiment" as part of the link name.
 */
export function ExperimentBadge({
	id,
	superscript = false,
}: {
	id: string
	superscript?: boolean
}) {
	return (
		<span
			data-experiment-badge
			{...css(badgeCss, superscript && superscriptCss)}
		>
			<span
				aria-hidden="true"
				{...css(circleCss, superscript && smallCircleCss)}
			>
				E
			</span>
			<span {...css(visuallyHiddenCss)}>Experiment</span>
			<Tooltip id={id} align="end" {...css(focusedLinkCss)}>
				Experiment
			</Tooltip>
		</span>
	)
}

const badgeCss = {
	'--display': 'inline-flex',
	'--flex': 'none',
	'--color': colors.primaryText,
}

const superscriptCss = {
	'--margin-inline-start': spacing.xs,
	'--vertical-align': '0.35em',
}

// Fits inside the label's line box, so the row keeps its height.
const circleCss = {
	'--display': 'inline-grid',
	'--place-items': 'center',
	'--box-sizing': 'border-box',
	'--width': '14px',
	'--height': '14px',
	'--border': '1.5px solid currentColor',
	'--border-radius': '50%',
	'--font-size': '8px',
	'--font-weight': 750,
	'--line-height': 1,
}

const smallCircleCss = {
	'--width': '11px',
	'--height': '11px',
	'--border-width': '1px',
	'--font-size': '7px',
}

const focusedLinkCss = {
	'--{a:focus-visible_:not([data-tooltip-dismissed])>&}_opacity': 1,
	'--{a:focus-visible_:not([data-tooltip-dismissed])>&}_visibility': 'visible',
}
