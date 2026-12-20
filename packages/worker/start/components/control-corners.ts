import { css } from '@tokenami/css'

// Controls share the same rounded fallback. Browsers that support corner-shape
// use a larger radius to keep the superellipse visually the same size.
export const controlCorners = css.compose({
	'--border-radius': '0.625rem',
	'--squircle_border-radius': '1.125rem',
	'--squircle_corner-shape': 'squircle',
})

export const compactCorners = css.compose({
	'--border-radius': '0.375rem',
	'--squircle_border-radius': '0.75rem',
	'--squircle_corner-shape': 'squircle',
})
