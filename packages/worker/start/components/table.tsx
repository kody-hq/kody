import { css } from '@tokenami/css'
import type { ComponentProps } from 'react'

// Cell and caption defaults live in the global layer so a cell's own styles win.
const tableCss = css.compose({
	'--width': '100%',
	'--border-collapse': 'collapse',
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text)',
})

export type TableProps = ComponentProps<'table'>

/**
 * A native data table with the shared cell styling. Compose it with native
 * `caption`, `thead`, `tbody`, `tr`, `th scope`, and `td` children, and name it
 * with a `caption`, `aria-label`, or `aria-labelledby`.
 */
export function Table(props: TableProps) {
	const [className, style] = tableCss(props)
	return (
		// oxlint-disable-next-line kody-custom/no-raw-table -- this is the shared Table.
		<table {...props} data-kody-table="" className={className} style={style} />
	)
}
