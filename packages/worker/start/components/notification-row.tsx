/** @jsxImportSource @emotion/react */
import { colors, spacing } from '#universal/styles/tokens.ts'
import { Button } from './button.tsx'
import { renderIcon } from './icon.tsx'

const control = {
	width: 44,
	height: 44,
	padding: 0,
	color: colors.textMuted,
	flexShrink: 0,
}

export function NotificationRow({
	title,
	body,
	open,
	reply,
	dismiss,
}: {
	title: string
	body?: string
	open: () => void
	reply?: () => void
	dismiss: () => void
}) {
	return (
		<div
			css={{
				display: 'flex',
				alignItems: 'center',
				width: '100%',
				minWidth: 0,
			}}
		>
			<Button
				variant="ghost"
				data-testid="toast-action"
				onClick={open}
				css={{
					minWidth: 0,
					flex: 1,
					display: 'grid',
					justifyItems: 'start',
					justifyContent: 'stretch',
					textAlign: 'start',
					padding: spacing.sm,
					paddingInlineStart: spacing.md,
					height: 'auto',
					minHeight: 44,
					lineHeight: 1.35,
					whiteSpace: 'normal',
					overflowWrap: 'anywhere',
				}}
			>
				<strong
					css={{
						fontSize: '0.8125rem',
						color: colors.text,
						overflow: 'hidden',
						whiteSpace: 'nowrap',
						textOverflow: 'ellipsis',
						maxWidth: '100%',
					}}
				>
					{title}
				</strong>
				{body ? (
					<span
						css={{
							fontSize: '0.8125rem',
							fontWeight: 400,
							color: colors.textMuted,
							display: '-webkit-box',
							WebkitLineClamp: 2,
							WebkitBoxOrient: 'vertical',
							overflow: 'hidden',
						}}
					>
						{body}
					</span>
				) : null}
			</Button>
			{reply ? (
				<Button
					variant="ghost"
					iconOnly
					aria-label="Reply"
					onClick={reply}
					css={control}
				>
					<svg
						aria-hidden="true"
						width="17"
						height="17"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.8"
						strokeLinecap="round"
						strokeLinejoin="round"
					>
						<path d="M10 5 3 12l7 7v-4c6 0 9 1 11 4-1-7-4-10-11-10z" />
					</svg>
				</Button>
			) : null}
			<Button
				variant="ghost"
				iconOnly
				aria-label="Dismiss notification"
				data-testid="toast-dismiss"
				onClick={dismiss}
				css={control}
			>
				{renderIcon('close', { size: '14px' })}
			</Button>
		</div>
	)
}
