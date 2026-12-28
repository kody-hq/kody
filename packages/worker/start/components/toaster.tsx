/** @jsxImportSource @emotion/react */
import { renderIcon } from './icon.tsx'
import { NotificationRow } from './notification-row.tsx'
import { Button } from './button.tsx'
import type { CSSObject } from '@emotion/react'
import { useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from '@tanstack/react-router'
import { useExternalInstanceSync } from '../lib/primitives.ts'
import {
	listToasts,
	subscribeToasts,
	toast,
	type ToastRecord,
	type ToastTone,
} from '#client/toast.ts'
import {
	getToneOutlineCss,
	type OutlineTone,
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
let settledPathname: string | null = null
let lastActionAt = 0
// Long enough for a slow request to report back.
const actionWindowMs = 60_000

/**
 * True when content mounting now is the result of something the person just
 * did on this page: the page had already rendered, and they pressed, typed,
 * or submitted within the last minute. Content that arrives with the
 * page or with a slow first load is not the result of an action.
 */
export function isAfterPageAction() {
	return (
		typeof window !== 'undefined' &&
		settledPathname === window.location.pathname &&
		Date.now() - lastActionAt < actionWindowMs &&
		// A modal dialog covers the toast stack, so its messages stay inside it.
		!document.querySelector('dialog:modal')
	)
}

export function Toaster() {
	const toasts = useSyncExternalStore(
		subscribeToasts,
		listToasts,
		serverSnapshot,
	)
	const pathname = useLocation({ select: (location) => location.pathname })
	useExternalInstanceSync(() => {
		settledPathname = pathname
		lastActionAt = 0
		const mark = () => {
			lastActionAt = Date.now()
		}
		const events = ['pointerdown', 'keydown', 'submit', 'change'] as const
		for (const type of events) document.addEventListener(type, mark, true)
		return () => {
			for (const type of events) document.removeEventListener(type, mark, true)
		}
	}, [pathname])

	return (
		<div css={toasterCss}>
			<div data-toast-portal="" css={toastStackCss} />
			{toasts.length === 0 ? null : (
				<ol
					data-testid="toaster"
					aria-label="Notifications"
					css={toastStackCss}
				>
					{toasts.map((item) => (
						<li key={item.id} css={toastItemCss}>
							<ToastCard item={item} />
						</li>
					))}
				</ol>
			)}
		</div>
	)
}

/**
 * Renders page content as a toast card over the page. The content stays in
 * the caller's React tree, so its ids, links, and handlers keep working.
 */
export function ToastPortal(props: {
	tone: ToastTone
	children: ReactNode
	onDismiss: () => void
}) {
	const slot =
		typeof document === 'undefined'
			? null
			: document.querySelector('[data-toast-portal]')
	if (!slot) return null
	return createPortal(
		<div
			role={props.tone === 'error' ? 'alert' : 'status'}
			aria-live={props.tone === 'error' ? 'assertive' : 'polite'}
			data-testid="toast"
			data-toast-tone={props.tone}
			css={[toastCardCss(props.tone), toastItemCss]}
		>
			<div css={[toastCopyCss, toastMessageCss]}>{props.children}</div>
			<Button
				type="button"
				aria-label="Dismiss notification"
				data-testid="toast-dismiss"
				variant="ghost"
				size="sm"
				iconOnly
				css={toastDismissButtonCss}
				onClick={props.onDismiss}
			>
				{renderIcon('close', { size: '14px' })}
			</Button>
		</div>,
		slot,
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

function toastOutlineTone(tone: ToastTone): OutlineTone {
	switch (tone) {
		case 'success':
			return 'accent'
		case 'error':
			return 'danger'
		case 'info':
			return 'neutral'
		default: {
			const exhaustive: never = tone
			return exhaustive
		}
	}
}

const toasterCss: CSSObject = {
	position: 'fixed' as const,
	left: '50%',
	// In a full-screen app the tab bar is gone. Keep the app controls at
	// the top within reach while the browser preference is on screen.
	'[data-kody-app]:not(:has([data-app-immersive="app"])) &': {
		top: 'calc(env(safe-area-inset-top, 0px) + 0.75rem)',
		bottom: 'auto',
	},
	bottom: `max(${spacing.xl}, env(safe-area-inset-bottom))`,
	transform: 'translateX(-50%)',
	zIndex: 1100,
	display: 'grid',
	gap: spacing.sm,
	width: 'min(28rem, calc(100vw - 2rem))',
	pointerEvents: 'none' as const,
}

const toastStackCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	margin: 0,
	padding: 0,
	listStyle: 'none',
	'&:empty': { display: 'none' },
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
		...getToneOutlineCss(toastOutlineTone(tone)),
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
