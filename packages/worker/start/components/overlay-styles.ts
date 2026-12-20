import { css } from '@tokenami/css'

export const overlayPositionerCss = { '--z-index': 1000 } as const

export const [, overlayPopupCss] = css.compose({
	'--box-sizing': 'border-box',
	'--max-width': 'var(--available-width)',
	'--max-height': 'min(280px, var(--available-height))',
	'--overflow-y': 'auto',
	'--padding': 'var(--space_xs)',
	'--border': '1px solid var(--color_border-subtle)',
	'--border-radius': 'var(--radius_md)',
	'--box-shadow': 'var(--shadow_md)',
	'--background': 'var(--color_surface)',
	'--color': 'var(--color_text)',
	'--font-size': '13px',
	'--outline': 'none',
})()

export const [, overlayItemCss] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--padding': 'var(--space_sm)',
	'--border-radius': 'var(--radius_sm)',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--cursor': 'default',
	'--outline': 'none',
	'--highlighted_background': 'var(--color_primary-soft)',
	'--data-disabled_opacity': 0.5,
})()
