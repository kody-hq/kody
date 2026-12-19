/** @jsxImportSource @emotion/react */
import type { ComponentProps, CSSProperties } from 'react'
import { css, reactStyle } from './tokenami.ts'

type AlertTone = 'info' | 'error'

const alert = css.compose({
	'--margin': '0',
	'--padding': 'var(--spacing_md)',
	'--border-radius': 'var(--radii_md)',
	'--border-width': '1px',
	'--border-style': 'solid',
	'--font-size': 'var(--font-size_sm)',
	variants: {
		tone: {
			info: {
				'--border-color': 'var(--color_primary)',
				'--background-color': 'var(--color_primarySoftest)',
				'--color': 'var(--color_text)',
			},
			error: {
				'--border-color': 'var(--color_error)',
				'--background-color':
					'color-mix(in srgb, var(--color-danger) 8%, var(--color-surface))',
				'--color': 'var(--color_error)',
			},
		},
	},
})

export type AlertProps = ComponentProps<'div'> & { tone?: AlertTone }

/**
 * A boxed message. It sets no role: pass `role="alert"` for an error that
 * appears after a user action, `role="status"` for a polite update, and
 * nothing for a message that is part of the page from the start.
 */
export function Alert({ tone = 'info', ...props }: AlertProps) {
	const [className, style] = alert(
		{ tone },
		{ ...props, style: reactStyle(props.style) },
	)
	return <div {...props} className={className} style={style as CSSProperties} />
}
