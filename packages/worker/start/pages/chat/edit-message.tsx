/** @jsxImportSource @emotion/react */
import { useChatLeaveGuard } from './chat-link.tsx'
import {
	createContext,
	useContext,
	useMemo,
	useCallback,
	useRef,
	useState,
	type ReactNode,
} from 'react'
import type { ChatEvent, ChatMessage } from '#universal/kody-chat.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { Textarea } from '../../components/input.tsx'
import { Button } from '../../components/button.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { ChatError, useChatTask } from './shared.tsx'
import type { ChatSession } from './session.ts'

type Edits = {
	target?: number
	start: (sequence: number) => void
	close: (restoreFocus?: boolean) => void
}
const Editing = createContext<Edits | undefined>(undefined)
export function useMessageEdit() {
	return useContext(Editing)
}

export function MessageEdits({
	children,
	thread = false,
	events,
}: {
	children: ReactNode
	thread?: boolean
	events?: Array<ChatEvent>
}) {
	const [target, start] = useState<number>()
	// Only the room trims older rows while following the live tail.
	if (
		target !== undefined &&
		events &&
		!events.some(
			(event) => event.type === 'message' && event.sequence === target,
		)
	)
		start(undefined)
	const edits = useMemo(
		() => ({
			target,
			start,
			close(restoreFocus = true) {
				start(undefined)
				if (!restoreFocus) return
				document
					.getElementById(thread ? 'chat-thread-composer' : 'chat-composer')
					?.focus({ preventScroll: true })
			},
		}),
		[target, thread],
	)
	return <Editing value={edits}>{children}</Editing>
}

function focusEnd(node: HTMLTextAreaElement | null) {
	if (!node) return
	node.focus({ preventScroll: true })
	node.setSelectionRange(node.value.length, node.value.length)
	node.parentElement?.scrollIntoView({ block: 'nearest' })
}

export function MessageEditor({
	message,
	session,
	enabled,
	close,
}: {
	message: ChatMessage
	session: ChatSession
	enabled: boolean
	close: (restoreFocus?: boolean) => void
}) {
	const input = useRef<HTMLTextAreaElement | null>(null)
	const attach = useCallback((node: HTMLTextAreaElement | null) => {
		input.current = node
		focusEnd(node)
	}, [])
	const [original] = useState(message)
	const [draft, setDraft] = useState(original.text)
	useChatLeaveGuard(draft !== original.text)
	const task = useChatTask()
	const text = draft.trim()
	function save() {
		if (!enabled || !text || task.pending) return
		if (text === original.text) return close()
		input.current?.focus({ preventScroll: true })
		void task.run(async () => {
			await session.submit({
				type: 'edit',
				room_id: session.roomId,
				sequence: original.sequence,
				thread_id: original.threadId,
				revision: original.revision ?? 0,
				text,
			})
			if (input.current) close(document.activeElement === input.current)
		})
	}
	return (
		<Stack gap="xs" css={{ width: '100%', minWidth: 0 }}>
			<Textarea
				ref={attach}
				aria-label="Edit message"
				dir="auto"
				maxLength={16000}
				value={draft}
				readOnly={task.pending}
				rows={Math.min(10, draft.split('\n').length + 1)}
				css={{
					width: '100%',
					boxSizing: 'border-box',
					resize: 'vertical',
					fieldSizing: 'content',
					minHeight: '3rem',
					maxHeight: '40vh',
					font: 'inherit',
					lineHeight: 1.5,
					color: colors.text,
					background: colors.surface,
					border: '1px solid ' + colors.borderSubtle,
					borderRadius: radius.md,
					padding: spacing.sm,
					userSelect: 'text',
					WebkitUserSelect: 'text',
				}}
				onChange={(event) => setDraft(event.currentTarget.value)}
				onKeyDown={(event) => {
					if (event.nativeEvent.isComposing || event.keyCode === 229) return
					if (event.key === 'Escape') {
						event.stopPropagation()
						event.preventDefault()
						if (!task.pending) close()
					} else if (
						event.key === 'Enter' &&
						!event.shiftKey &&
						!event.altKey &&
						(!matchMedia('(pointer: coarse)').matches ||
							event.ctrlKey ||
							event.metaKey)
					) {
						event.preventDefault()
						save()
					}
				}}
			/>
			{task.error ? <ChatError message={task.error} /> : null}
			<Inline justify="end" gap="xs">
				<Button
					size="sm"
					variant="ghost"
					disabled={task.pending}
					onClick={() => close()}
				>
					Cancel
				</Button>
				<Button
					size="sm"
					pending={task.pending}
					disabled={!enabled || !text || text === original.text}
					onClick={save}
				>
					Save
				</Button>
			</Inline>
		</Stack>
	)
}
