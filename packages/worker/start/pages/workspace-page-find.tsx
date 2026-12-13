/** @jsxImportSource @emotion/react */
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
import { useRef, useState, type ComponentProps, type ReactNode } from 'react'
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

	const status = result.query
		? active
			? `${result.index + 1} of ${result.matches.length}`
			: 'No matches'
		: ''

	return (
		<section
			aria-label="Find in page"
			css={{
				position: 'sticky',
				top: 0,
				zIndex: 2,
				containerType: 'inline-size',
				marginBlockEnd: spacing.md,
				paddingBlock: spacing.xs,
				background: colors.surface,
			}}
			onKeyDownCapture={(event) => {
				if (event.key !== 'Escape') return
				event.preventDefault()
				event.stopPropagation()
				onClose()
			}}
		>
			<div
				css={{
					display: 'grid',
					gridTemplateColumns: 'minmax(0, 1fr) auto auto',
					gridTemplateAreas: editable
						? '"find tools close" "replace actions actions"'
						: '"find tools close"',
					alignItems: 'center',
					gap: spacing.xs,
					columnGap: spacing.sm,
					maxWidth: '44rem',
					padding: spacing.xs,
					border: `1px solid ${colors.border}`,
					borderRadius: radius.lg,
					background: colors.surface,
					boxShadow: shadows.sm,
					// Narrow: the find field keeps the full first row, the
					// options and match navigation share the second, and
					// replace stays one row with its actions.
					'@container (max-width: 32rem)': {
						gridTemplateAreas: editable
							? '"find find close" "tools tools tools" "replace actions actions"'
							: '"find find close" "tools tools tools"',
					},
				}}
			>
				<InputGroup size="sm" css={{ gridArea: 'find' }}>
					<FieldIcon>{renderIcon('search')}</FieldIcon>
					<Input
						ref={input}
						type="search"
						aria-label="Find text"
						placeholder="Find in page"
						value={result.query}
						css={fieldInputCss}
						onChange={(event) =>
							changeSearch({ query: event.target.value, index: 0 })
						}
						onKeyDown={(event) => {
							if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
							event.preventDefault()
							changeSearch({ index: result.index + (event.shiftKey ? -1 : 1) })
						}}
					/>
					<span
						role="status"
						css={{
							alignSelf: 'center',
							flex: 'none',
							paddingInline: spacing.xs,
							fontSize: typography.fontSize.xs,
							fontVariantNumeric: 'tabular-nums',
							whiteSpace: 'nowrap',
							color: result.query && !active ? colors.danger : colors.textMuted,
							'&:empty': { padding: 0 },
						}}
					>
						{status}
					</span>
					{result.query && (
						<Button
							variant="ghost"
							size="xs"
							iconOnly
							type="button"
							aria-label="Clear search"
							css={{
								alignSelf: 'center',
								marginInlineEnd: spacing.xs,
								color: colors.textMuted,
								'&:focus-visible': { outlineOffset: '-3px' },
							}}
							onClick={() => {
								changeSearch({ query: '', index: 0 })
								input.current?.focus()
							}}
						>
							{renderIcon('close', { size: '0.875rem' })}
						</Button>
					)}
				</InputGroup>
				<div
					css={{
						gridArea: 'tools',
						display: 'flex',
						alignItems: 'center',
						gap: spacing.xs,
						'@container (max-width: 32rem)': {
							justifyContent: 'space-between',
							'& > [data-divider]': { display: 'none' },
						},
					}}
				>
					<div
						role="group"
						aria-label="Search options"
						css={{ display: 'flex', gap: spacing.xs }}
					>
						<ToggleButton
							label="Match case"
							pressed={result.matchCase}
							onPressedChange={(matchCase) =>
								changeSearch({ matchCase, index: 0 })
							}
						>
							<span aria-hidden="true">Aa</span>
						</ToggleButton>
						<ToggleButton
							label="Whole words"
							pressed={result.wholeWords}
							onPressedChange={(wholeWords) =>
								changeSearch({ wholeWords, index: 0 })
							}
						>
							<span
								aria-hidden="true"
								css={{
									paddingInline: 2,
									lineHeight: 1,
									borderBottom: '1.5px solid currentColor',
									borderInline: '1.5px solid currentColor',
									borderEndStartRadius: 2,
									borderEndEndRadius: 2,
								}}
							>
								ab
							</span>
						</ToggleButton>
					</div>
					<span data-divider aria-hidden="true" css={dividerCss} />
					<div css={{ display: 'flex', gap: spacing.xs }}>
						<IconButton
							label="Previous match"
							hint="Shift+Enter"
							disabled={!active}
							onClick={() => changeSearch({ index: result.index - 1 })}
						>
							{renderIcon('chevron-up', { size: '1rem' })}
						</IconButton>
						<IconButton
							label="Next match"
							hint="Enter"
							disabled={!active}
							onClick={() => changeSearch({ index: result.index + 1 })}
						>
							{renderIcon('chevron-down', { size: '1rem' })}
						</IconButton>
					</div>
				</div>
				<div css={{ gridArea: 'close', display: 'flex' }}>
					<IconButton label="Close find" hint="Escape" onClick={onClose}>
						{renderIcon('close', { size: '1rem' })}
					</IconButton>
				</div>
				{editable && (
					<>
						<InputGroup size="sm" css={{ gridArea: 'replace' }}>
							<FieldIcon>{renderIcon('redo')}</FieldIcon>
							<Input
								type="text"
								aria-label="Replace with"
								placeholder="Replace with"
								value={replacement}
								css={fieldInputCss}
								onChange={(event) => setReplacement(event.target.value)}
							/>
						</InputGroup>
						<div
							css={{
								gridArea: 'actions',
								alignSelf: 'stretch',
								display: 'flex',
								justifyContent: 'flex-end',
								gap: spacing.xs,
							}}
						>
							<Button
								variant="secondary"
								size="xs"
								type="button"
								disabled={!active}
								onClick={() => replace(false)}
							>
								Replace
							</Button>
							<Button
								variant="secondary"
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

const fieldInputCss = {
	paddingInlineStart: spacing.xs,
	'&::-webkit-search-cancel-button': { display: 'none' },
}

const dividerCss = {
	width: 1,
	height: '1.25rem',
	marginInline: spacing.xs,
	background: colors.border,
}

function FieldIcon({ children }: { children: ReactNode }) {
	return (
		<span
			aria-hidden="true"
			css={{
				display: 'inline-flex',
				alignItems: 'center',
				flex: 'none',
				paddingInlineStart: spacing.sm,
				color: colors.textMuted,
			}}
		>
			{children}
		</span>
	)
}

function IconButton({
	label,
	hint,
	children,
	...props
}: Omit<ComponentProps<'button'>, 'aria-label'> & {
	label: string
	hint?: string
}) {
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
				>
					{children}
				</Button>
			}
		>
			{hint ? `${label} (${hint})` : label}
		</ControlTooltip>
	)
}

function ToggleButton({
	label,
	pressed,
	onPressedChange,
	children,
}: {
	label: string
	pressed: boolean
	onPressedChange: (pressed: boolean) => void
	children: ReactNode
}) {
	return (
		<ControlTooltip
			trigger={
				<Button
					variant="ghost"
					size="xs"
					iconOnly
					type="button"
					aria-label={label}
					aria-pressed={pressed}
					css={{
						fontFamily: typography.fontFamilyBody,
						fontSize: typography.fontSize.sm,
						color: colors.textMuted,
						'&[aria-pressed=true], &[aria-pressed=true]:hover': {
							background: colors.primarySoft,
							color: colors.primaryText,
						},
					}}
					onClick={() => onPressedChange(!pressed)}
				>
					{children}
				</Button>
			}
		>
			{label}
		</ControlTooltip>
	)
}
