import { css } from '@tokenami/css'
import { useResourceLifetime } from '../lib/primitives.ts'
import { Button } from '../components/button.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Input, InputGroup } from '../components/input.tsx'
import { ControlTooltip } from '../components/tooltip.tsx'
import { Extension, type Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { useEditorState } from '@tiptap/react'
import { useState, type ComponentProps, type RefObject } from 'react'
import {
	colors,
	radius,
	shadows,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

type Match = { from: number; to: number }
type Search = {
	query: string
	matchCase: boolean
	wholeWords: boolean
	index: number
}
type SearchResult = Search & { matches: Array<Match> }

const searchKey = new PluginKey<SearchResult>('workspacePageFind')
const emptySearch: Search = {
	query: '',
	matchCase: false,
	wholeWords: false,
	index: 0,
}

function findMatches(doc: Node, { query, matchCase, wholeWords }: Search) {
	const matches: Array<Match> = []
	if (!query) return matches
	const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const wordCharacter = '[\\p{L}\\p{M}\\p{N}\\p{Pc}]'
	const pattern = new RegExp(
		wholeWords
			? `(?<!${wordCharacter})${literal}(?!${wordCharacter})`
			: literal,
		matchCase ? 'gu' : 'giu',
	)
	doc.descendants((block, position) => {
		if (!block.isTextblock) return
		const text = block.textBetween(0, block.content.size, '\n', '\n')
		for (const match of text.matchAll(pattern)) {
			const from = position + 1 + match.index
			matches.push({ from, to: from + match[0].length })
		}
		return false
	})
	return matches
}

export const WorkspacePageFindExtension = Extension.create({
	name: 'workspacePageFind',
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: searchKey,
				state: {
					init: (): SearchResult => ({
						...emptySearch,
						matches: [],
					}),
					apply(transaction, previous) {
						const search: Search | undefined = transaction.getMeta(searchKey)
						if (!search && !transaction.docChanged) return previous
						const next = search ?? previous
						const matches =
							transaction.docChanged ||
							next.query !== previous.query ||
							next.matchCase !== previous.matchCase ||
							next.wholeWords !== previous.wholeWords
								? findMatches(transaction.doc, next)
								: previous.matches
						const index = matches.length
							? (next.index + matches.length) % matches.length
							: 0
						return { ...next, index, matches }
					},
				},
				props: {
					decorations(state) {
						const result = searchKey.getState(state)
						if (!result?.matches.length) return DecorationSet.empty
						return DecorationSet.create(
							state.doc,
							result.matches.map(({ from, to }, index) =>
								Decoration.inline(from, to, {
									class:
										index === result.index
											? 'page-find-current'
											: 'page-find-match',
								}),
							),
						)
					},
				},
			}),
		]
	},
})

export function WorkspacePageFind({
	editor,
	input,
	expanded,
	onToggle,
	editable,
	onClose,
	onRevealBlock,
}: {
	editor: Editor
	input: RefObject<HTMLInputElement | null>
	expanded: boolean
	onToggle: () => void
	editable: boolean
	onClose: () => void
	onRevealBlock: (id: string) => void
}) {
	const [replacement, setReplacement] = useState('')
	const result = useEditorState({
		editor,
		selector: ({ editor }) => searchKey.getState(editor.state)!,
	})
	const active = result.matches[result.index]
	useResourceLifetime(() => {
		input.current?.focus()
		return () => {
			if (!editor.isDestroyed)
				editor.view.dispatch(editor.state.tr.setMeta(searchKey, emptySearch))
		}
	}, [editor, input])
	useResourceLifetime(() => {
		if (!active) return () => {}
		const position = editor.state.doc.resolve(active.from)
		const id = position.depth ? position.node(1).attrs.id : undefined
		if (typeof id === 'string') onRevealBlock(id)
		const frame = requestAnimationFrame(() =>
			editor.view.dom
				.querySelector('.page-find-current')
				?.scrollIntoView({ block: 'nearest' }),
		)
		return () => cancelAnimationFrame(frame)
	}, [editor, active, onRevealBlock])

	function changeSearch(update: Partial<Search>) {
		editor.view.dispatch(
			editor.state.tr.setMeta(searchKey, {
				query: result.query,
				matchCase: result.matchCase,
				wholeWords: result.wholeWords,
				index: result.index,
				...update,
			}),
		)
	}

	function replace(all: boolean) {
		if (!editable || !editor.isEditable) return
		const current = searchKey.getState(editor.state)
		if (!current) return
		const match = current.matches[current.index]
		if (!match) return
		const targets = all ? current.matches.toReversed() : [match]
		const transaction = editor.state.tr
		for (const { from, to } of targets)
			transaction.insertText(replacement, from, to)
		if (!all) {
			transaction.setMeta(searchKey, {
				query: current.query,
				matchCase: current.matchCase,
				wholeWords: current.wholeWords,
				index: Math.max(
					0,
					findMatches(transaction.doc, current).findIndex(
						({ from }) => from >= match.from + replacement.length,
					),
				),
			} satisfies Search)
		}
		editor.view.dispatch(transaction)
	}

	const status = result.query
		? active
			? `${result.index + 1} of ${result.matches.length}`
			: 'No results'
		: ''

	function toggleCase() {
		changeSearch({ matchCase: !result.matchCase, index: 0 })
	}
	function toggleWords() {
		changeSearch({ wholeWords: !result.wholeWords, index: 0 })
	}

	return (
		<section
			aria-label="Find in page"
			{...css({
				'--position': 'sticky',
				'--top': '0',
				'--z-index': 2,
				'--container-type': 'inline-size',
				'--margin-block-end': spacing.md,
				'--padding-block': spacing.xs,
				'--background': colors.surface,
			})}
			onKeyDownCapture={(event) => {
				if (event.nativeEvent.isComposing) return
				if (event.key === 'Escape') onClose()
				else if (
					event.altKey &&
					!event.ctrlKey &&
					!event.metaKey &&
					!event.shiftKey
				) {
					// Option on macOS can turn the key into a special character.
					if (event.code === 'KeyC') toggleCase()
					else if (event.code === 'KeyW') toggleWords()
					else return
				} else return
				event.preventDefault()
				event.stopPropagation()
			}}
		>
			<div
				{...css({
					'--display': 'grid',
					'--grid-template-columns': 'auto minmax(0,1fr) auto auto',
					'--grid-template-areas':
						'"toggle find tools close"' +
						(expanded ? ' " . replace actions actions"' : ''),
					'--align-items': 'center',
					'--gap': spacing.xs,
					'--row-gap': spacing.sm,
					'--max-width': '38rem',
					'--padding': spacing.sm,
					'--border': `1px solid ${colors.border}`,
					'--border-radius': radius.lg,
					'--background': colors.surface,
					'--box-shadow': shadows.sm,
					'--container-29rem_grid-template-areas':
						'"toggle find find close" "tools tools tools tools"' +
						(expanded ? ' "replace replace actions actions"' : ''),
				})}
			>
				{editable && (
					<IconButton
						label={expanded ? 'Hide replace' : 'Show replace'}
						aria-expanded={expanded}
						onClick={onToggle}
					>
						{renderIcon(expanded ? 'chevron-down' : 'chevron-right')}
					</IconButton>
				)}
				<InputGroup
					size="sm"
					{...css({
						'--grid-area': 'find',
						'--height': '32px',
						'--align-items': 'stretch',
					})}
				>
					<Input
						ref={input}
						type="search"
						aria-label="Find text"
						placeholder="Find in page"
						value={result.query}
						{...css({
							'--min-width': '0',
							'--padding-block': 0,
							'--{&::-webkit-search-cancel-button}_display': 'none',
						})}
						onChange={(event) =>
							changeSearch({ query: event.target.value, index: 0 })
						}
						onKeyDown={(event) => {
							if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
							event.preventDefault()
							changeSearch({ index: result.index + (event.shiftKey ? -1 : 1) })
						}}
					/>
					{result.query && (
						<Button
							variant="ghost"
							size="xs"
							type="button"
							aria-label="Clear search"
							{...css(
								{
									'--color': colors.textMuted,
									'--margin-inline-end': '1px',
									'--align-self': 'center',
									'--{&&}_min-height': '28px',
								},
								{ '--outline-offset': '-3px' },
							)}
							onClick={() => {
								changeSearch({ query: '', index: 0 })
								input.current?.focus()
							}}
						>
							Clear
						</Button>
					)}
				</InputGroup>
				<div
					{...css({
						'--grid-area': 'tools',
						'--display': 'flex',
						'--align-items': 'center',
						'--container-29rem_justify-content': 'space-between',
					})}
				>
					<div {...css({ '--display': 'flex' })}>
						<IconButton
							label="Match case"
							hint="Alt+C"
							aria-pressed={result.matchCase}
							onClick={toggleCase}
						>
							Aa
						</IconButton>
						<IconButton
							label="Whole words"
							hint="Alt+W"
							aria-pressed={result.wholeWords}
							onClick={toggleWords}
						>
							<span
								aria-hidden="true"
								{...css({
									'--padding-inline': '2px',
									'--line-height': 1,
									'--border-bottom': '1.5px solid currentColor',
									'--border-inline': '1.5px solid currentColor',
									'--border-end-start-radius': '2px',
									'--border-end-end-radius': '2px',
								})}
							>
								ab
							</span>
						</IconButton>
					</div>
					<span
						role="status"
						{...css({
							'--min-width': '5rem',
							'--padding-inline': spacing.xs,
							'--text-align': 'center',
							'--font-size': typography.fontSize.xs,
							'--font-variant-numeric': 'tabular-nums',
							'--white-space': 'nowrap',
							'--color':
								result.query && !active ? colors.danger : colors.textMuted,
						})}
					>
						{status}
					</span>
					<div {...css({ '--display': 'flex' })}>
						<IconButton
							label="Previous match"
							hint="Shift+Enter"
							disabled={!active}
							onClick={() => changeSearch({ index: result.index - 1 })}
						>
							{renderIcon('chevron-up')}
						</IconButton>
						<IconButton
							label="Next match"
							hint="Enter"
							disabled={!active}
							onClick={() => changeSearch({ index: result.index + 1 })}
						>
							{renderIcon('chevron-down')}
						</IconButton>
					</div>
				</div>
				<div {...css({ '--grid-area': 'close', '--display': 'flex' })}>
					<IconButton label="Close find" hint="Escape" onClick={onClose}>
						{renderIcon('close')}
					</IconButton>
				</div>
				{expanded && (
					<>
						<Input
							size="sm"
							type="text"
							aria-label="Replace with"
							placeholder="Replace with"
							value={replacement}
							{...css({
								'--grid-area': 'replace',
								'--height': '32px',
								'--min-width': '0',
								'--padding-block': 0,
							})}
							onChange={(event) => setReplacement(event.target.value)}
						/>
						<div
							{...css({
								'--grid-area': 'actions',
								'--display': 'flex',
								'--gap': spacing.xs,
								'--{&_button}_min-height': '30px',
								'--container-29rem_gap': 0,
								'--container-29rem_{&_button}_padding-inline': spacing.xs,
							})}
						>
							<Button
								variant="ghost"
								size="xs"
								type="button"
								disabled={!active}
								onClick={() => replace(false)}
							>
								Replace
							</Button>
							<Button
								variant="ghost"
								size="xs"
								type="button"
								disabled={!active}
								onClick={() => replace(true)}
							>
								Replace all
							</Button>
						</div>
					</>
				)}
			</div>
		</section>
	)
}

const iconButton = css.compose({
	'--{&&}_min-height': '30px',
	'--{&&}_min-width': '30px',
	'--width': '30px',
	'--height': '30px',
	'--color': 'var(--color_text-muted)',
	'--font-family': 'var(--font_body)',
	'--font-size': 'var(--size_sm)',
	'--{&[aria-pressed=true],&[aria-pressed=true]:hover}_background':
		'var(--color_primary-soft)',
	'--{&[aria-pressed=true],&[aria-pressed=true]:hover}_color':
		'var(--color_primary-text)',
})

function IconButton({
	label,
	hint,
	children,
	...props
}: Omit<ComponentProps<'button'>, 'aria-label'> & {
	label: string
	hint?: string
}) {
	const [className, style] = iconButton(props)
	return (
		<ControlTooltip
			trigger={
				<Button
					variant="ghost"
					size="xs"
					iconOnly
					type="button"
					aria-label={label}
					{...props}
					className={className}
					style={style}
				>
					{children}
				</Button>
			}
		>
			{hint ? `${label} (${hint})` : label}
		</ControlTooltip>
	)
}
