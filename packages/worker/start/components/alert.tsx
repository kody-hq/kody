import { css, type Variants } from '@tokenami/css'
import type { ComponentProps } from 'react'

const alertCss = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_md)',
	'--border-radius': 'var(--radius_md)',
	'--border-width': '1px',
	'--border-style': 'solid',
	'--font-size': 'var(--size_sm)',
	variants: {
		tone: {
			info: {
				'--border-color': 'var(--color_primary)',
				'--background-color': 'var(--color_primary-softest)',
				'--color': 'var(--color_text)',
			},
			error: {
				'--border-color': 'var(--color_danger)',
				'--background-color':
					'color-mix(in srgb, var(--color_danger) 8%, var(--color_surface))',
				'--color': 'var(--color_danger)',
			},
		},
	},
})

export type AlertProps = ComponentProps<'div'> & Variants<typeof alertCss>

/**
 * A boxed message. It sets no role: pass `role="alert"` for an error that
 * appears after a user action, `role="status"` for a polite update, and
 * nothing for a message that is part of the page from the start.
 */
export function Alert({ tone = 'info', ...props }: AlertProps) {
	const [className, style] = alertCss({ tone }, props)
	return <div {...props} className={className} style={style} />
}
