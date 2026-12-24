/** @jsxImportSource @emotion/react */
import { useMemo, useState } from 'react'
import type { ChatMessage, ChatSnapshot } from '#universal/kody-chat.ts'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import {
	Dialog,
	DialogActions,
	type DialogProps,
} from '../../components/dialog.tsx'
import { Input, Select } from '../../components/input.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import {
	ChatError,
	chatIcon,
	clipped,
	handle,
	muted,
	useChatTask,
} from './shared.tsx'

const filters = {
	all: 'All messages',
	files: 'Files',
	questions: 'Questions',
	threads: 'Threads',
}

function includesMessage(message: ChatMessage, filter: string) {
	switch (filter) {
		case 'files':
			return message.attachments.length > 0
		case 'questions':
			return !!message.question
		case 'threads':
			return !!(message.threadId || message.threadCount)
		default:
			return true
	}
}

// Only search history the viewer has loaded. Never fetch attachment contents.
export function findMessages(
	events: ChatSnapshot['events'],
	query: string,
	filter: string,
) {
	const term = query.trim().toLowerCase()
	const results = []
	for (let i = events.length - 1; i >= 0; i--) {
		const item = events[i]
		if (item?.type !== 'message' || !includesMessage(item, filter)) continue
		const { actor, text, attachments } = item
		const file = attachments.find((entry) =>
			entry.name.toLowerCase().includes(term),
		)
		const index = text.toLowerCase().indexOf(term)
		if (
			index < 0 &&
			!file &&
			!actor.name.toLowerCase().includes(term) &&
			!handle(actor.username).toLowerCase().includes(term)
		)
			continue
		const start = Math.max(0, index - 14)
		const preview =
			file && (index < 0 || filter === 'files')
				? file.name
				: text
					? (start ? '…' : '') + text.slice(start, start + 240)
					: attachments[0]?.name
		results.push({ item, preview })
	}
	return results
}

function excerpt(text: string, query: string) {
	const term = query.trim()
	const start = text.toLowerCase().indexOf(term.toLowerCase())
	if (!term || start < 0) return text
	return (
		<>
			{text.slice(0, start)}
			<mark
				css={{
					background: colors.primarySoft,
					color: colors.primaryText,
					fontWeight: 650,
				}}
			>
				{text.slice(start, start + term.length)}
			</mark>
			{text.slice(start + term.length)}
		</>
	)
}

export function FindMessages({
	finalFocus,
	snapshot,
	onSelect,
	onOlder,
	onClose,
}: {
	finalFocus?: DialogProps['finalFocus']
	snapshot: ChatSnapshot
	onSelect: (sequence: number) => void
	onOlder: () => Promise<void>
	onClose: () => void
}) {
	const [query, setQuery] = useState('')
	const [filter, setFilter] = useState('all')
	const [limit, setLimit] = useState(30)
	const task = useChatTask()
	const results = useMemo(
		() => findMessages(snapshot.events, query, filter),
		[snapshot.events, query, filter],
	)
	return (
		<Dialog
			finalFocus={finalFocus}
			open
			title="Find messages"
			size="md"
			onClose={onClose}
			dismissOnOutsideClick
		>
			<Inline css={{ '& > input': { flex: '1 1 13rem' } }}>
				<Input
					type="search"
					aria-label="Search messages"
					placeholder="Search by text, sender or file name"
					value={query}
					maxLength={200}
					onChange={(e) => {
						setQuery(e.currentTarget.value)
						setLimit(30)
					}}
					onKeyDown={(e) => {
						if (e.key === 'Enter' && !e.nativeEvent.isComposing && results[0]) {
							e.preventDefault()
							onSelect(results[0].item.sequence)
						}
					}}
				/>
				<Select
					aria-label="Message type"
					value={filter}
					css={{ width: 'auto', flex: '1 0 auto' }}
					onChange={(e) => {
						setFilter(e.currentTarget.value)
						setLimit(30)
					}}
				>
					{Object.entries(filters).map(([value, label]) => (
						<option key={value} value={value}>
							{label}
						</option>
					))}
				</Select>
			</Inline>
			<Stack
				gap="xs"
				key={filter + ':' + query}
				css={{
					overflowY: 'auto',
					maxHeight: '45dvh',
					overscrollBehavior: 'contain',
					gridAutoRows: 'max-content',
				}}
			>
				{results.slice(0, limit).map(({ item, preview }) => (
					<Button
						key={item.sequence}
						variant="ghost"
						css={{
							justifyContent: 'start',
							textAlign: 'start',
							minWidth: 0,
							padding: spacing.sm,
						}}
						onClick={() => onSelect(item.sequence)}
					>
						<Stack gap="xs" css={{ flex: 1, minWidth: 0 }}>
							<Inline gap="xs" wrap={false}>
								{item.actor.kind === 'agent' ? (
									<span css={muted}>Agent</span>
								) : null}
								<bdi css={clipped}>{item.actor.name}</bdi>
								{item.threadId ? chatIcon('thread', 14) : null}
								<time
									dateTime={item.at}
									css={{
										...muted,
										marginInlineStart: 'auto',
										fontSize: typography.fontSize.xs,
										// The row is a button, which would make this bold.
										fontWeight: 400,
									}}
								>
									{new Date(item.at).toLocaleString(undefined, {
										month: 'short',
										day: 'numeric',
										hour: 'numeric',
										minute: '2-digit',
									})}
								</time>
							</Inline>
							<span
								dir="auto"
								css={{
									display: '-webkit-box',
									WebkitLineClamp: 2,
									WebkitBoxOrient: 'vertical',
									overflow: 'hidden',
									overflowWrap: 'anywhere',
									whiteSpace: 'normal',
									lineHeight: 1.45,
									fontWeight: 400,
									color: colors.text,
								}}
							>
								{preview ? excerpt(preview, query) : null}
							</span>
						</Stack>
					</Button>
				))}
				{results.length > limit ? (
					<Button
						size="sm"
						variant="secondary"
						onClick={() => setLimit(limit + 30)}
					>
						Show more results
					</Button>
				) : null}
			</Stack>
			{task.error ? <ChatError message={task.error} /> : null}
			<DialogActions>
				<span css={{ ...muted, marginInlineEnd: 'auto' }} role="status">
					{
						// Nothing typed means nothing was matched: the list is the
						// newest messages, so count them as messages.
						query.trim()
							? results.length
								? results.length === 1
									? '1 match'
									: results.length + ' matches'
								: 'No matches'
							: results.length
								? results.length === 1
									? '1 message'
									: results.length + ' messages'
								: 'No messages'
					}
					{snapshot.hasMore ? ' in loaded messages' : ''}
				</span>
				{snapshot.hasMore ? (
					<Button
						size="sm"
						variant="secondary"
						pending={task.pending}
						pendingLabel="Loading…"
						onClick={() => void task.run(onOlder)}
					>
						Load older messages
					</Button>
				) : null}
				<Button size="sm" variant="ghost" onClick={onClose}>
					Close
				</Button>
			</DialogActions>
		</Dialog>
	)
}
