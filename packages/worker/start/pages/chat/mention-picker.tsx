/** @jsxImportSource @emotion/react */
import { useRef, useState } from 'react'
import { useVirtualizer, defaultRangeExtractor } from '@tanstack/react-virtual'
import { footerCss } from '../../commands/styles.ts'
import { Button } from '../../components/button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { useLayoutMeasure } from '../../lib/primitives.ts'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import {
	foldMention,
	type MentionOption,
	type refreshSuggestions,
} from './mentions.tsx'
import { Avatar, clipped, handle, tightComposer } from './shared.tsx'

// Paint matches without splitting the text. Moving a <mark> boundary on
// every keystroke changes glyph shaping and moves the rest of the name.
function highlightMatches(root: HTMLElement, name: string, query: string) {
	if (!CSS.highlights) return
	const needle = foldMention(query.slice(1))
	if (!needle) return
	const matches = new Highlight()
	for (const label of root.querySelectorAll('bdi')) {
		const text = label.firstChild
		if (!text?.nodeValue) continue
		const folded = foldMention(text.nodeValue)
		const start = folded.indexOf(needle)
		// Skip a visual accent if folding changed the offsets.
		if (start < 0 || folded.length !== text.nodeValue.length) continue
		matches.add(
			new StaticRange({
				startContainer: text,
				startOffset: start,
				endContainer: text,
				endOffset: start + needle.length,
			}),
		)
	}
	CSS.highlights.set(name, matches)
	return () => {
		CSS.highlights.delete(name)
	}
}

function reveal(node: HTMLElement, index: number, rowHeight: number) {
	const top = index * rowHeight
	if (top < node.scrollTop) node.scrollTop = top
	else if (top + rowHeight > node.scrollTop + node.clientHeight)
		node.scrollTop = top + rowHeight - node.clientHeight
}
type Suggestions = NonNullable<ReturnType<typeof refreshSuggestions>>

/** Keep the native textarea focused for selection, dictation and the mobile
 * keyboard. Scroll only this list, never the room or the dialog behind it. */
export function MentionPicker({
	prefix,
	suggestions,
	selected,
	choose,
	pick,
}: {
	prefix: string
	suggestions: Suggestions
	selected: number
	choose: (index: number) => void
	pick: (option: MentionOption) => void
}) {
	const list = useRef<HTMLDivElement>(null)
	const shortcuts = useRef<HTMLDivElement>(null)
	const { options, query } = suggestions
	const total = options.length
	const [rowHeight, setRowHeight] = useState(56)
	// The virtualizer is mutable. Only this render reads it, and the rows
	// passed to children are plain values.
	// oxlint-disable-next-line react/incompatible-library -- keep this hook outside compiler memoization
	const rows = useVirtualizer({
		count: total,
		getScrollElement: () => list.current,
		estimateSize: () => rowHeight,
		getItemKey: (index) => options[index]!.tag,
		initialRect: { width: 400, height: 5 * rowHeight },
		overscan: 3,
		// Keep the active descendant in the accessibility tree on touch scroll.
		rangeExtractor: (range) => {
			const indices = defaultRangeExtractor(range)
			if (selected < indices[0]!) indices.unshift(selected)
			else if (selected > indices[indices.length - 1]!) indices.push(selected)
			return indices
		},
	})
	useLayoutMeasure(() => {
		rows.measure()
	}, [rows, rowHeight])
	const items = rows.getVirtualItems()
	const highlight = prefix + '-mention-match'
	useLayoutMeasure(() => {
		if (list.current) return highlightMatches(list.current, highlight, query)
	}, [highlight, query, items, options])
	useLayoutMeasure(() => {
		const node = list.current
		const hints = shortcuts.current
		const form = node?.closest('form')
		const pane = form?.parentElement
		const popup = node?.parentElement
		const header = pane?.querySelector(':scope > header')
		if (!node || !pane || !form || !popup) return
		// Allow space for the workspace header, a multiline draft and the
		// onscreen keyboard. A portalled thread has its own clipping pane.
		const size = () => {
			const top = Math.max(
				header?.getBoundingClientRect().bottom ??
					pane.getBoundingClientRect().top,
				window.visualViewport?.offsetTop ?? 0,
			)
			// Text zoom can make each button taller. Use its rendered size
			// for both the virtual offsets and the keyboard scroll distance.
			const active = node.querySelector<HTMLElement>('[aria-selected="true"]')
			const height = active?.offsetHeight || rowHeight
			if (height !== rowHeight) setRowHeight(height)
			// The popup grows upward from a fixed bottom edge. Measure its
			// actual padding, border and shortcuts, including at text zoom.
			const available = Math.floor(
				popup.getBoundingClientRect().top + node.clientHeight - top,
			)
			node.style.maxHeight =
				Math.max(height, Math.min(5 * height, available)) + 'px'
			if (active)
				reveal(node, Number(active.getAttribute('aria-posinset')) - 1, height)
		}
		size()
		const observer = new ResizeObserver(size)
		observer.observe(pane)
		observer.observe(form)
		if (header) observer.observe(header)
		if (hints) observer.observe(hints)
		window.visualViewport?.addEventListener('resize', size)
		window.visualViewport?.addEventListener('scroll', size)
		return () => {
			observer.disconnect()
			window.visualViewport?.removeEventListener('resize', size)
			window.visualViewport?.removeEventListener('scroll', size)
		}
	}, [rowHeight])
	useLayoutMeasure(() => {
		const node = list.current
		if (!node) return
		reveal(node, selected, rowHeight)
	}, [selected, query, total, rowHeight])
	return (
		<div
			css={{
				position: 'absolute',
				zIndex: 4,
				insetInlineStart: 0,
				top: 0,
				transform: 'translateY(calc(-100% - ' + spacing.sm + '))',
				boxSizing: 'border-box',
				width: 'min(100%, 25rem)',
				padding: spacing.xs,
				borderRadius: radius.lg,
				border: '1px solid ' + colors.border,
				background: colors.surface,
				boxShadow: shadows.md,
				textAlign: 'start',
			}}
		>
			<span role="status" css={visuallyHiddenCss}>
				{options[selected]?.unavailable
					? 'This match is no longer available. '
					: null}
				{total === 1 ? '1 suggestion' : total + ' matches'}
				{
					'. Use the arrow keys to choose, Enter or Tab to insert, Escape to close.'
				}
			</span>
			<div
				ref={list}
				id={prefix + '-mentions'}
				role="listbox"
				aria-label="Mention suggestions"
				css={{
					position: 'relative',
					overflowY: 'auto',
					overscrollBehavior: 'contain',
					scrollbarWidth: 'thin',
					['& bdi::highlight(' + highlight + ')']: {
						backgroundColor: colors.primarySoftStrong,
						color: colors.primaryText,
					},
					maxHeight: 5 * rowHeight,
				}}
			>
				<div role="presentation" style={{ height: rows.getTotalSize() }}>
					{items.map(({ index, start }) => {
						const option = options[index]!
						const { actor, tag, unavailable } = option
						const bot = actor?.kind === 'agent'
						const label = unavailable
							? 'Unavailable'
							: !actor
								? 'Team'
								: bot
									? 'Agent'
									: undefined
						const name = actor?.name ?? tag.slice(6)
						const owner = bot
							? ' · ' +
								handle(actor.username) +
								(actor.profile ? ' / ' + actor.profile : '')
							: ''
						const active = index === selected
						return (
							<Button
								type="button"
								key={tag + (actor?.id ?? '')}
								variant="ghost"
								id={prefix + '-mention-' + tag}
								role="option"
								tabIndex={-1}
								aria-selected={active}
								aria-disabled={unavailable}
								aria-posinset={index + 1}
								aria-setsize={total}
								// Button animates transform for presses. A new search or
								// row size must move the option into place immediately.
								style={{ translate: '0 ' + start + 'px' }}
								aria-label={[name, label, tag + owner]
									.filter(Boolean)
									.join(' · ')}
								title={tag + owner}
								onMouseDown={(event) => event.preventDefault()}
								onPointerMove={(event) => {
									if (
										event.pointerType === 'mouse' &&
										!unavailable &&
										!active &&
										(event.movementX || event.movementY)
									)
										choose(index)
								}}
								onClick={() => pick(option)}
								css={{
									position: 'absolute',
									top: 0,
									insetInlineStart: 0,
									width: '100%',
									minWidth: 0,
									display: 'flex',
									alignItems: 'center',
									justifyContent: 'flex-start',
									height: 'max(56px, 3.5rem)',
									padding: spacing.sm,
									gap: spacing.md,
									[tightComposer]: { padding: spacing.xs, gap: spacing.xs },
									textAlign: 'start',
									borderRadius: radius.md,
									color: colors.text,
									fontSize: '0.9375rem',
									lineHeight: 1.35,
									'&, &:hover': {
										background: active ? colors.primarySoft : 'transparent',
									},
									'@media (forced-colors: active)': active
										? { outline: '2px solid Highlight', outlineOffset: -2 }
										: {},
								}}
							>
								{actor ? (
									<Avatar actor={actor} size={34} />
								) : (
									<span
										css={{
											display: 'grid',
											placeItems: 'center',
											width: 34,
											height: 34,
											flexShrink: 0,
											borderRadius: radius.full,
											background: colors.background,
											color: colors.textMuted,
										}}
									>
										{renderIcon('users', { size: '18px' })}
									</span>
								)}
								<span css={{ flex: 1, minWidth: 0 }}>
									<span
										css={{
											display: 'flex',
											alignItems: 'center',
											gap: spacing.sm,
										}}
									>
										<bdi css={{ ...clipped, fontWeight: 650 }}>
											{name.normalize('NFC')}
										</bdi>
										{label ? (
											<span
												css={{
													color: unavailable
														? colors.warningText
														: bot
															? colors.primaryText
															: colors.textMuted,
													fontSize: typography.fontSize.xs,
													fontWeight: 550,
													[tightComposer]: unavailable
														? {}
														: { display: 'none' },
												}}
											>
												{label}
											</span>
										) : null}
									</span>
									<span
										css={{
											...clipped,
											color: colors.textMuted,
											fontSize: '0.8125rem',
											fontWeight: 450,
										}}
									>
										<bdi>{tag}</bdi>
										<bdi>{owner}</bdi>
									</span>
								</span>
								<span
									aria-hidden="true"
									css={{
										color: colors.primaryText,
										visibility: active && !unavailable ? 'visible' : 'hidden',
										[tightComposer]: { display: 'none' },
										paddingInline: spacing.xs,
									}}
								>
									{renderIcon('check', { size: '1rem' })}
								</span>
							</Button>
						)
					})}
				</div>
			</div>
			<div
				ref={shortcuts}
				aria-hidden="true"
				css={{
					...footerCss,
					justifyContent: 'space-between',
					paddingBottom: spacing.xs,
					'@container composer (max-width: max(390px, 24.375rem))': {
						display: 'none',
					},
					'@media (pointer: coarse), (max-height: 480px)': { display: 'none' },
					'& span': { display: 'flex', alignItems: 'center', gap: spacing.xs },
					'& kbd': {
						boxSizing: 'border-box',
						minWidth: 20,
						textAlign: 'center',
						paddingInline: spacing.xs,
						border: '1px solid ' + colors.border,
						borderBottomWidth: 2,
						borderRadius: radius.sm,
						color: colors.text,
						font: 'inherit',
						fontWeight: 600,
					},
				}}
			>
				<span>
					<kbd>↑</kbd>
					<kbd>↓</kbd> Choose
				</span>
				<span>
					<kbd>Enter</kbd> or <kbd>Tab</kbd> Insert
				</span>
				<span>
					<kbd>Esc</kbd> Close
				</span>
			</div>
		</div>
	)
}
