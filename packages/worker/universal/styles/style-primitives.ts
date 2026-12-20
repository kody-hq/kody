import { css, type TokenamiProperties } from '@tokenami/css'
import { surfaceCardCss } from './surface.ts'
import {
	colors,
	layoutMaxWidths,
	pageGutter,
	radius,
	spacing,
	transitions,
	typography,
} from '#universal/styles/tokens.ts'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg'

export type ButtonStyleOptions = {
	/**
	 * `primary` is the filled call to action, `secondary` its outlined
	 * sibling, `ghost` a borderless control for toolbars and quiet actions,
	 * and `danger` the outlined destructive action that fills on hover.
	 */
	variant?: ButtonVariant
	/**
	 * `sm` (default, 36px) for ordinary content and settings actions, `md`
	 * (40px) for form submits, `lg` (48px) for prominent calls to action, `xs`
	 * for value-sized controls that ride along with an id or a toolbar.
	 */
	size?: ButtonSize
	/** Square button holding only an icon; pair it with an accessible name. */
	iconOnly?: boolean
	mobileFullWidth?: boolean
}

/**
 * Layout-stable label swap for buttons whose text changes with state
 * ("Copy" → "Copied", "Create account" → "Creating…"). Every label
 * renders grid-stacked in the same cell so the widest one reserves the width
 * — swapping never shifts layout. The outgoing label exits fast; the incoming
 * one lands slower and slightly delayed, through a light blur that masks the
 * two texts overlapping (same blur-crossfade as the prototype's `copy-swap`).
 *
 * Markup contract: children are `<span data-swap-label>` with `data-active`
 * on the current one and `aria-hidden="true"` on the rest. Pass this style
 * to `css()` alongside layout overrides.
 */
export const [, swapLabelCss] = css.compose({
	'--display': 'inline-grid',
	'--justify-items': 'center',
	'--align-items': 'center',
	'--swap-label_grid-area': '1 / 1',
	'--swap-label_white-space': 'nowrap',

	// Exit: fast, so the old label is mostly gone before the new lands.
	'--swap-label_transition':
		'opacity 90ms var(--ease_out), filter 90ms var(--ease_out), scale 90ms var(--ease_out)',
	'--inactive-label_opacity': 0,
	'--inactive-label_filter': 'blur(3px)',
	'--inactive-label_scale': '0.96',

	// Entrance: slower and slightly delayed — asymmetric on purpose.
	'--active-label_transition':
		'opacity 200ms var(--ease_out) 50ms, filter 200ms var(--ease_out) 50ms, scale 200ms var(--ease_out) 50ms',
	'--reduce-motion_swap-label_transition': 'opacity 90ms var(--ease_out)',
	'--reduce-motion_swap-label_filter': 'none',
	'--reduce-motion_swap-label_scale': 'none',
	'--reduce-motion_active-label_transition':
		'opacity 200ms var(--ease_out) 50ms',
})()

export const pageHeadCss = {
	'--position': 'relative',
	'--text-align': 'center',

	// The glow is a backdrop, so it has to paint under the heading. A
	// positioned pseudo otherwise paints after its static in-flow siblings.
	// `isolate` scopes the negative z-index to this element, so the glow
	// still sits above whatever background this container itself carries.
	'--isolation': 'isolate',
	'--before_content': '""',
	'--before_position': 'absolute',
	'--before_z-index': -1,
	'--before_inset': '-70% -20% -160%',
	'--before_background': `radial-gradient(ellipse 44% 55% at 50% 38%, oklch(from ${colors.text} l c h / 0.05), transparent 72%)`,
	'--before_mask-image': 'var(--kody-pattern)',
	'--before_mask-position': 'center',
	'--before_mask-size': '340px',
	'--before_mask-repeat': 'repeat',
	'--before_pointer-events': 'none',
	'--{&_h1}_margin': 0,
	'--{&_h1}_font-size': 'clamp(2.4rem, 5.5vw, 3.8rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.028em',
	'--{&_h1}_line-height': 1.04,
	'--{&_h1_em}_font-style': 'normal',
	'--{&_h1_em}_color': colors.primaryText,
	'--{&>p}_margin': '1rem auto 0',
	'--{&>p}_color': colors.textMuted,
	'--{&>p}_font-size': '1.08rem',
	'--{&>p}_max-width': '46ch',
	'--{&>p}_text-wrap': 'balance',
} as const

type AccentEdgeSide = 'left' | 'right' | 'top' | 'bottom'
/** Semantic tones for an accent edge, drawn from the theme color tokens. */
export type AccentEdgeTone =
	| 'neutral'
	| 'muted'
	| 'accent'
	| 'warning'
	| 'danger'
type AccentEdgeWidth = 'md' | 'lg'
export type AccentEdge = {
	side: AccentEdgeSide
	tone: AccentEdgeTone
	/** `md` (default) is 3px, `lg` is 4px. */
	width?: AccentEdgeWidth
}

const accentEdgeToneColors = {
	neutral: colors.border,
	muted: colors.textMuted,
	accent: colors.primary,
	warning: colors.warning,
	danger: colors.danger,
} as const satisfies Record<AccentEdgeTone, string>

const accentEdgeWidths = {
	md: '3px',
	lg: '4px',
} as const satisfies Record<AccentEdgeWidth, string>

function accentEdgeCss(
	side: AccentEdgeSide,
	color: string,
	width: AccentEdgeWidth = 'md',
): TokenamiProperties {
	const border = `${accentEdgeWidths[width]} solid ${color}`
	switch (side) {
		case 'left':
			return {
				'--border-left': border,
				'--border-top-left-radius': '0',
				'--border-bottom-left-radius': '0',
			} as const
		case 'right':
			return {
				'--border-right': border,
				'--border-top-right-radius': '0',
				'--border-bottom-right-radius': '0',
			} as const
		case 'top':
			return {
				'--border-top': border,
				'--border-top-left-radius': '0',
				'--border-top-right-radius': '0',
			} as const
		case 'bottom':
			return {
				'--border-bottom': border,
				'--border-bottom-left-radius': '0',
				'--border-bottom-right-radius': '0',
			} as const
	}
}

/**
 * A solid accent edge on one side of a rounded surface. The two corners on
 * that side get radius 0, so the bold edge stays square and never curves;
 * the other corners keep the surface radius. Pass it after the surface
 * in css() or use the card helpers' `accentEdge` option. `kody-custom/no-rounded-accent-edge`
 * rejects hand-rolled thick single-side borders on rounded elements.
 */
export function getAccentEdgeCss(edge: AccentEdge): TokenamiProperties {
	return accentEdgeCss(edge.side, accentEdgeToneColors[edge.tone], edge.width)
}

/**
 * Accent-bar callout: a quiet labeled aside with a solid accent edge on its
 * left side, square against the bar and rounded away from it.
 */
export function getAccentCalloutCss(options?: { accentColor?: string }) {
	const accent =
		options?.accentColor ?? `oklch(from ${colors.primary} l c h / 0.45)`
	return css(
		{
			'--display': 'grid',
			'--gap': '0.35rem',
			'--padding': '0.9rem 1.1rem',
			'--border-radius': radius.md,
		},
		accentEdgeCss('left', accent),
		{
			'--background-color': `oklch(from ${colors.primary} l c h / 0.08)`,
			'--{&::selection,&_*::selection}_background-color': `oklch(from ${colors.primary} l c h / 0.32)`,
		},
	).style
}

/**
 * The lantern Kody holds actually casts light. Screen blend adds warmth over
 * his paws without a background halo. Pass the glow to css() on the
 * positioned wrapper around the mascot illustration. `maxWidth` caps the glow
 * at the wrapper's rendered size.
 */
export function getLanternGlowCss(options: { maxWidth: string }) {
	return {
		'--after_content': '""',
		'--after_position': 'absolute',
		'--after_left': '50%',
		'--after_top': '63%',
		'--after_width': `min(36%, ${options.maxWidth})`,
		'--after_aspect-ratio': '4 / 3',
		'--after_transform': 'translate(-50%, -50%)',
		'--after_border-radius': '50%',
		'--after_background':
			'radial-gradient(closest-side, var(--lantern-glow), transparent 72%)',
		'--after_mix-blend-mode': 'screen',
		'--after_pointer-events': 'none',
		'--motion_after_animation':
			'var(--anim_lantern-breathe) 4.5s ease-in-out infinite alternate',
	} as const
}

type SurfaceCardCssOptions = {
	interactive?: boolean
	accentEdge?: AccentEdge
}

export function getSurfaceCardCss(
	options: SurfaceCardCssOptions = {},
): TokenamiProperties {
	return css(
		surfaceCardCss,
		options.interactive && {
			'--transition': `border-color 160ms ${transitions.easeOut}, transform 160ms ${transitions.easeOut}`,
			'--fine-pointer_hover_border-color': colors.primary,
			'--fine-pointer_hover_transform': 'translateY(-2px)',
			'--reduce-motion_transition': `border-color 160ms ${transitions.easeOut}`,
			'--reduce-motion_hover_transform': 'none',
		},
		options.accentEdge && getAccentEdgeCss(options.accentEdge),
	).style
}

export const stackedPageCss = {
	'--display': 'grid',
	'--gap': spacing.lg,
} as const

/**
 * Vertical pieces of the sticky site header. `styles.css` draws the 1px
 * `.site-header` hairline.
 */
export const siteHeaderNavPaddingBlock = '0.8rem'
export const siteHeaderBrandMinHeight = '44px'
const siteHeaderHairline = '1px'

/**
 * Block size of the sticky site header (`top: 0`). Sticky rails that sit
 * under it use this as their `top` so the rail's natural position at
 * `scrollY=0` equals the sticky offset — otherwise a tall content column
 * engages sticky and nudges the rail down, while a short column leaves it
 * at the natural (higher) spot.
 */
export const siteHeaderHeight = `calc(${siteHeaderNavPaddingBlock} + ${siteHeaderBrandMinHeight} + ${siteHeaderNavPaddingBlock} + ${siteHeaderHairline})`

/**
 * Established viewport top for the first account-rail content (workspace
 * switcher / eyebrow) under the sticky header. Kept as the long-list look;
 * the sticky box itself sticks at `siteHeaderHeight` and
 * `accountRailGapBelowHeader` pads the content down to this line.
 */
const accountRailContentTop = '5rem'

/** Breathing room between the header hairline and the first rail content. */
export const accountRailGapBelowHeader = `calc(${accountRailContentTop} - ${siteHeaderHeight})`

/**
 * Shared shell for every package detail tab (Repo, Files, Settings, …).
 * Same box model as the site header `navCss`: `maxWidth` on the content box
 * with `pageGutter` padding outside it (no `border-box`), so Files keeps the
 * width it already had and lines up with the header. Carries the shirt-pattern
 * whisper so switching tabs does not change background. The app shell leaves
 * these routes unpadded; gutters live here.
 */
export const workspaceTextureCss = {
	'--before_content': pageHeadCss['--before_content'],
	'--before_position': pageHeadCss['--before_position'],
	'--before_z-index': pageHeadCss['--before_z-index'],
	'--before_mask-image': pageHeadCss['--before_mask-image'],
	'--before_mask-position': pageHeadCss['--before_mask-position'],
	'--before_mask-size': pageHeadCss['--before_mask-size'],
	'--before_mask-repeat': pageHeadCss['--before_mask-repeat'],
	'--before_pointer-events': pageHeadCss['--before_pointer-events'],
	'--before_inset': 'auto',
	'--before_top': '-3rem',
	'--before_inset-inline': '0',
	'--before_height': '44rem',
	'--before_background': `radial-gradient(ellipse 46% 55% at 70% 22%, oklch(from ${colors.text} l c h / 0.025), transparent 72%)`,
} as const

export const packageDetailPageCss = css(
	{
		'--position': 'relative',
		'--isolation': 'isolate',
		'--max-width': layoutMaxWidths.extended,
		'--margin-inline': 'auto',
		'--padding': `${spacing.lg} ${pageGutter} ${spacing['2xl']}`,
		'--tablet_padding': `${spacing.md} ${pageGutter} ${spacing.xl}`,
	},
	workspaceTextureCss,
	{
		'--before_inset-inline': '-30%',
		'--{[data-workspace-panel]_&::before}_display': 'none',
	},
).style

export const pageHeaderCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
} as const

export const pageEyebrowCss = {
	'--font-size': typography.fontSize.xs,
	'--letter-spacing': '0.12em',
	'--text-transform': 'uppercase',
	'--color': colors.textMuted,
} as const

export const pageTitleCss = {
	'--margin': 0,
	'--font-size': typography.fontSize.xl,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
} as const

export const pageDescriptionCss = {
	'--margin': 0,
	'--color': colors.textMuted,
} as const

export const cardCss: TokenamiProperties = css(surfaceCardCss, {
	'--padding': spacing.lg,
	'--display': 'grid',
	'--gap': spacing.md,
}).style

export const insetCardCss = {
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.borderSubtle}`,
	'--background-color': colors.background,
	'--display': 'grid',
	'--gap': spacing.xs,
} as const

type CardCssOptions = { accentEdge?: AccentEdge | null }

/** `cardCss`, optionally with a square accent edge on one side. */
export function getCardCss(options: CardCssOptions = {}): TokenamiProperties {
	return options.accentEdge
		? css(cardCss, getAccentEdgeCss(options.accentEdge)).style
		: cardCss
}

/** `insetCardCss`, optionally with a square accent edge on one side. */
export function getInsetCardCss(
	options: CardCssOptions = {},
): TokenamiProperties {
	return options.accentEdge
		? css(insetCardCss, getAccentEdgeCss(options.accentEdge)).style
		: insetCardCss
}

export const cardTitleCss = {
	'--margin': 0,
	'--font-size': typography.fontSize.lg,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
} as const

export const sectionTitleCss = {
	'--margin': 0,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.text,
} as const

export const descriptionCss = {
	'--margin': 0,
	'--color': colors.textMuted,
} as const

/**
 * Native `<details>` / `<summary>` treatment used by the public FAQ and
 * other in-flow disclosures. Keep new disclosures on this object
 * instead of inventing a second accordion.
 */
export const nativeDisclosureCss = {
	'--margin': 0,
	'--{&>summary}_cursor': 'pointer',
	'--{&>summary}_font-weight': 600,
	'--{&>summary}_color': colors.primaryText,
	'--{&>summary}_width': 'fit-content',
	'--{&>summary}_min-height': '44px',
	'--{&>summary}_box-sizing': 'border-box',
	'--{&>summary}_padding-block': '0.55rem',
	'--{&>summary}_transition': `color ${transitions.fast}`,
	'--fine-pointer_{&>summary:hover}_color': colors.text,
	'--{&[open]>summary}_margin-bottom': '0.4rem',
	'--{&>:not(summary)}_display': 'grid',
	'--{&>:not(summary)}_gap': '0.7rem',
	'--{&>:not(summary)}_color': colors.textMuted,
	'--{&>:not(summary)}_font-size': '0.98rem',
	'--{&>:not(summary)}_line-height': 1.5,
	'--motion_{&>:not(summary)}_transition': `opacity 200ms ${transitions.easeOut}, translate 200ms ${transitions.easeOut}`,
	'--starting_{&>:not(summary)}_opacity': 0,
	'--starting_{&>:not(summary)}_translate': '0 4px',
	'--{&_p}_margin': 0,
	'--{&_p}_text-wrap': 'pretty',
	'--{&_a}_color': colors.primaryText,
	'--{&_a}_font-weight': 600,
	'--{&_a}_width': 'fit-content',
	'--{&_a}_font-size': typography.fontSize.sm,
} as const

export const fieldCss = {
	'--display': 'grid',
	'--gap': '0.45rem',
	'--min-width': '0',
} as const

export const fieldLabelCss = {
	'--font-size': '0.92rem',
	'--font-weight': 600,
	'--color': colors.text,
} as const

/** Label row with a trailing quiet action ("Forgot password?"). */
export const fieldLabelRowCss = {
	'--display': 'flex',
	'--align-items': 'baseline',
	'--justify-content': 'space-between',
	'--gap': spacing.md,
} as const

export const fieldDescriptionCss = {
	'--margin': 0,
	'--font-size': '0.92rem',
	'--color': colors.textMuted,
} as const

export const fieldErrorCss = {
	'--margin': 0,
	'--font-size': '0.92rem',
	'--color': colors.error,
} as const

/** Native checkbox and radio: the theme accent at a touch-friendly size. */
export const choiceControlCss = {
	'--flex': 'none',
	'--width': '1.125rem',
	'--height': '1.125rem',
	'--margin': 0,
	'--accent-color': colors.primary,
	'--cursor': 'pointer',
	'--disabled_cursor': 'not-allowed',
} as const

/**
 * The inline "working on it" spinner that sits beside a line of status text
 * (connecting an agent, loading the timeline). Decorative — the sentence next
 * to it carries the meaning — so it simply stops under reduced motion.
 */
export const inlineSpinnerCss = {
	'--flex': 'none',
	'--width': '1rem',
	'--height': '1rem',
	'--box-sizing': 'border-box',
	'--border': `2px solid ${colors.border}`,
	'--border-top-color': colors.primary,
	'--border-radius': radius.full,
	'--motion_animation': 'var(--anim_inline-spinner-spin) 0.8s linear infinite',
} as const

const visuallyHidden = css.compose({
	'--position': 'absolute',
	'--width': '1px',
	'--height': '1px',
	'--padding': 0,
	'--margin': '-1px',
	'--overflow': 'hidden',
	'--clip': 'rect(0, 0, 0, 0)',
	'--white-space': 'nowrap',
	'--border': '0',
})

export const [visuallyHiddenClass, visuallyHiddenCss] = visuallyHidden()

export const [skipLinkClass] = css.compose({
	includes: [visuallyHidden],
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
	'--focus-visible_position': 'fixed',
	'--focus-visible_top': 'var(--space_sm)',
	'--focus-visible_left': 'var(--space_sm)',
	'--focus-visible_z-index': 1000,
	'--focus-visible_width': 'auto',
	'--focus-visible_height': 'auto',
	'--focus-visible_margin': 0,
	'--focus-visible_padding': 'var(--space_sm) var(--space_md)',
	'--focus-visible_overflow': 'visible',
	'--focus-visible_clip': 'auto',
	'--focus-visible_white-space': 'normal',
	'--focus-visible_border': '1px solid var(--color_primary)',
	'--focus-visible_border-radius': 'var(--radius_md)',
	'--focus-visible_background-color': 'var(--color_surface)',
	'--focus-visible_color': 'var(--color_primary-text)',
	'--focus-visible_font-weight': 'var(--weight_semibold)',
})()

export const listCss = {
	'--margin': 0,
	'--padding-left': spacing.lg,
	'--display': 'grid',
	'--gap': spacing.xs,
	'--color': colors.text,
} as const

export const detailGridCss = {
	'--display': 'grid',
	'--grid-template-columns': 'repeat(auto-fit, minmax(min(14rem, 100%), 1fr))',
	'--gap': spacing.md,
} as const

export const detailItemCss = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--align-content': 'start',
	'--min-width': '0',
} as const

export const detailLabelCss = {
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.medium,
	'--color': colors.textMuted,
} as const

export const detailValueCss = {
	'--display': 'block',
	'--max-width': '100%',
	'--min-width': '0',
	'--color': colors.text,
	'--overflow-wrap': 'anywhere',
	'--white-space': 'normal',
} as const

/**
 * Rounded plate behind uploaded or third-party logos. Always white (and
 * dark ink for `currentColor` marks) so logos that were authored for a
 * light field stay legible in dark mode without per-logo theme variants.
 */
export function getLogoWellCss(
	options: {
		size: string
		radius: string
		borderWidth?: string
	} = { size: '3.2rem', radius: '12px' },
) {
	return {
		'--display': 'grid',
		'--place-items': 'center',
		'--flex': 'none',
		'--box-sizing': 'border-box',
		'--width': options.size,
		'--height': options.size,
		'--border-radius': options.radius,
		'--border': `${options.borderWidth ?? '1px'} solid ${colors.border}`,
		'--background-color': colors.logoWell,
		'--color': colors.logoWellInk,
		'--overflow': 'hidden',
	} as const
}

/**
 * Row of underline link tabs (page sections, package tabs). Draws the
 * baseline and scrolls sideways instead of wrapping when the tabs outgrow
 * the column, so the row keeps one height at every width.
 */
export const underlineLinkTabsCss: TokenamiProperties = {
	'--position': 'relative',
	'--display': 'flex',
	'--align-items': 'stretch',
	'--gap': spacing.md,

	// Inset shadow, not a border: the scroll box would clip a tab underline
	// pulled down over a border, but paints it over its own shadow.
	'--box-shadow': `inset 0 -1px 0 ${colors.border}`,
	'--overflow-x': 'auto',
	'--overscroll-behavior-x': 'contain',

	// A visible thin bar, so a mouse without a sideways wheel can reach
	// overflowed tabs.
	'--scrollbar-width': 'thin',
}

/** One underline link tab; `aria-current="page"` marks the current tab. */
export const underlineLinkTabCss: TokenamiProperties = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--flex-shrink': 0,
	'--min-height': '44px',
	'--box-sizing': 'border-box',
	'--padding': '0 0.15rem',
	'--border-bottom': '2px solid transparent',
	'--color': colors.textMuted,
	'--font-size': '0.95rem',
	'--font-weight': 550,
	'--white-space': 'nowrap',
	'--text-decoration': 'none',
	'--transition': `color ${transitions.fast}, border-color ${transitions.fast}`,
	'--hover_color': colors.text,
	'--focus-visible_outline': `2px solid ${colors.primary}`,
	'--focus-visible_outline-offset': '-2px',
	'--focus-visible_border-radius': radius.sm,
	'--current_color': colors.text,
	'--current_border-bottom-color': colors.primary,
}
