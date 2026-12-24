/** @jsxImportSource @emotion/react */
import type { CSSObject } from '@emotion/react'
import { useRef, type ReactNode } from 'react'
import { Button } from '../../components/button.tsx'
import { Dialog } from '../../components/dialog.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { writeClipboardText } from '#client/clipboard.ts'
import { toast } from '#client/toast.ts'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { renderIcon } from '../../components/icon.tsx'
import { mobileShell } from '../../mobile-shell.ts'
import { chatIcon } from './shared.tsx'

export const emojiChoices = [
	['👍', 'Thumbs up'],
	['❤️', 'Heart'],
	['🎉', 'Celebrate'],
	['👀', 'Looking'],
	['✅', 'Done'],
	['😂', 'Laugh'],
	['🙏', 'Thanks'],
] as const

/** Touch screens have no hover to reveal the row of message tools. */
export const touchOnly = '@media (hover: none)'

const holdMs = 420
const holdSlopPx = 10

/** Calls back when a finger rests on the element. Scrolling cancels it. */
export function useLongPress(onLongPress: () => void) {
	const press = useRef<{
		timer: ReturnType<typeof setTimeout>
		x: number
		y: number
	} | null>(null)
	const cancel = () => {
		clearTimeout(press.current?.timer)
		press.current = null
	}
	return {
		onPointerDown: (event: React.PointerEvent) => {
			cancel()
			if (event.pointerType !== 'touch' || !event.isPrimary) return
			press.current = {
				x: event.clientX,
				y: event.clientY,
				timer: setTimeout(() => {
					press.current = null
					void mobileShell()?.haptics?.tap()
					onLongPress()
				}, holdMs),
			}
		},
		onPointerMove: (event: React.PointerEvent) => {
			const start = press.current
			if (
				start &&
				Math.hypot(event.clientX - start.x, event.clientY - start.y) >
					holdSlopPx
			)
				cancel()
		},
		onPointerUp: cancel,
		onPointerCancel: cancel,
	}
}

const action: CSSObject = {
	justifyContent: 'flex-start',
	gap: spacing.md,
	width: '100%',
	minHeight: 48,
	fontSize: '1rem',
}

/** What you can do with one message, for thumbs. */
export function MessageSheet({
	author,
	text,
	href,
	mine,
	onReact,
	onDelete,
	onEdit,
	onReply,
	onThread,
	onClose,
}: {
	author: string
	text: string
	/** The link to this exact message. */
	href: () => string
	/** Emoji this person already added. */
	mine: ReadonlyArray<string>
	onReact?: (emoji: string) => void
	onDelete?: () => void
	onEdit?: () => void
	onReply?: () => void
	onThread?: () => void
	onClose: () => void
}) {
	const copy = (value: string) =>
		void writeClipboardText(value).then(
			() => toast.success('Copied'),
			() => toast.error('Couldn’t copy that.'),
		)
	const row = (icon: ReactNode, label: string, run: () => void) => (
		<Button
			variant="ghost"
			css={action}
			onClick={() => {
				onClose()
				run()
			}}
		>
			{icon}
			{label}
		</Button>
	)
	return (
		<Dialog
			open
			placement="bottom"
			aria-label={`Message from ${author}`}
			dismissOnOutsideClick
			onClose={onClose}
		>
			<Stack gap="xs">
				{onReact ? (
					<Inline
						role="group"
						aria-label="Choose reaction"
						justify="between"
						wrap={false}
						gap="xs"
						css={{ paddingBottom: spacing.xs }}
					>
						{emojiChoices.map(([emoji, label]) => (
							<Button
								key={emoji}
								iconOnly
								variant="ghost"
								aria-label={label}
								aria-pressed={mine.includes(emoji)}
								css={{ fontSize: '1.5rem', flex: 1, minWidth: 0 }}
								onClick={() => {
									onClose()
									onReact(emoji)
								}}
							>
								{emoji}
							</Button>
						))}
					</Inline>
				) : null}
				{onEdit
					? row(renderIcon('edit', { size: '18px' }), 'Edit message', onEdit)
					: null}
				{onReply ? row(chatIcon('reply'), 'Reply', onReply) : null}
				{onThread ? row(chatIcon('thread'), 'Start a thread', onThread) : null}
				{text
					? row(renderIcon('copy', { size: '18px' }), 'Copy text', () =>
							copy(text),
						)
					: null}
				{row(renderIcon('link', { size: '18px' }), 'Copy link', () =>
					copy(href()),
				)}
				{onDelete ? (
					<Button
						variant="ghost"
						css={{ ...action, color: colors.danger }}
						onClick={() => {
							onClose()
							onDelete()
						}}
					>
						{chatIcon('trash')}
						Delete message
					</Button>
				) : null}
			</Stack>
		</Dialog>
	)
}
