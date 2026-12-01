import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const styles = readFileSync(
	resolve(import.meta.dirname, '../packages/worker/public/styles.css'),
	'utf8',
)

/**
 * The spacing custom properties from the app stylesheet, as a `:root` rule.
 * Component fixtures that render without `styles.css` need them because
 * `spacing.*` tokens resolve to `var(--spacing-*)`.
 */
export const spacingTokenCss = `:root{${(
	styles.match(/--spacing-(?:xs|sm|md|lg|xl|2xl):[^;]+;/g) ?? []
).join('')}}`
