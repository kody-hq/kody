import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'

export function WorkspaceFileStatus({
	message,
	action,
}: {
	message: string
	action?: { label: string; href: string } | { label: string; run: () => void }
}) {
	const control = {
		'--font-size': '12px',
		'--min-height': '28px',
		'--padding': `${spacing.xs} ${spacing.sm}`,
	}
	return (
		<div
			{...css({
				'--display': 'grid',
				'--justify-items': 'center',
				'--gap': spacing.md,
				'--padding': `${spacing.xl} ${spacing.md}`,
				'--text-align': 'center',
			})}
		>
			<p
				role="status"
				{...css({
					'--margin': 0,
					'--color': colors.textMuted,
					'--font-size': '13px',
				})}
			>
				{message}
			</p>
			{action &&
				('href' in action ? (
					<Button
						variant="secondary"
						size="md"
						reloadDocument
						{...css(control)}
						href={action.href}
					>
						{action.label}
					</Button>
				) : (
					<Button
						type="button"
						variant="secondary"
						size="md"
						{...css(control)}
						onClick={action.run}
					>
						{action.label}
					</Button>
				))}
		</div>
	)
}
