/** @jsxImportSource @emotion/react */
import { useMemo, useRef, useState } from 'react'
import type { ChatEvent, ChatRoomSummary } from '#universal/kody-chat.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { Dialog, DialogActions } from '../../components/dialog.tsx'
import { Input } from '../../components/input.tsx'
import { Inline, Stack } from '../../components/layout.tsx'
import { useLayoutMeasure, useResourceLifetime } from '../../lib/primitives.ts'
import { MentionName } from './mention-name.tsx'
import { actorDetails, muted } from './shared.tsx'

type Entry = Extract<ChatEvent, { type: 'media' }>
const previewLimit = 2 * 1024 * 1024

/** Keep the transcript inert. Even Markdown and speaker names are plain text.
 * Index literal matches but paint only one mark, even for a very common word. */
export function findInTranscript(text: string, query: string) {
	const hits: Array<{ start: number; end: number }> = []
	if (query) {
		const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
		for (const match of text.matchAll(new RegExp(literal, 'giu'))) {
			hits.push({ start: match.index, end: match.index + match[0].length })
			if (hits.length > 1000) break
		}
	}
	return hits
}

function TranscriptText({ text }: { text: string }) {
	const [query, setQuery] = useState('')
	const [index, setIndex] = useState(0)
	const mark = useRef<HTMLElement | null>(null)
	const hits = useMemo(() => findInTranscript(text, query), [text, query])
	const count = Math.min(1000, hits.length)
	const current = hits[index]
	useLayoutMeasure(() => {
		mark.current?.scrollIntoView({ block: 'center' })
	}, [current])
	function move(delta: number) {
		if (count) setIndex((i) => (i + delta + count) % count)
	}
	return (
		<Stack gap="sm">
			<Input
				type="search"
				aria-label="Find in transcript"
				placeholder="Find in transcript"
				maxLength={200}
				value={query}
				onChange={(e) => {
					setQuery(e.currentTarget.value)
					setIndex(0)
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault()
						move(e.shiftKey ? -1 : 1)
					}
				}}
			/>
			<Inline gap="xs">
				<Button
					size="xs"
					variant="secondary"
					disabled={count < 2}
					onClick={() => move(-1)}
				>
					Previous
				</Button>
				<Button
					size="xs"
					variant="secondary"
					disabled={count < 2}
					onClick={() => move(1)}
				>
					Next
				</Button>
				<span role="status" css={muted}>
					{query
						? current
							? index + 1 + ' of ' + count + (hits.length > 1000 ? '+' : '')
							: 'No matches'
						: ''}
				</span>
			</Inline>
			<div
				role="region"
				aria-label="Transcript text"
				// oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Keyboard users need to focus the scrolling text to page through it.
				tabIndex={0}
				dir="auto"
				css={{
					height: 'min(44dvh, 30rem)',
					overflowY: 'auto',
					overscrollBehavior: 'contain',
					whiteSpace: 'pre-wrap',
					overflowWrap: 'anywhere',
					lineHeight: 1.6,
					fontSize: typography.fontSize.sm,
					padding: spacing.md,
					borderRadius: radius.md,
					border: '1px solid ' + colors.borderSubtle,
				}}
			>
				{current ? (
					<>
						{text.slice(0, current.start)}
						<mark ref={mark}>{text.slice(current.start, current.end)}</mark>
						{text.slice(current.end)}
					</>
				) : (
					text
				)}
			</div>
		</Stack>
	)
}

function Reader({
	url,
	bytes,
	title,
	close,
}: {
	url: string
	bytes: number
	title: string
	close: () => void
}) {
	const [text, setText] = useState<string>()
	const [failed, setFailed] = useState(false)
	useResourceLifetime(() => {
		if (failed) return () => {}
		const controller = new AbortController()
		async function read() {
			try {
				const response = await fetch(url, {
					signal: controller.signal,
					redirect: 'error',
					cache: 'no-store',
				})
				if (!response.ok || !response.body || bytes > previewLimit)
					throw new Error('Transcript unavailable')
				// Streaming responses can omit Content-Length. Bound the decoded
				// copy by the size in the authenticated attachment receipt.
				const buffer = new Uint8Array(bytes)
				const reader = response.body.getReader()
				let position = 0
				for (;;) {
					const { value, done } = await reader.read()
					if (done) break
					if (position + value.byteLength > bytes) {
						await reader.cancel()
						throw new Error('Unexpected transcript size')
					}
					buffer.set(value, position)
					position += value.byteLength
				}
				if (position !== bytes) throw new Error('Incomplete transcript')
				if (!controller.signal.aborted)
					setText(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
			} catch {
				if (!controller.signal.aborted) setFailed(true)
			}
		}
		void read()
		return () => controller.abort()
	}, [url, bytes, failed])
	return (
		<Dialog
			open
			size="lg"
			title={<bdi>{title}</bdi>}
			onClose={close}
			description="Imported history. Speaker labels come from the source. Kody hasn’t verified them."
		>
			{text !== undefined ? (
				<TranscriptText text={text} />
			) : failed ? (
				<Inline>
					<span role="alert">
						Couldn’t open the UTF-8 transcript. Check your access or download
						the file.
					</span>
					<Button
						variant="secondary"
						onClick={() => {
							setFailed(false)
						}}
					>
						Try again
					</Button>
				</Inline>
			) : (
				<span role="status">Loading transcript…</span>
			)}
			<DialogActions>
				<Button href={url} download variant="ghost">
					Download
				</Button>
				<Button onClick={close}>Close</Button>
			</DialogActions>
		</Dialog>
	)
}

export function ArchivedConversation({
	event,
	room,
}: {
	event: Entry
	room: ChatRoomSummary
}) {
	const [open, setOpen] = useState(false)
	const archive = event.archive
	if (!archive) return null
	const file = event.attachment
	const title = event.title ?? 'Imported conversation'
	const canRead = room.actions.includes('read_stream')
	const canOpen = canRead && room.actions.includes('download') && file
	const base = encodeURIComponent(room.orgSlug)
	const url = canOpen
		? '/chat-assets/' + base + '/' + room.id + '/' + file.id
		: ''
	return (
		<Stack gap="sm" css={{ maxWidth: '42rem', overflowWrap: 'anywhere' }}>
			<Inline gap="sm" css={muted}>
				<bdi>{archive.source}</bdi>
				{archive.date && <time dateTime={archive.date}>{archive.date}</time>}
				<span>
					Imported by{' '}
					<span title={actorDetails(event.actor)}>
						<MentionName actor={event.actor} />
					</span>
				</span>
			</Inline>
			<strong>
				<bdi>{title}</bdi>
			</strong>
			{canOpen ? (
				<Inline gap="sm">
					{file.bytes <= previewLimit && (
						<Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
							Read transcript
						</Button>
					)}
					<Button variant="ghost" size="xs" href={url} download={file.name}>
						Download transcript
					</Button>
					{archive.files?.map((item, index) => (
						<Button
							size="xs"
							variant="ghost"
							key={item.revision_id}
							href={
								'/@' +
								base +
								'/-/files?file=' +
								encodeURIComponent(item.file_id)
							}
							title={
								'Imported revision ' +
								item.revision_id +
								'. Opening the current file requires separate access.'
							}
						>
							Source file{archive.files!.length > 1 ? ' ' + (index + 1) : ''}
						</Button>
					))}
					{open && (
						<Reader
							key={url}
							url={url}
							bytes={file.bytes}
							title={title}
							close={() => setOpen(false)}
						/>
					)}
				</Inline>
			) : (
				<span css={muted}>
					Ask a room manager for {canRead ? 'download' : 'stream'} access.
				</span>
			)}
		</Stack>
	)
}
