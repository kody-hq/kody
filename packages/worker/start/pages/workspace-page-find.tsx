/** @jsxImportSource @emotion/react */
import { useResourceLifetime } from '../lib/primitives.ts'
import { Checkbox } from '../components/choice-controls.tsx'
import { Button } from '../components/button.tsx'
import { Input } from '../components/input.tsx'
import { Extension, type Editor } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { useEditorState } from '@tiptap/react'
import { useRef, useState } from 'react'
import {
	getButtonCss,
	getFieldControlCss,
} from '#universal/styles/style-primitives.ts'
import { spacing, colors } from '#universal/styles/tokens.ts'

type Match = { from: number; to: number }
type Search = {
	query: string
	matchCase: boolean
	wholeWords: boolean
	index: number
}
type SearchResult = Search & { matches: Array<Match> }

const buttonCss = getButtonCss({ variant: 'ghost', size: 'sm' })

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
	editable,
	onClose,
	onRevealBlock,
}: {
	editor: Editor
	editable: boolean
	onClose: () => void
	onRevealBlock: (id: string) => void
}) {
	const input = useRef<HTMLInputElement>(null)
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
	}, [editor])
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

	return (
		<section
			aria-label="Find in page"
			css={{
				position: 'sticky',
				top: 0,
				zIndex: 2,
				background: colors.surface,
				display: 'flex',
				flexWrap: 'wrap',
				alignItems: 'center',
				gap: spacing.sm,
				marginBlockEnd: `calc(${spacing.xs} * 12 / 4)`,
				paddingBlockEnd: spacing.sm,
				borderBottom: `1px solid ${colors.borderSubtle}`,
			}}
			onKeyDown={(event) => {
				if (event.key !== 'Escape') return
				event.preventDefault()
				event.stopPropagation()
				onClose()
			}}
		>
			<Input
				ref={input}
				type="search"
				aria-label="Find text"
				placeholder="Find in page"
				value={result.query}
				css={{ ...getFieldControlCss(), width: 'min(12rem, 100%)' }}
				onChange={(event) =>
					changeSearch({ query: event.target.value, index: 0 })
				}
				onKeyDown={(event) => {
					if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
					event.preventDefault()
					changeSearch({ index: result.index + (event.shiftKey ? -1 : 1) })
				}}
			/>
			<span role="status" css={{ color: colors.textMuted }}>
				{result.query &&
					(active
						? `${result.index + 1} of ${result.matches.length}`
						: 'No matches')}
			</span>
			<Button
				variant="ghost"
				type="button"
				css={buttonCss}
				disabled={!active}
				onClick={() => changeSearch({ index: result.index - 1 })}
			>
				Previous
			</Button>
			<Button
				variant="ghost"
				type="button"
				css={buttonCss}
				disabled={!active}
				onClick={() => changeSearch({ index: result.index + 1 })}
			>
				Next
			</Button>
			<label>
				<Checkbox
					checked={result.matchCase}
					onChange={(event) =>
						changeSearch({ matchCase: event.target.checked, index: 0 })
					}
				/>
				Match case
			</label>
			<label>
				<Checkbox
					checked={result.wholeWords}
					onChange={(event) =>
						changeSearch({ wholeWords: event.target.checked, index: 0 })
					}
				/>
				Whole words
			</label>
			{editable && (
				<>
					<Input
						type="text"
						aria-label="Replace with"
						placeholder="Replace with"
						value={replacement}
						css={{ ...getFieldControlCss(), width: 'min(12rem, 100%)' }}
						onChange={(event) => setReplacement(event.target.value)}
					/>
					<Button
						variant="ghost"
						type="button"
						css={buttonCss}
						disabled={!active}
						onClick={() => replace(false)}
					>
						Replace
					</Button>
					<Button
						variant="ghost"
						type="button"
						css={buttonCss}
						disabled={!active}
						onClick={() => replace(true)}
					>
						Replace all
					</Button>
				</>
			)}
			<Button variant="ghost" type="button" css={buttonCss} onClick={onClose}>
				Done
			</Button>
		</section>
	)
}
