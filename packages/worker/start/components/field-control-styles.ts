import { compactCorners, controlCorners } from './control-corners.ts'
import { css } from '@tokenami/css'
import type { CSSProperties } from 'react'

export type FieldControlStyleOptions = {
	/** Forms use md (48px), dense rows and toolbars use sm (36px). */
	size?: 'sm' | 'md'
	/** Use a canvas well on surface panels and a surface well on the canvas. */
	background?: 'canvas' | 'surface'
}

// In-place editors match the document text around them. Forward native
// inheritance through css() so it reads the parent's computed font.
export const documentTextStyle: CSSProperties = {
	font: 'inherit',
	letterSpacing: 'inherit',
	textAlign: 'inherit',
}

// Set on a dense panel to size the field controls it contains.
export const compactControlCss = {
	'--control-font-size': '0.875rem',
	'--control-line-height': '1.5',
	'--control-padding-y': 'var(--space_field-sm-y)',
	'--control-padding-x': 'var(--space_field-sm-x)',
} as const

const background = {
	canvas: { '--background-color': 'var(--color_background)' },
	surface: { '--background-color': 'var(--color_surface)' },
} as const
const [, md] = controlCorners()
const [, sm] = compactCorners()
const corners = { md, sm }

const fieldBox = css.compose({
	'--min-width': '0',
	'--width': '100%',
	'--max-width': '100%',
	'--box-sizing': 'border-box',
	'--border': '1px solid var(--color_field-border)',
	'--transition': 'border-color 160ms var(--ease_out)',
})

const [, compactField] = css.compose({
	includes: [compactCorners],
	'--font':
		'400 var(--_control-font-size, 0.875rem)/var(--_control-line-height, 1.5) var(--font_body)',
	'--padding':
		'var(--_control-padding-y, var(--space_field-sm-y)) var(--_control-padding-x, var(--space_field-sm-x))',
	'---caret-inset': 'var(--space_field-sm-x)',
})()

// Dense panels adjust every descendant field through the configured control
// properties. The size variant provides the fallback outside those panels.
export const fieldControl = css.compose({
	includes: [fieldBox],
	'--font':
		'400 var(--_control-font-size, 1rem)/var(--_control-line-height, 1.2) var(--font_body)',
	'--color': 'var(--color_text)',
	'--min-height': 'var(--_control-min-height, auto)',
	'--padding':
		'var(--_control-padding-y, var(--space_field-y)) var(--_control-padding-x, var(--space_field-x))',
	'--text-overflow': 'ellipsis',
	'--placeholder_color': 'var(--color_text-muted)',
	'--placeholder_opacity': 1,
	'--focus_border-color': 'var(--color_primary)',
	'--focus_box-shadow':
		'0 0 0 3px oklch(from var(--color_primary) l c h / 0.25)',
	'--invalid_border-color': 'var(--color_danger)',
	'--disabled_cursor': 'not-allowed',
	'--disabled_opacity': 0.6,
	variants: {
		background,
		size: {
			md: corners.md,
			sm: compactField,
		},
		kind: {
			textarea: { '--resize': 'vertical', '--min-height': '7rem' },
			select: {
				'--appearance': 'none',
				'--cursor': 'pointer',
				'--padding-right':
					'calc(var(---caret-inset, var(--space_field-x)) + var(--space_md))',
				'--background-image': 'var(--select-caret)',
				'--background-repeat': 'no-repeat',
				'--background-position':
					'right var(---caret-inset, var(--space_field-x)) center',
				'--background-size': '8px 5px',
			},
			// The group owns the border, corners, background and focus ring.
			grouped: {
				'--flex': '1 1 auto',
				'--width': 'auto',
				'--border': 'none',
				'--border-radius': '0',
				'--squircle_border-radius': '0',
				'--squircle_corner-shape': 'round',
				'--background-color': 'transparent',
				'--focus_box-shadow': 'none',
			},
		},
	},
})

// Native file pickers and Base UI comboboxes also use the field treatment.
export const [, fieldControlCss] = fieldControl({
	size: 'md',
	background: 'surface',
})
export const [, selectControlCss] = fieldControl({
	size: 'md',
	background: 'surface',
	kind: 'select',
})

export const inputGroup = css.compose({
	includes: [fieldBox],
	'--display': 'flex',
	'--align-items': 'stretch',
	'--overflow': 'hidden',
	'--focus-within_border-color': 'var(--color_primary)',
	'--focus-within_box-shadow':
		'0 0 0 3px oklch(from var(--color_primary) l c h / 0.25)',
	'--{&:has([aria-invalid="true"])}_border-color': 'var(--color_danger)',
	'--{&:has(:disabled)}_cursor': 'not-allowed',
	'--{&:has(:disabled)}_opacity': 0.6,
	variants: { size: corners, background },
})

export const inputAddon = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--flex': 'none',
	'--min-width': '0',
	'--padding-inline': 'var(--_control-padding-x, var(--space_field-x))',
	'--border-inline-end': '1px solid var(--color_field-border)',
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
	'--white-space': 'nowrap',
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	variants: {
		background: { canvas: background.surface, surface: background.canvas },
		size: {
			md: {},
			sm: {
				'--padding-inline':
					'var(--_control-padding-x, var(--space_field-sm-x))',
			},
		},
	},
})
