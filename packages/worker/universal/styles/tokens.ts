// Color tokens
export const colors = {
	primary: 'var(--color_primary)',
	primaryHover: 'var(--color_primary-hover)',
	primaryActive: 'var(--color_primary-active)',
	primaryText: 'var(--color_primary-text)',
	primarySoftest: 'var(--color_primary-softest)',
	primarySoft: 'var(--color_primary-soft)',
	primarySoftStrong: 'var(--color_primary-soft-strong)',
	onPrimary: 'var(--color_on-primary)',
	background: 'var(--color_background)',
	surface: 'var(--color_surface)',
	text: 'var(--color_text)',
	textMuted: 'var(--color_text-muted)',
	border: 'var(--color_border)',
	borderSubtle: 'var(--color_border-subtle)',
	fieldBorder: 'var(--color_field-border)',
	danger: 'var(--color_danger)',
	dangerHover: 'var(--color_danger-hover)',
	onDanger: 'var(--color_on-danger)',
	warning: 'var(--color_warning)',
	warningText: 'var(--color_warning-text)',
	error: 'var(--color_danger)',
	errorHover: 'var(--color_danger-hover)',
	/**
	 * Fixed white plate behind uploaded / third-party logos so dark marks
	 * (GitHub, monochrome SVGs) stay readable in dark mode and colorful
	 * marks stay consistent across themes. The white token stays constant.
	 */
	logoWell: 'var(--color_white)',
	/** Ink for `currentColor` marks sitting on {@link colors.logoWell}. */
	logoWellInk: 'var(--color_logo-well-ink)',
	/**
	 * Ink on a fixed dark scrim (YouTube play badge, watch overlay close).
	 * Theme `onPrimary` is near-black in dark mode and would vanish on
	 * `rgba(0, 0, 0, 0.72)`. Same white as light-mode `--color-on-primary`.
	 */
	onScrim: 'var(--color_on-scrim)',
} as const

// Typography tokens
export const typography = {
	fontFamily: 'var(--font_body)',
	fontFamilyDisplay: 'var(--font_display)',
	fontFamilyBody: 'var(--font_body)',
	fontFamilyMono: 'var(--font_mono)',
	fontSize: {
		xs: 'var(--size_xs)',
		sm: 'var(--size_sm)',
		base: 'var(--size_base)',
		lg: 'var(--size_lg)',
		xl: 'var(--size_xl)',
		'2xl': 'var(--size_2xl)',
	} as const,
	fontWeight: {
		normal: 'var(--weight_normal)',
		medium: 'var(--weight_medium)',
		semibold: 'var(--weight_semibold)',
		bold: 'var(--weight_bold)',
	} as const,
} as const

// Spacing tokens
export const spacing = {
	xs: 'var(--space_xs)',
	sm: 'var(--space_sm)',
	md: 'var(--space_md)',
	lg: 'var(--space_lg)',
	xl: 'var(--space_xl)',
	'2xl': 'var(--space_2xl)',
} as const

// Border radius tokens
export const radius = {
	sm: 'var(--radius_sm)',
	md: 'var(--radius_md)',
	lg: 'var(--radius_lg)',
	xl: 'var(--radius_xl)',
	card: 'var(--radius_card)',
	full: 'var(--radius_full)',
} as const

// Shadow tokens
export const shadows = {
	sm: 'var(--shadow_sm)',
	md: 'var(--shadow_md)',
} as const

// Transition tokens
export const transitions = {
	fast: 'var(--transition_fast)',
	normal: 'var(--transition_normal)',
	easeOut: 'var(--ease_out)',
	// Literal twin of --ease-out (public/styles.css) for WAAPI call sites,
	// which cannot resolve CSS custom properties in easing strings.
	easeOutValue: 'cubic-bezier(0.22, 1, 0.36, 1)',
} as const

// Standalone host and error documents need these values at Worker startup.
// Keep this module independent of component styles and their runtime.
export const layoutMaxWidths = {
	narrow: '48rem',
	content: '64rem',
	extended: '72rem',
	wide: '96rem',
} as const

/**
 * Reading-column width for articles and guides. Page chrome (header, footer,
 * marketing sections) uses `layoutMaxWidths.extended` instead.
 */
export const articleMeasure = '43rem'

/**
 * Horizontal inset every page container carries inside its max-width box.
 * The site header, the footer, and the redesigned sections all use it, so a
 * container that skips it renders wider than the nav above it.
 */
export const pageGutter = 'clamp(1.25rem, 4vw, 2.5rem)'
