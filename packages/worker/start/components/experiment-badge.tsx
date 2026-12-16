/** @jsxImportSource @emotion/react */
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
		<span data-experiment-badge css={[badgeCss, superscript && superscriptCss]}>
			<span aria-hidden="true" css={[circleCss, superscript && smallCircleCss]}>
				E
			</span>
			<span css={visuallyHiddenCss}>Experiment</span>
			<Tooltip id={id} align="end" css={focusedLinkCss}>
				Experiment
			</Tooltip>
		</span>
	)
}

const badgeCss = {
	display: 'inline-flex',
	flex: 'none',
	color: colors.primaryText,
}

const superscriptCss = {
	marginInlineStart: spacing.xs,
	verticalAlign: '0.35em',
}

// Fits inside the label's line box, so the row keeps its height.
const circleCss = {
	display: 'inline-grid',
	placeItems: 'center',
	boxSizing: 'border-box' as const,
	width: 14,
	height: 14,
	border: '1.5px solid currentColor',
	borderRadius: '50%',
	fontSize: 8,
	fontWeight: 750,
	lineHeight: 1,
}

const smallCircleCss = {
	width: 11,
	height: 11,
	borderWidth: 1,
	fontSize: 7,
}

const focusedLinkCss = {
	'a:focus-visible :not([data-tooltip-dismissed]) > &': {
		opacity: 1,
		visibility: 'visible' as const,
	},
}
