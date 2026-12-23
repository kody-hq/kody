/** @jsxImportSource @emotion/react */
import { renderIcon } from './icon.tsx'
import { NotificationRow } from './notification-row.tsx'
import { Button } from './button.tsx'
import type { CSSObject } from '@emotion/react'
import { useSyncExternalStore } from 'react'
import {
	listToasts,
	subscribeToasts,
	toast,
	type ToastRecord,
	type ToastTone,
} from '#client/toast.ts'
import {
	getAccentEdgeCss,
	type AccentEdgeTone,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

const emptyToasts: Array<ToastRecord> = []
function serverSnapshot() {
	return emptyToasts
}
export function Toaster() {
	const toasts = useSyncExternalStore(
		subscribeToasts,
		listToasts,
		serverSnapshot,
	)

	if (toasts.length === 0) return null

	return (
		<ol data-testid="toaster" aria-label="Notifications" css={toasterListCss}>
			{toasts.map((item) => (
				<li key={item.id} css={toastItemCss}>
					<ToastCard item={item} />
				</li>
			))}
		</ol>
	)
}

function ToastCard({ item }: { item: ToastRecord }) {
	if (item.open)
		return (
			<div
				role="status"
				data-testid="toast"
				css={{
					background: colors.surface,
					boxShadow: shadows.md,
					borderRadius: radius.lg,
					border: '1px solid ' + colors.borderSubtle,
				}}
			>
				<NotificationRow
					title={item.message}
					body={item.description}
					open={item.open}
					reply={item.action?.onClick}
					dismiss={() => toast.dismiss(item.id)}
				/>
			</div>
		)
	const live = item.tone === 'error' ? 'assertive' : 'polite'
	const role = item.tone === 'error' ? 'alert' : 'status'

	return (
		<div
			role={role}
			aria-live={live}
			aria-atomic="true"
			data-testid="toast"
			data-toast-tone={item.tone}
			css={toastCardCss(item.tone)}
		>
			<div css={toastCopyCss}>
				<p css={toastMessageCss}>{item.message}</p>
				{item.description ? (
					<p css={toastDescriptionCss}>{item.description}</p>
				) : null}
			</div>
			{item.action ? (
				<Button
					type="button"
					data-testid="toast-action"
					variant="ghost"
					size="sm"
					css={{
						color: colors.primaryText,
						'@media (pointer: coarse)': { minHeight: 44 },
					}}
					onClick={() => item.action?.onClick()}
				>
					{item.action.label}
				</Button>
			) : null}
			{item.dismissible ? (
				<Button
					type="button"
					aria-label="Dismiss notification"
					data-testid="toast-dismiss"
					variant="ghost"
					size="sm"
					iconOnly
					css={toastDismissButtonCss}
					onClick={() => toast.dismiss(item.id)}
				>
					{renderIcon('close', { size: '14px' })}
				</Button>
			) : null}
		</div>
	)
}

function toastAccentTone(tone: ToastTone): AccentEdgeTone {
	switch (tone) {
		case 'success':
			return 'accent'
		case 'error':
			return 'danger'
		case 'info':
			return 'muted'
		default: {
			const exhaustive: never = tone
			return exhaustive
		}
	}
}

const toasterListCss: CSSObject = {
	position: 'fixed' as const,
	left: '50%',
	'[data-kody-app] &': {
		top: 'calc(env(safe-area-inset-top, 0px) + 0.75rem)',
		bottom: 'auto',
	},
	bottom: `max(${spacing.xl}, env(safe-area-inset-bottom))`,
	transform: 'translateX(-50%)',
	zIndex: 1100,
	display: 'grid',
	gap: spacing.sm,
	margin: 0,
	padding: 0,
	listStyle: 'none',
	width: 'min(28rem, calc(100vw - 2rem))',
	pointerEvents: 'none' as const,
}

const toastItemCss: CSSObject = {
	pointerEvents: 'auto' as const,
}

function toastCardCss(tone: ToastTone): CSSObject {
	return {
		display: 'flex',
		alignItems: 'center',
		gap: spacing.xs,
		padding: `${spacing.xs} ${spacing.xs} ${spacing.xs} ${spacing.md}`,
		minHeight: 44,
		backgroundColor: colors.surface,
		color: colors.text,
		boxShadow: shadows.md,
		borderRadius: radius.lg,
		border: `1px solid ${colors.border}`,
		...getAccentEdgeCss({ side: 'left', tone: toastAccentTone(tone) }),
	}
}

const toastCopyCss: CSSObject = {
	overflowWrap: 'anywhere',
	display: 'grid',
	gap: spacing.xs,
	minWidth: 0,
	flex: 1,
}

const toastMessageCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	fontWeight: typography.fontWeight.medium,
}

const toastDescriptionCss: CSSObject = {
	margin: 0,
	fontSize: typography.fontSize.sm,
	color: colors.textMuted,
}

const toastDismissButtonCss: CSSObject = {
	minWidth: '2.25rem',
	minHeight: '2.25rem',
	padding: 0,
	color: colors.textMuted,
	'@media (pointer: coarse)': { minWidth: 44, minHeight: 44 },
	lineHeight: 1,
}
