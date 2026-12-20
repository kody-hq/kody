import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from './button.tsx'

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
import { colors, radius, shadows, spacing } from '#universal/styles/tokens.ts'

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
		<ol
			data-testid="toaster"
			aria-label="Notifications"
			className={toasterListClass}
		>
			{toasts.map((item) => (
				<li key={item.id} {...css(toastItemCss)}>
					<ToastCard item={item} />
				</li>
			))}
		</ol>
	)
}

function ToastCard({ item }: { item: ToastRecord }) {
	const live = item.tone === 'error' ? 'assertive' : 'polite'
	const role = item.tone === 'error' ? 'alert' : 'status'

	return (
		<div
			role={role}
			aria-live={live}
			aria-atomic="true"
			data-testid="toast"
			data-toast-tone={item.tone}
			{...css(toastCardCss(item.tone))}
		>
			<div className={toastCopyClass}>
				<p className={toastMessageClass}>{item.message}</p>
				{item.description ? (
					<p className={toastDescriptionClass}>{item.description}</p>
				) : null}
			</div>
			{item.action ? (
				<Button
					type="button"
					data-testid="toast-action"
					variant="primary"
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
					variant="secondary"
					{...css(toastDismissButtonCss)}
					onClick={() => toast.dismiss(item.id)}
				>
					×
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

const [toasterListClass] = css.compose({
	'--position': 'fixed',
	'--left': '50%',
	'--bottom': 'max(var(--space_xl), env(safe-area-inset-bottom))',
	'--transform': 'translateX(-50%)',
	'--z-index': 1100,
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--margin': 0,
	'--padding': 0,
	'--list-style': 'none',
	'--width': 'min(36rem, calc(100vw - 2rem))',
	'--pointer-events': 'none',
})()

const toastItemCss: TokenamiProperties = { '--pointer-events': 'auto' }

function toastCardCss(tone: ToastTone): TokenamiProperties {
	return css(
		{
			'--display': 'flex',
			'--align-items': 'center',
			'--gap': spacing.md,
			'--padding': `${spacing.sm} ${spacing.md}`,
			'--background-color': colors.surface,
			'--color': colors.text,
			'--box-shadow': shadows.md,
			'--border-radius': radius.lg,
			'--border': `1px solid ${colors.border}`,
		},
		getAccentEdgeCss({ side: 'left', tone: toastAccentTone(tone) }),
	).style
}

const [toastCopyClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--flex': 1,
})()

const [toastMessageClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--font-weight': 'var(--weight_medium)',
})()

const [toastDescriptionClass] = css.compose({
	'--margin': 0,
	'--font-size': 'var(--size_sm)',
	'--color': 'var(--color_text-muted)',
})()

const toastDismissButtonCss: TokenamiProperties = {
	'--min-width': '2.25rem',
	'--min-height': '2.25rem',
	'--padding': 0,
	'--font-size': '1.25rem',
	'--line-height': 1,
}
