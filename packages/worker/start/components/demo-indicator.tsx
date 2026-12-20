import { css } from '@tokenami/css'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'

export function DemoIndicator() {
	return (
		<span
			data-testid="demo-indicator"
			{...css({
				'--font-size': typography.fontSize.xs,
				'--font-weight': typography.fontWeight.medium,
				'--color': colors.textMuted,
				'--border': `1px solid ${colors.border}`,
				'--border-radius': '0.375rem',
				'--padding': `0 ${spacing.xs}`,
				'--line-height': 1.6,
				'--letter-spacing': '0.02em',
				'--text-transform': 'uppercase',
			})}
		>
			Demo
		</span>
	)
}
