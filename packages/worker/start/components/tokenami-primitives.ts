import {
	buttonSizes,
	controlSizes,
	type ButtonSize,
	type ButtonStyleOptions,
	type FieldControlStyleOptions,
} from '#universal/styles/style-primitives.ts'
import { colors, transitions, typography } from '#universal/styles/tokens.ts'

export function squircleStyles(size: ButtonSize) {
	const { radius, squircleRadius } = buttonSizes[size]
	return {
		'--border-radius': radius,
		'--squircle_border-radius': squircleRadius,
		'--squircle_corner-shape': 'squircle',
	} as const
}

const press = 'translateY(0) scale(0.97)'
const raise = 'translateY(-1px)'
const buttonTones = {
	primary: {
		'--background-color': 'var(--color_primary)',
		'--color': 'var(--color_onPrimary)',
		'--button-hover_background-color': 'var(--color_primaryHover)',
		'--button-hover_color': 'var(--color_onPrimary)',
		'--button-hover_transform': raise,
		'--button-hover_box-shadow': `0 6px 20px -8px oklch(from ${colors.primary} l c h / 0.6)`,
	},
	secondary: {
		'--background-color': 'transparent',
		'--color': 'var(--color_text)',
		'--box-shadow': `inset 0 0 0 1.5px ${colors.border}`,
		'--button-hover_background-color': 'var(--color_surface)',
		'--button-hover_color': 'var(--color_text)',
		'--button-hover_transform': raise,
		'--button-hover_box-shadow': `inset 0 0 0 1.5px ${colors.textMuted}`,
	},
	ghost: {
		'--background-color': 'transparent',
		'--color': 'var(--color_text)',
		'--button-hover_background-color': `color-mix(in srgb, ${colors.text} 8%, transparent)`,
		'--button-hover_color': 'var(--color_text)',
	},
	danger: {
		'--background-color': 'transparent',
		'--color': 'var(--color_danger)',
		'--box-shadow': `inset 0 0 0 1.5px ${colors.danger}`,
		'--relative-color_box-shadow': `inset 0 0 0 1.5px oklch(from ${colors.danger} l c h / 0.45)`,
		'--button-hover_background-color': `oklch(from ${colors.danger} l c h / 0.12)`,
		'--button-hover_transform': raise,
		'--button-hover_box-shadow': `inset 0 0 0 1.5px ${colors.danger}`,
	},
} as const

export function buttonStyles({
	variant = 'primary',
	size = 'sm',
	iconOnly,
	mobileFullWidth,
}: ButtonStyleOptions) {
	const values = buttonSizes[size]
	return {
		'--box-sizing': 'border-box',
		'--display': 'inline-flex',
		'--align-items': 'center',
		'--justify-content': 'center',
		'--gap': values.gap,
		'--min-height': values.height,
		'--padding': iconOnly
			? '0'
			: `${values.paddingBlock} ${values.paddingInline}`,
		'--min-width': iconOnly ? values.height : undefined,
		'--flex': iconOnly ? 'none' : undefined,
		'--margin': '0',
		'--border': 'none',
		'--font': `${values.font} ${typography.fontFamilyDisplay}`,
		'--text-align': 'center',
		'--text-decoration': 'none',
		'--white-space': 'nowrap',
		'--cursor': 'pointer',
		...squircleStyles(size),
		'--coarse_min-height': values.coarseHeight,
		'--coarse_min-width': iconOnly ? values.coarseHeight : undefined,
		'--transition': `background-color 160ms ${transitions.easeOut}, color 160ms ${transitions.easeOut}, transform 160ms ${transitions.easeOut}, box-shadow 160ms ${transitions.easeOut}, opacity 160ms ${transitions.easeOut}`,
		'--disabled_cursor': 'not-allowed',
		'--disabled_opacity': '0.7',
		'--button-active_transform': press,
		...buttonTones[variant],
		'--mobile_width': mobileFullWidth ? '100%' : undefined,
		'--reduced_transition': `background-color ${transitions.normal}, border-color ${transitions.normal}, color ${transitions.normal}, opacity ${transitions.normal}, box-shadow ${transitions.normal}`,
		'--reduced_button-hover_transform': 'none',
		'--reduced_button-active_transform': 'none',
	} as const
}

export function fieldControlStyles({
	size = 'md',
	background,
}: FieldControlStyleOptions) {
	const values = controlSizes[size]
	return {
		'--font': `400 var(--control-font-size, ${values.font})/var(--control-line-height, ${values.lineHeight}) ${typography.fontFamilyBody}`,
		'--color': 'var(--color_text)',
		'--background-color':
			background === 'canvas'
				? 'var(--color_background)'
				: 'var(--color_surface)',
		'--border': `1px solid ${colors.fieldBorder}`,
		...squircleStyles(values.squircle),
		'--padding': `var(--control-padding-y, ${values.paddingY}) var(--control-padding-x, ${values.paddingX})`,
		'--min-height': 'var(--control-min-height, auto)',
		'--min-width': '0',
		'--width': '100%',
		'--max-width': '100%',
		'--box-sizing': 'border-box',
		'--transition': `border-color 160ms ${transitions.easeOut}`,
		'--text-overflow': 'ellipsis',
		'--placeholder_color': 'var(--color_textMuted)',
		'--placeholder_opacity': '1',
		'--focus_border-color': 'var(--color_primary)',
		'--focus_box-shadow': `0 0 0 3px oklch(from ${colors.primary} l c h / 0.25)`,
		'--invalid_border-color': 'var(--color_error)',
		'--disabled_cursor': 'not-allowed',
		'--disabled_opacity': '0.6',
	} as const
}
