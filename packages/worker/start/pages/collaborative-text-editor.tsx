import { css } from '@tokenami/css'
import { ShortcutContext } from '../commands/shortcut-context.tsx'
import { appHotkeys } from '../commands/hotkeys.ts'
import {
	useExternalInstanceSync,
	useLayoutMeasure,
	useResourceLifetime,
} from '../lib/primitives.ts'
import { useCallback, useMemo, useRef, useState } from 'react'
import * as Y from 'yjs'
import {
	agentEditLayerStyle,
	editRangeRects,
	mountAgentEditOverlay,
} from './file-agent-edit-overlay.ts'
import type {
	CommentAnchor,
	FilePresence,
	FileThread,
} from '#universal/file-collaboration.ts'
import { replaceCollaborativeText } from '#universal/collaborative-document.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import type { FileRoomClient } from './file-room-client.ts'
import { actorColor } from '#universal/collaboration-color.ts'
import { useHotkey } from '@tanstack/react-hotkeys'
import { CommentIcon } from './file-comments.tsx'
import { CommentSelectionToolbar } from './comment-selection-toolbar.tsx'

export function CollaborativeTextEditor({
	client,
	content,
	participants,
	readOnly,
	onComment,
	activeAnchor,
	threads,
	activeThreadId,
	onSelectThread,
}: {
	client: FileRoomClient
	content: string
	participants: Array<FilePresence>
	readOnly: boolean
	onComment?: (anchor: CommentAnchor) => void
	activeAnchor?: CommentAnchor
	threads: Array<FileThread>
	activeThreadId: string | null
	onSelectThread: (thread: FileThread) => void
}) {
	const input = useRef<HTMLTextAreaElement>(null),
		mirror = useRef<HTMLPreElement>(null)
	const editLayer = useRef<HTMLDivElement>(null)
	useResourceLifetime(() => {
		const surface = mirror.current
		const viewport = input.current
		const layer = editLayer.current
		if (!surface || !viewport || !layer) return () => {}
		const text = client.doc.getText('content')
		return mountAgentEditOverlay(
			client,
			surface,
			viewport,
			layer,
			({ start, end }) => {
				const from = Y.createAbsolutePositionFromRelativePosition(
					start,
					client.doc,
				)
				const to = Y.createAbsolutePositionFromRelativePosition(end, client.doc)
				if (from?.type !== text || to?.type !== text || to.index < from.index)
					return []
				const rects: Array<DOMRect> = []
				for (const span of surface.querySelectorAll<HTMLElement>(
					'[data-text-start]',
				)) {
					const offset = Number(span.dataset.textStart)
					const node = span.firstChild
					if (!(node instanceof Text)) continue
					const left = Math.max(from.index - offset, 0)
					const right = Math.min(to.index - offset, node.length)
					if (right < left || (right === left && from.index !== to.index))
						continue
					rects.push(
						...editRangeRects({ node, offset: left }, { node, offset: right }),
					)
					if (from.index === to.index) break
				}
				if (
					!rects.length &&
					from.index === to.index &&
					surface.lastChild instanceof Text
				) {
					const node = surface.lastChild
					return editRangeRects({ node, offset: 0 }, { node, offset: 0 })
				}
				return rects
			},
		)
	}, [client])

	const [selectedAnchor, setSelectedAnchor] = useState<CommentAnchor | null>(
		null,
	)
	const [width, setWidth] = useState<number>()
	const [selectedRange, setSelectedRange] = useState<{
		from: number
		to: number
	} | null>(null)
	const [commentRect, setCommentRect] = useState<DOMRect | null>(null)
	// Anchors resolve against the shared text, so they change only with content.
	const activeRange = useMemo(
		() => resolveTextRange(client.doc, activeAnchor),
		// oxlint-disable-next-line react/exhaustive-deps -- positions resolve against the current text
		[client, content, activeAnchor],
	)
	const threadAnchors = useMemo(
		() =>
			threads.flatMap((thread) => {
				if (
					thread.outdated ||
					(thread.resolvedAt && thread.id !== activeThreadId)
				)
					return []
				const range = resolveTextRange(client.doc, thread.anchor)
				return range && range.from < range.to
					? [{ thread, offset: range.from }]
					: []
			}),
		// oxlint-disable-next-line react/exhaustive-deps -- positions resolve against the current text
		[client, content, threads, activeThreadId],
	)
	const [markers, setMarkers] = useState<
		Array<{ top: number; ids: Array<string> }>
	>([])
	const [scrollTop, setScrollTop] = useState(0)
	const anchorKey = JSON.stringify(
		threadAnchors.map(({ thread, offset }) => [thread.id, offset]),
	)
	const measureMarkers = useRef<() => void>(undefined)
	useLayoutMeasure(() => {
		const surface = mirror.current
		if (!surface) return
		const anchors: Array<[string, number]> = JSON.parse(anchorKey)
		if (!anchors.length) {
			setMarkers((current) => (current.length ? [] : current))
			return
		}
		const measure = () => {
			const top = surface.getBoundingClientRect().top
			const lines = new Map<number, Array<string>>()
			for (const [id, offset] of anchors) {
				const node = surface.querySelector(`[data-text-start="${offset}"]`)
				const first = node?.getClientRects()[0]
				if (!first) continue
				const line = Math.round(first.top - top)
				const ids = lines.get(line)
				if (ids) ids.push(id)
				else lines.set(line, [id])
			}
			const next = Array.from(lines, ([top, ids]) => ({ top, ids }))
			setMarkers((current) =>
				JSON.stringify(current) === JSON.stringify(next) ? current : next,
			)
		}
		measureMarkers.current = measure
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(surface)
		return () => {
			observer.disconnect()
			measureMarkers.current = undefined
		}
	}, [anchorKey, width])
	// Edits can move anchored lines without resizing the text.
	useLayoutMeasure(() => measureMarkers.current?.(), [content])

	function commentSelection() {
		if (selectedAnchor) {
			onComment?.(selectedAnchor)
			setSelectedAnchor(null)
			setCommentRect(null)
		}
	}
	useHotkey(appHotkeys['editor.comment'], commentSelection, {
		target: input,
		ignoreInputs: false,
		enabled: !!onComment && !!selectedAnchor,
	})
	useExternalInstanceSync(() => {
		if (!selectedRange || !selectedAnchor) {
			setCommentRect(null)
			return
		}
		const update = () => {
			const element = mirror.current?.querySelector(
				`[data-text-start="${selectedRange.to}"]`,
			)
			if (element) setCommentRect(element.getBoundingClientRect())
		}
		update()
		window.addEventListener('scroll', update, true)
		window.addEventListener('resize', update)
		return () => {
			window.removeEventListener('scroll', update, true)
			window.removeEventListener('resize', update)
		}
		// oxlint-disable-next-line react/exhaustive-deps -- a new width repositions the comment anchors
	}, [selectedRange, selectedAnchor, width])
	const inputRef = useCallback((element: HTMLTextAreaElement | null) => {
		input.current = element
		if (!element) return
		const observer = new ResizeObserver(() => setWidth(element.clientWidth))
		observer.observe(element)
		setWidth(element.clientWidth)
		return () => {
			input.current = null
			observer.disconnect()
		}
	}, [])
	const ranges = useMemo(
		() => participantRanges(client, participants),
		// oxlint-disable-next-line react/exhaustive-deps -- positions resolve against the current text
		[client, participants, content],
	)
	const boundaries = [
		...new Set([
			0,
			content.length,
			...threadAnchors.map(({ offset }) => offset),
			...(selectedRange ? [selectedRange.from, selectedRange.to] : []),
			...(activeRange ? [activeRange.from, activeRange.to] : []),
			...ranges.flatMap((range) => [range.from, range.to, range.head]),
		]),
	].sort((a, b) => a - b)
	const textStyle = {
		'--font-family': typography.fontFamilyMono,
		'--font-size': typography.fontSize.sm,
		'--line-height': 1.65,
		'--letter-spacing': 'normal',
		'--tab-size': 4,
		'--padding': `${spacing.md} ${spacing.md}`,
		'--padding-inline-end': threadAnchors.length ? 10 : 4,
		'--margin': 0,
		'--border': '0',
		'--white-space': 'pre-wrap',
		'--overflow-wrap': 'break-word',
		'--box-sizing': 'border-box',
	}
	function selection() {
		const element = input.current
		const snapshot = client.getSnapshot().snapshot
		if (!element || !snapshot) return
		const text = client.doc.getText('content')
		setSelectedRange(
			element.selectionStart !== element.selectionEnd
				? { from: element.selectionStart, to: element.selectionEnd }
				: null,
		)
		const start = Y.createRelativePositionFromTypeIndex(
				text,
				element.selectionStart,
			),
			end = Y.createRelativePositionFromTypeIndex(text, element.selectionEnd)
		setSelectedAnchor(
			document.activeElement === element &&
				element.selectionStart !== element.selectionEnd
				? {
						kind: 'text',
						start: JSON.stringify(start),
						end: JSON.stringify(end),
						quote: text
							.toString()
							.slice(element.selectionStart, element.selectionEnd)
							.slice(0, 2000),
						revisionId: snapshot.revisionId,
					}
				: null,
		)
		client.awareness.setLocalStateField('cursor', {
			anchor: Y.createRelativePositionFromTypeIndex(
				text,
				element.selectionStart,
			),
			head: Y.createRelativePositionFromTypeIndex(text, element.selectionEnd),
		})
	}
	return (
		<div
			{...css({
				'--position': 'relative',
				'--min-width': '0',
				'--width': '100%',
				'--overflow': 'hidden',
			})}
		>
			<ShortcutContext id="editor" />
			{selectedAnchor && commentRect && onComment && (
				<CommentSelectionToolbar
					rect={commentRect}
					onComment={commentSelection}
				/>
			)}
			<pre
				aria-hidden="true"
				ref={mirror}
				{...css(textStyle, {
					'--position': 'absolute',
					'--inset': '28px 0 0',
					'--width': width === undefined ? '100%' : `${width}px`,
					'--pointer-events': 'none',
					'--color': 'transparent',
					'--overflow': 'visible',
				})}
			>
				{boundaries.map((position, index) => (
					<span key={position}>
						{ranges
							.filter((range) => range.head === position)
							.map((range) => (
								<span
									key={range.person.sessionId}
									data-presence-session={range.person.sessionId}
									{...css({
										'--position': 'relative',
										'--border-left': `2px solid ${actorColor(range.person.actor.id)}`,
										'--margin-inline-start': '-2px',
									})}
								>
									<span
										{...css({
											'--position': 'absolute',
											'--bottom': '100%',
											'--inset-inline-start': '0',
											'--color': 'white',
											'--background': actorColor(range.person.actor.id),
											'--font': '10px system-ui',
											'--padding': `1px ${spacing.xs}`,
											'--border-radius': '3px 3px 3px 0',
											'--white-space': 'nowrap',
										})}
									>
										{range.person.actor.name}
									</span>
								</span>
							))}
						<span
							data-text-start={position}
							{...css({
								'--background':
									activeRange &&
									activeRange.from <= position &&
									activeRange.to > position
										? '#c492234d'
										: ranges.some(
													(range) =>
														range.from <= position && range.to > position,
											  )
											? `${actorColor(ranges.find((range) => range.from <= position && range.to > position)!.person.actor.id)}30`
											: undefined,
							})}
						>
							{content.slice(position, boundaries[index + 1] ?? position)}
						</span>
					</span>
				))}
				{'\u200b'}
			</pre>
			<div ref={editLayer} aria-hidden="true" {...css(agentEditLayerStyle)} />
			{markers.map(({ top, ids }) => {
				const active = ids.indexOf(activeThreadId ?? '')
				return (
					// oxlint-disable-next-line kody-custom/prefer-shared-button -- comment marker in the editor gutter
					<button
						key={ids[0]}
						type="button"
						aria-label={
							ids.length === 1
								? 'Open comment on this line'
								: `Open ${ids.length} comments on this line`
						}
						aria-pressed={active >= 0}
						onClick={() => {
							const thread = threads.find(
								(item) => item.id === ids[(active + 1) % ids.length],
							)
							if (thread) onSelectThread(thread)
						}}
						{...css({
							'--position': 'absolute',
							'--top': `${28 + top - scrollTop}px`,
							'--inset-inline-end': '8px',
							'--z-index': 2,
							'--display': 'inline-flex',
							'--align-items': 'center',
							'--gap': spacing.xs,
							'--min-height': '19px',
							'--padding': `0 ${spacing.xs}`,
							'--border': `1px solid ${colors.border}`,
							'--border-radius': '5px',
							'--background': active >= 0 ? colors.primarySoft : colors.surface,
							'--color': active >= 0 ? colors.primary : colors.textMuted,
							'--font-size': '10px',
							'--cursor': 'pointer',
							'--hover_background': colors.primarySoft,
						})}
					>
						<CommentIcon />
						{ids.length > 1 ? ids.length : null}
					</button>
				)
			})}
			{/* oxlint-disable-next-line kody-custom/no-raw-form-control -- transparent textarea layered over the highlighted text */}
			<textarea
				ref={inputRef}
				aria-label="Document text"
				readOnly={readOnly}
				spellCheck={false}
				value={content}
				onChange={(event) => {
					client.doc.transact(() =>
						replaceCollaborativeText(
							client.doc.getText('content'),
							event.target.value,
						),
					)
					selection()
				}}
				onSelect={selection}
				onBlur={() => {
					client.awareness.setLocalStateField('cursor', null)
					setSelectedAnchor(null)
					setCommentRect(null)
				}}
				onScroll={(event) => {
					setScrollTop(event.currentTarget.scrollTop)
					if (mirror.current)
						mirror.current.style.transform = `translate(${-event.currentTarget.scrollLeft}px,${-event.currentTarget.scrollTop}px)`
				}}
				{...css(textStyle, {
					'--display': 'block',
					'--position': 'relative',
					'--z-index': 1,
					'--width': '100%',
					'--min-height': '60vh',
					'--margin-top': spacing.xl,
					'--resize': 'vertical',
					'--background': 'transparent',
					'--color': colors.text,
					'--outline': 'none',
				})}
			/>
		</div>
	)
}

function resolveTextRange(doc: Y.Doc, anchor?: CommentAnchor) {
	if (anchor?.kind !== 'text') return null
	try {
		const from = Y.createAbsolutePositionFromRelativePosition(
				Y.createRelativePositionFromJSON(JSON.parse(anchor.start)),
				doc,
			),
			to = Y.createAbsolutePositionFromRelativePosition(
				Y.createRelativePositionFromJSON(JSON.parse(anchor.end)),
				doc,
			)
		if (
			from &&
			to &&
			from.type === doc.getText('content') &&
			to.type === from.type
		)
			return {
				from: Math.min(from.index, to.index),
				to: Math.max(from.index, to.index),
			}
	} catch {
		// The discussion remains available in the rail if its anchor no longer resolves.
	}
	return null
}

function participantRanges(
	client: FileRoomClient,
	participants: Array<FilePresence>,
) {
	return participants
		.filter(
			(person) => person.sessionId !== client.sessionId && person.selection,
		)
		.flatMap((person) => {
			try {
				const start = Y.createAbsolutePositionFromRelativePosition(
					Y.createRelativePositionFromJSON(
						JSON.parse(person.selection!.anchor),
					),
					client.doc,
				)
				const end = Y.createAbsolutePositionFromRelativePosition(
					Y.createRelativePositionFromJSON(JSON.parse(person.selection!.head)),
					client.doc,
				)
				if (
					!start ||
					!end ||
					start.type !== client.doc.getText('content') ||
					end.type !== start.type
				)
					return []
				return [
					{
						from: Math.min(start.index, end.index),
						to: Math.max(start.index, end.index),
						head: end.index,
						person,
					},
				]
			} catch {
				return []
			}
		})
		.slice(0, 12)
}
