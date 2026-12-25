/** @jsxImportSource @emotion/react */
import { Table } from '../components/table.tsx'
import { appHotkeys } from '../commands/hotkeys.ts'
import {
	useExternalInstanceSync,
	useResourceLifetime,
} from '../lib/primitives.ts'
import {
	createContext,
	createElement,
	useContext,
	useCallback,
	lazy,
	Suspense,
	useRef,
	useMemo,
	useId,
	useState,
	useSyncExternalStore,
	type ReactNode,
	type RefObject,
} from 'react'
import { Plugin, TextSelection, type Command } from '@tiptap/pm/state'
import {
	Node,
	Extension,
	InputRule,
	getMarkRange,
	type Editor,
	type EditorOptions,
} from '@tiptap/core'
import {
	EditorContent,
	NodeViewContent,
	NodeViewWrapper,
	ReactNodeViewRenderer,
	useEditor,
	type NodeViewProps,
} from '@tiptap/react'
import {
	addColumnAfter,
	addRowAfter,
	deleteColumn,
	deleteRow,
	isInTable,
	toggleHeaderRow,
} from '@tiptap/pm/tables'
import {
	workspaceContentsNode,
	workspaceTextAttributes,
} from '#universal/workspace-page-document.ts'
import {
	WorkspaceTable as LegacyWorkspaceTable,
	workspaceTableParts,
	WorkspaceTables,
	workspaceTableLimitMessage,
} from './workspace-table.ts'
import {
	agentEditLayerStyle,
	editRangeRects,
	mountAgentEditOverlay,
} from './file-agent-edit-overlay.ts'
import { workspaceTableExtensions } from './workspace-page-table.ts'
import { workspaceFileAncestors } from './workspace-breadcrumbs.tsx'
import StarterKit from '@tiptap/starter-kit'
import {
	movePageBlocksInEditor,
	rankedPageBinding,
	rankedPageBindingKey,
} from './workspace-page-binding.ts'
import { rankedPageCarets } from './workspace-page-carets.ts'
import { workspaceCommentMarks } from './workspace-comment-marks.ts'
import { useHotkey } from '@tanstack/react-hotkeys'
import { CommentSelectionToolbar } from './comment-selection-toolbar.tsx'
import type {
	FileThread,
	CommentAnchor,
	PageSuggestionAnchor,
} from '#universal/file-collaboration.ts'
import { pageEditorPositions } from './workspace-page-positions.ts'
import type { FileRoomClient } from './file-room-client.ts'
import {
	createPageSuggestionAnchor,
	replaceCollaborativeContent,
} from '#universal/collaborative-document.ts'
import {
	blocksToDocument,
	documentToBlocks,
	moveSelectedBlocks,
	stableBlockIdsPlugin,
} from './workspace-document.ts'
import { workbookRangeLinkSchema } from '#universal/workbook-range-link-schema.ts'
import { workspaceWorkbookMediaType } from '#universal/workspace-workbook.ts'
import { fileIdSchema, type FileMetadata } from '#universal/files.ts'
import {
	readWorkspacePage,
	isPageLink,
	isPageListKind,
	maxPageListDepth,
	pageLinkBlockId,
	workspaceLinkUrl,
	writeWorkspacePage,
	workspacePageHeadings,
	workspacePageMediaType,
	pageTextRuns,
	type PageBlock,
	type PageText,
	type RenderPageFile,
} from '#universal/workspace-page.ts'
import {
	ContextMenuSurface,
	ContextMenuButton,
	type ContextAction,
} from '../components/context-menu-surface.tsx'
import { BlockPicker, type BlockChoice } from './block-picker.tsx'
import { getFieldControlCss } from '#universal/styles/style-primitives.ts'
import { Combobox } from '../components/combobox.tsx'
import { ControlTooltip } from '../components/control-tooltip.tsx'
import { ModalDialog } from '../components/modal-dialog.tsx'
import {
	WorkspacePageFind,
	WorkspacePageFindExtension,
} from './workspace-page-find.tsx'
import { colors, spacing, typography } from '#universal/styles/tokens.ts'
import { workspaceProse } from './workspace-prose.ts'
import { Textarea, Input } from '../components/input.tsx'
import { renderIcon } from '../components/icon.tsx'
import { Checkbox } from '../components/choice-controls.tsx'
import { Button } from '../components/button.tsx'

const MermaidPreview = lazy(() => import('./workspace-mermaid.tsx'))

function WorkspaceMermaid({ source }: { source: string }) {
	return (
		<Suspense fallback={null}>
			<MermaidPreview source={source} />
		</Suspense>
	)
}

const labels = {
	paragraph: 'Text',
	heading: 'Heading',
	bullet: 'Bullet',
	ordered: 'Numbered list',
	task: 'Checklist',
	quote: 'Quote',
	callout: 'Callout',
	numbered: 'Numbered list item',
	link: 'Link URL',
	mermaid: 'Mermaid source',
	collapse: 'Collapsible block',
	code: 'Code',
}
const inlineStyles = {
	bold: { label: 'Bold', letter: 'B', tag: 'strong' },
	italic: { label: 'Italic', letter: 'I', tag: 'em' },
	underline: { label: 'Underline', letter: 'U', tag: 'u' },
	strike: { label: 'Strikethrough', letter: 'S', tag: 's' },
	code: { label: 'Inline code', letter: '</>', tag: 'code' },
} as const

function renderInlineText(block: PageText) {
	return pageTextRuns(block).map(({ text, styles, href }, index) =>
		createElement(
			href ? 'a' : 'span',
			{
				key: index,
				...(href && {
					href,
					target: pageLinkBlockId(href) ? '_self' : '_blank',
					rel: 'noopener noreferrer',
				}),
			},
			styles.reduce<ReactNode>(
				(child, style) => createElement(inlineStyles[style].tag, null, child),
				text,
			),
		),
	)
}

const shortcuts: Record<string, Extract<PageBlock, { text: string }>['kind']> =
	{
		'# ': 'heading',
		'- ': 'bullet',
		'1. ': 'ordered',
		'[] ': 'task',
		'> ': 'quote',
		'```': 'code',
	}
const control = {
	font: 'inherit',
	fontSize: typography.fontSize.xs,
	color: colors.textMuted,
	background: 'transparent',
	border: 0,
	borderRadius: 4,
	padding: `${spacing.xs} ${spacing.xs}`,
	cursor: 'pointer',
	'&:hover': {
		background: `color-mix(in srgb, ${colors.text} 7%, transparent)`,
	},
}
function isolateEditorControl(event: { stopPropagation(): void }) {
	event.stopPropagation()
}
function blockPlainText(block: Exclude<PageBlock, { kind: 'file' }>) {
	if (block.kind === 'table')
		return block.rows
			.map((row) =>
				row
					.map((cell) => cell.paragraphs.map(({ text }) => text).join(' '))
					.join('\t'),
			)
			.join('\n')
	if (block.kind === 'contents' || block.kind === 'toc')
		return 'Table of contents'
	if (block.kind === 'collapse' || block.kind === 'link')
		return [block.title, block.text].filter(Boolean).join('\n')
	return block.text
}

const SingleSourceBlock = Extension.create({
	name: 'singleSourceBlock',
	priority: 1000,
	addKeyboardShortcuts() {
		return {
			Enter: () =>
				this.editor.state.selection.$from.parent.type.name ===
					'workspaceText' && this.editor.commands.setHardBreak(),
		}
	},
	addProseMirrorPlugins() {
		return [
			new Plugin({
				filterTransaction(transaction, state) {
					if (!transaction.docChanged) return true
					const original = state.doc.firstChild
					const next = transaction.doc.firstChild
					return (
						transaction.doc.childCount === 1 &&
						!!next &&
						!!original &&
						next.type === original.type &&
						next.attrs.id === original.attrs.id
					)
				},
			}),
		]
	},
})

function LinkCard({ title, source }: { title: string; source: string }) {
	const url = workspaceLinkUrl(source)
	if (!url)
		return (
			<div className="block-text">
				{[title, source].filter(Boolean).join('\n')}
			</div>
		)
	return (
		<a
			className="block-link-card"
			href={url.href}
			target="_blank"
			rel="noopener noreferrer"
		>
			<strong>{title.trim() || url.hostname}</strong>
			<span>
				{title.trim() ? url.host : url.pathname + url.search + url.hash}
			</span>
		</a>
	)
}

const noThreads: Array<FileThread> = []
export function WorkspacePageEditor({
	content,
	onChange,
	files,
	linkFiles = files,
	renderFile,
	pageId,
	orgSlug,
	embedded = false,
	loadLinkTitle,
	collaboration,
	onComment,
	onSuggest,
	threads = noThreads,
	onSelectThread,
	activeThreadId,
	draftAnchor,
}: {
	content: string
	pageId?: string
	orgSlug?: string
	embedded?: boolean
	threads?: Array<FileThread>
	onSelectThread?: (thread: FileThread) => void
	onComment?: (anchor: CommentAnchor) => void
	onSuggest?: (
		anchor: PageSuggestionAnchor,
		replacement: string,
	) => Promise<void>
	activeThreadId?: string | null
	draftAnchor?: CommentAnchor
	collaboration?: FileRoomClient
	onChange?: (value: string) => void
	files: Array<FileMetadata>
	linkFiles?: Array<FileMetadata>
	renderFile: RenderPageFile<ReactNode>
	loadLinkTitle?: (url: string) => Promise<string | null>
}) {
	const blocks = useMemo(
		() => readWorkspacePage(content)?.blocks ?? [],
		[content],
	)
	const editable = !!onChange
	const onChangeRef = useRef(onChange)
	onChangeRef.current = onChange
	const emittedContent = useRef<string | undefined>(undefined)
	const [focus, setFocus] = useState<{ id: string; end?: boolean } | null>(null)
	const [picker, setPicker] = useState<PickerState | null>(null)
	// The block whose "/" stays as text after its menu was dismissed: later
	// updates of the document must not open the menu on it again.
	const dismissedSlash = useRef<string | null>(null)
	const [message, setMessage] = useState('')
	const [findMode, setFindMode] = useState<'find' | 'replace' | null>(null)
	const findInput = useRef<HTMLInputElement>(null)
	function openFind(replace: boolean) {
		setFindMode(replace ? 'replace' : 'find')
		findInput.current?.select()
	}
	const pagePickerId = useId()
	const headingPickerId = useId()
	const [linkDraft, setLinkDraft] = useState<{
		href: string
		text?: string
		from: number
		to: number
		doc: import('@tiptap/pm/model').Node
	}>()
	const linkEditorOpen = linkDraft !== undefined
	const pageLinkOptions = useMemo(() => {
		if (!linkEditorOpen || !orgSlug) return []
		const filesById = new Map(linkFiles.map((file) => [file.id, file]))
		return linkFiles
			.filter(
				(file) =>
					file.mediaType === workspacePageMediaType &&
					!file.trashedAt &&
					file.id !== pageId,
			)
			.map((file) => {
				const folders = workspaceFileAncestors(file, filesById).slice(0, -1)
				return {
					id: new URL(
						'/@' + encodeURIComponent(orgSlug) + '/-/files?file=' + file.id,
						window.location.origin,
					).href,
					label: folders.length
						? file.name + ' · ' + folders.map(({ name }) => name).join(' / ')
						: file.name,
					keywords: folders.map(({ name }) => name),
				}
			})
			.sort((a, b) => a.label.localeCompare(b.label))
	}, [linkEditorOpen, orgSlug, linkFiles, pageId])
	const [suggestion, setSuggestion] = useState<{
		anchor: PageSuggestionAnchor
		replacement: string
	}>()
	const [suggesting, setSuggesting] = useState(false)
	const [suggestionError, setSuggestionError] = useState('')
	const canvas = useRef<HTMLDivElement>(null)
	const editLayer = useRef<HTMLDivElement>(null)
	const editorSurface = useRef<HTMLDivElement>(null)
	const [count, setCount] = useState<{
		selected: boolean
		words: number
		characters: number
	} | null>(null)
	const followedBlockHash = useRef('')
	const headings = useMemo(() => workspacePageHeadings(blocks), [blocks])

	const [collapsedSections, setCollapsedSections] = useState<
		ReadonlySet<string>
	>(() => new Set())
	const { groups, collapsible } = useMemo(() => {
		const groups = new Map<string, string>()
		const collapsible = new Set<string>()
		let heading: string | undefined
		for (const block of blocks) {
			if (block.kind === 'heading') heading = block.id
			else if (heading) {
				groups.set(block.id, heading)
				collapsible.add(heading)
			}
		}
		return { groups, collapsible }
	}, [blocks])
	const hiddenBlocks = useMemo(
		() =>
			new Set(
				[...groups].flatMap(([id, section]) =>
					collapsedSections.has(section) ? [id] : [],
				),
			),
		[groups, collapsedSections],
	)

	const toggleSection = useCallback((id: string) => {
		setCollapsedSections((current) => {
			const next = new Set(current)
			if (!next.delete(id)) next.add(id)
			return next
		})
	}, [])

	const revealSection = useCallback(
		(id: string) => {
			const heading = groups.get(id)
			if (!heading) return
			setCollapsedSections((current) => {
				if (!current.has(heading)) return current
				const next = new Set(current)
				next.delete(heading)
				return next
			})
		},
		[groups],
	)

	const discussions = useRef({
		threads,
		select: onSelectThread,
		activeThreadId,
		draftAnchor,
	})
	discussions.current = {
		threads,
		select: onSelectThread,
		activeThreadId,
		draftAnchor,
	}
	const [commentRect, setCommentRect] = useState<DOMRect | null>(null)
	// Stable editor options keep Tiptap from resetting view props on every render.
	const pasteFiles = useRef(files)
	pasteFiles.current = files
	const extensions = useMemo(
		() => [
			...(embedded && editable ? [SingleSourceBlock] : []),
			...(!collaboration && !embedded ? [WorkspaceBlockMovement] : []),
			workspaceCommentMarks(() => discussions.current),
			...documentExtensions.map((extension) =>
				collaboration && extension.name === 'starterKit'
					? extension.configure({ undoRedo: false })
					: extension.name === WorkspaceTables.name
						? extension.configure({
								onTableLimit: () => setMessage(workspaceTableLimitMessage),
							})
						: extension,
			),
			...(collaboration
				? [
						Extension.create({
							name: 'rankedPageCollaboration',
							addProseMirrorPlugins: () => [
								rankedPageBinding(collaboration.doc),
								rankedPageCarets(collaboration.awareness),
							],
							addKeyboardShortcuts() {
								const undo = () =>
									rankedPageBindingKey.getState(this.editor.state)?.undo
								const move = (direction: -1 | 1) => {
									if (!this.editor.isEditable || embedded) return false
									const { doc, selection } = this.editor.state
									const from = selection.$from.index(0)
									const to = selection.$to.index(0)
									if (direction < 0 ? from === 0 : to >= doc.childCount - 1)
										return false
									const ids = Array.from(
										{ length: to - from + 1 },
										(_, index) => doc.child(from + index).attrs.id as string,
									)
									const index = direction < 0 ? from - 1 : to + 2
									const before =
										index < doc.childCount
											? (doc.child(index).attrs.id as string)
											: null
									return movePageBlocksInEditor(this.editor.state, ids, before)
								}
								return {
									'Mod-z': () => Boolean(undo()?.undo()),
									'Mod-Shift-z': () => Boolean(undo()?.redo()),
									'Mod-y': () => Boolean(undo()?.redo()),
									'Alt-Shift-ArrowUp': () => move(-1),
									'Alt-Shift-ArrowDown': () => move(1),
								}
							},
						}),
					]
				: []),
		],
		[embedded, editable, collaboration],
	)
	const initialContent = useMemo(
		() => (collaboration ? undefined : blocksToDocument(blocks)),
		[collaboration, blocks],
	)
	const editorProps = useMemo(
		(): EditorOptions['editorProps'] => ({
			handleDrop: (_view, _event, _slice, moved) =>
				Boolean(collaboration && moved),
			handleDOMEvents: {
				dragover(_view, event) {
					if (
						!event.dataTransfer?.types.includes('application/x-kody-page-block')
					)
						return false
					event.preventDefault()
					return true
				},
				drop(view, event) {
					const id = event.dataTransfer?.getData(
						'application/x-kody-page-block',
					)
					if (!collaboration || !id) return false
					event.preventDefault()
					if (!view.editable || embedded) return true
					const target =
						event.target instanceof HTMLElement
							? event.target.closest<HTMLElement>('[data-page-block-id]')
							: null
					if (!target) return true
					const doc = view.state.doc
					const ids: Array<string> = []
					doc.forEach((node) => ids.push(node.attrs.id))
					const index = ids.indexOf(target.dataset.pageBlockId ?? '')
					if (index < 0 || !ids.includes(id)) return true
					const bounds = target.getBoundingClientRect()
					const after = event.clientY >= bounds.top + bounds.height / 2
					const before = ids[index + Number(after)] ?? null
					if (before !== id) movePageBlocksInEditor(view.state, [id], before)
					view.focus()
					return true
				},
			},
			handlePaste(view, event) {
				if (!view.editable) return false
				const url = URL.parse(
					event.clipboardData?.getData('text/plain').trim() ?? '',
				)
				if (
					!url ||
					url.origin !== location.origin ||
					url.pathname !== location.pathname
				)
					return false
				const fileId = url.searchParams.get('file')
				const file = pasteFiles.current.find((item) => item.id === fileId)
				const node = view.state.schema.nodes.workspaceFile
				if (!file || !node) return false
				const range = workbookRangeLinkSchema.safeParse(
					url.searchParams.get('workbookRange'),
				)
				const block = fileIdSchema.safeParse(
					url.hash.startsWith('#sync-block-')
						? url.hash.slice('#sync-block-'.length)
						: undefined,
				)
				const filterView = fileIdSchema.safeParse(
					url.searchParams.get('filterView'),
				)
				const reference =
					range.success && file.mediaType === workspaceWorkbookMediaType
						? { workbookRange: range.data }
						: filterView.success &&
							  file.mediaType === workspaceWorkbookMediaType
							? { workbookFilterView: filterView.data }
							: block.success && file.mediaType === workspacePageMediaType
								? { sourceBlockId: block.data }
								: undefined
				if (!reference) return false
				view.dispatch(
					view.state.tr
						.replaceSelectionWith(
							node.create({
								id: crypto.randomUUID(),
								fileId: file.id,
								...reference,
							}),
						)
						.scrollIntoView(),
				)
				return true
			},
			attributes: {
				'aria-label': 'Page content',
				role: 'textbox',
				'aria-multiline': 'true',
			},
		}),
		[collaboration, embedded],
	)
	const editor = useEditor({
		extensions,
		content: initialContent,
		immediatelyRender: false,
		editable: !!onChange,
		editorProps,
		onSelectionUpdate: ({ editor }) => {
			const from = editor.state.selection.$from
			const id = from.depth ? from.node(1).attrs.id : undefined
			if (typeof id === 'string' && hiddenBlocks.has(id)) revealSection(id)
		},
		onUpdate: ({ editor }) => {
			// A shared Page reaches the parent from the Yjs document, off the typing path.
			if (!collaboration) {
				const next = writeWorkspacePage(documentToBlocks(editor.state.doc))
				emittedContent.current = next
				onChangeRef.current?.(next)
			}
			const { $from, empty } = editor.state.selection
			const slash = $from.parent.textContent === '/'
			if (!slash && $from.parent.attrs.id === dismissedSlash.current)
				dismissedSlash.current = null
			if (
				!embedded &&
				empty &&
				// An update from a collaborator or a sync must not open the menu.
				editor.isFocused &&
				$from.parent.type.name === 'workspaceText' &&
				slash &&
				$from.parent.attrs.id !== dismissedSlash.current &&
				!['code', 'callout', 'collapse', 'link', 'mermaid'].includes(
					$from.parent.attrs.kind,
				)
			) {
				const element = editor.view.nodeDOM($from.before())
				if (element instanceof HTMLElement)
					setPicker({
						id: $from.parent.attrs.id,
						after: $from.index(0),
						mode: 'slash',
						anchor: element.getBoundingClientRect(),
					})
			}
		},
	})

	function showWordCount() {
		const selection = window.getSelection()
		const editorElement = editor?.view.dom
		const selectedText =
			selection?.anchorNode &&
			selection.focusNode &&
			editorElement?.contains(selection.anchorNode) &&
			editorElement.contains(selection.focusNode)
				? selection.toString()
				: ''
		const text =
			selectedText ||
			currentBlocks()
				.flatMap((block) => {
					if ('text' in block) return [block.text]
					if (block.kind === 'table')
						return block.rows.flatMap((row) =>
							row.flatMap(({ paragraphs }) =>
								paragraphs.map(({ text }) => text),
							),
						)
					return []
				})
				.join('\n')
		const words = new Intl.Segmenter(undefined, { granularity: 'word' })
		const characters = new Intl.Segmenter()
		setCount({
			selected: Boolean(selectedText),
			words: Array.from(words.segment(text)).filter((part) => part.isWordLike)
				.length,
			characters: Array.from(characters.segment(text.replace(/\n/g, '')))
				.length,
		})
	}
	useHotkey('Mod+Shift+C', showWordCount, {
		target: canvas,
		ignoreInputs: false,
		meta: { name: 'Page word count' },
	})
	useHotkey('Mod+F', () => openFind(false), {
		target: canvas,
		ignoreInputs: false,
		enabled: !!editor,
		meta: { name: 'Find in page' },
	})
	useHotkey('Mod+H', () => openFind(true), {
		target: canvas,
		ignoreInputs: false,
		enabled: !!editor && editable,
		meta: { name: 'Find and replace' },
	})
	function openLinkEditor() {
		if (!editor?.isEditable) return
		const { doc, selection, schema } = editor.state
		const link = schema.marks.link
		if (
			!(selection instanceof TextSelection) ||
			!link ||
			!selection.$from.parent.type.allowsMarkType(link)
		)
			return
		const range = selection.empty
			? getMarkRange(selection.$from, link)
			: undefined
		const href = range
			? doc
					.resolve(range.from)
					.nodeAfter?.marks.find((mark) => mark.type === link)?.attrs.href
			: editor.getAttributes('link').href
		setLinkDraft({
			from: range?.from ?? selection.from,
			to: range?.to ?? selection.to,
			href: href ?? '',
			doc,
			...(selection.empty && !range && { text: '' }),
		})
	}
	useHotkey('Mod+K', openLinkEditor, {
		target: editorSurface,
		ignoreInputs: false,
		enabled: !!editor && editable && !linkEditorOpen,
		meta: { name: 'Insert or edit a link' },
	})
	useResourceLifetime(() => {
		if (embedded || (!editor && blocks.length === 0)) return () => {}
		function followBlockLink() {
			const hash = window.location.hash
			const id = pageLinkBlockId(hash)
			if (!id) {
				followedBlockHash.current = ''
				return
			}
			if (hash === followedBlockHash.current) return
			const block = canvas.current?.querySelector(
				`[data-page-block-id="${CSS.escape(id)}"]`,
			)
			if (!block) return
			if (hiddenBlocks.has(id)) {
				revealSection(id)
				return
			}
			followedBlockHash.current = hash
			block.scrollIntoView({ block: 'center' })
		}
		const frame = requestAnimationFrame(followBlockLink)
		window.addEventListener('hashchange', followBlockLink)
		return () => {
			cancelAnimationFrame(frame)
			window.removeEventListener('hashchange', followBlockLink)
		}
	}, [blocks, editor, embedded, hiddenBlocks, revealSection])

	useExternalInstanceSync(() => {
		const anchor = threads?.find(
			(thread) => thread.id === activeThreadId,
		)?.anchor
		const id = anchor && 'blockId' in anchor ? anchor.blockId : undefined
		if (!id || !hiddenBlocks.has(id)) return
		revealSection(id)
		requestAnimationFrame(() =>
			canvas.current
				?.querySelector(`[data-page-block-id="${CSS.escape(id)}"]`)
				?.scrollIntoView({ block: 'center' }),
		)
	}, [activeThreadId, threads, hiddenBlocks, revealSection])

	useExternalInstanceSync(() => {
		if (editor)
			editor.view.dispatch(editor.state.tr.setMeta('comments-updated', true))
		// oxlint-disable-next-line react/exhaustive-deps -- comment changes redraw the editor decorations
	}, [editor, threads, activeThreadId, draftAnchor])
	function selectedCommentAnchor(): CommentAnchor | null {
		if (!editor || !collaboration) return null
		const { from, to, $from, empty } = editor.state.selection
		const block = $from.depth ? $from.node(1) : null
		const blockId = block?.attrs.id as string | undefined
		if (empty)
			return blockId
				? { kind: 'block', blockId, quote: block?.textContent.slice(0, 2000) }
				: null
		const positions = pageEditorPositions(editor.state)
		if (!positions) return null
		const start = positions.encode(from)
		const end = positions.encode(to)
		const quote = editor.state.doc.textBetween(from, to, ' ').slice(0, 2000)
		return start && end && quote
			? {
					kind: 'text',
					blockId,
					start,
					end,
					quote,
					revisionId: collaboration.getSnapshot().snapshot!.revisionId,
				}
			: null
	}
	function suggestSelection() {
		const revisionId = collaboration?.getSnapshot().snapshot?.revisionId
		if (!editor || !collaboration || !revisionId) return
		const { $from, $to, empty } = editor.state.selection
		if (
			empty ||
			!$from.sameParent($to) ||
			$from.parent.type.name !== 'workspaceText'
		)
			return
		try {
			const anchor = createPageSuggestionAnchor(collaboration.doc, {
				blockId: $from.parent.attrs.id,
				from: $from.parentOffset,
				to: $to.parentOffset,
				revisionId,
			})
			setSuggestionError('')
			setSuggestion({ anchor, replacement: anchor.quote })
		} catch (error) {
			setMessage(
				error instanceof Error
					? error.message
					: 'Could not use this selection.',
			)
		}
	}

	function commentSelection() {
		const anchor = selectedCommentAnchor()
		if (anchor) {
			onComment?.(anchor)
			setCommentRect(null)
		}
	}
	useHotkey(appHotkeys['editor.comment'], commentSelection, {
		target: canvas,
		ignoreInputs: false,
		enabled: !!onComment && !!collaboration,
	})
	useResourceLifetime(() => {
		if (!editor || (!editable && !(onComment && collaboration))) return () => {}
		const update = () => {
			const range = window.getSelection()
			const active = document.activeElement
			if (
				active instanceof HTMLElement &&
				active.matches('input, textarea, [contenteditable=true]') &&
				!canvas.current?.contains(active)
			) {
				setCommentRect(null)
				return
			}
			if (
				!range?.rangeCount ||
				range.isCollapsed ||
				!canvas.current?.contains(range.anchorNode) ||
				editor.state.selection.empty
			) {
				setCommentRect(null)
				return
			}
			setCommentRect(range.getRangeAt(0).getBoundingClientRect())
		}
		const blur = () =>
			requestAnimationFrame(() => {
				if (
					!canvas.current?.contains(document.activeElement) &&
					!(
						document.activeElement instanceof Element &&
						document.activeElement.closest('[aria-label="Text selection"]')
					)
				)
					setCommentRect(null)
			})
		editor.on('transaction', update)
		editor.on('blur', blur)
		document.addEventListener('selectionchange', update)
		window.addEventListener('scroll', update, true)
		window.addEventListener('resize', update)
		return () => {
			editor.off('transaction', update)
			editor.off('blur', blur)
			document.removeEventListener('selectionchange', update)
			window.removeEventListener('scroll', update, true)
			window.removeEventListener('resize', update)
		}
	}, [editor, onComment, collaboration, editable])
	useResourceLifetime(() => {
		const layer = editLayer.current
		if (!editor || !collaboration || !layer) return () => {}
		const view = editor.view
		return mountAgentEditOverlay(
			collaboration,
			view.dom,
			layer,
			layer,
			({ start, end }) => {
				const positions = pageEditorPositions(view.state)
				if (!positions) return []
				const from = positions.decode(JSON.stringify(start))
				const to = positions.decode(JSON.stringify(end))
				if (
					from === null ||
					to === null ||
					from < 0 ||
					to < from ||
					to > view.state.doc.content.size
				)
					return []
				if (from === to) {
					const { left, top, bottom } = view.coordsAtPos(from)
					return [new DOMRect(left, top, 0, bottom - top)]
				}
				return editRangeRects(view.domAtPos(from, 1), view.domAtPos(to, -1))
			},
		)
	}, [editor, collaboration])
	useExternalInstanceSync(() => {
		editor?.setEditable(editable)
	}, [editor, editable])
	useExternalInstanceSync(() => {
		if (collaboration || !editor) return
		if (content === emittedContent.current) return
		const document = editor.schema.nodeFromJSON(blocksToDocument(blocks))
		if (!editor.state.doc.eq(document))
			editor.commands.setContent(document, { emitUpdate: false })
		emittedContent.current = content
	}, [editor, blocks, collaboration, content])
	useExternalInstanceSync(() => {
		if (!focus || !editor) return
		editor.state.doc.forEach((node, pos) => {
			if (node.attrs.id !== focus.id) return
			if (node.type.name === 'workspaceTable') editor.commands.focus(pos + 3)
			else if (node.isTextblock) {
				const element = editor.view.nodeDOM(pos)
				if (element instanceof HTMLElement) {
					const section = element.querySelector('details')
					if (section) section.open = true
				}
				editor.commands.focus(focus.end ? pos + node.nodeSize - 1 : pos + 1)
			}
		})
	}, [focus, editor])
	function change(next: Array<PageBlock>) {
		if (!editor || !onChange) return
		if (collaboration) {
			replaceCollaborativeContent(
				collaboration.doc,
				'application/vnd.kody.page+json',
				writeWorkspacePage(next),
			)
			return
		}
		editor.commands.command(({ tr }) => {
			tr.replaceWith(
				0,
				tr.doc.content.size,
				editor.schema.nodeFromJSON(blocksToDocument(next)).content,
			)
			return true
		})
	}
	function update(block: PageBlock) {
		change(
			currentBlocks().map((entry) => (entry.id === block.id ? block : entry)),
		)
	}

	function choose(choice: BlockChoice) {
		if (!picker) return
		const blocks = currentBlocks()
		const existing = blocks.find((block) => block.id === picker.id)
		const id =
			picker.mode === 'insert'
				? crypto.randomUUID()
				: (existing?.id ?? crypto.randomUUID())
		const text =
			existing && 'text' in existing
				? picker.mode === 'slash'
					? existing.text.replace(/^\//, '')
					: existing.text
				: ''
		const next: PageBlock =
			choice.kind === 'file'
				? { id, kind: 'file', fileId: choice.fileId }
				: choice.kind === 'toc'
					? { id, kind: 'toc' }
					: choice.kind === 'table'
						? {
								id,
								kind: 'table',
								rows: Array.from({ length: 2 }, (_, row) =>
									Array.from({ length: 2 }, () => ({
										...(row === 0 && { header: true }),
										paragraphs: [{ text: '' }],
									})),
								),
							}
						: choice.kind === 'link' || choice.kind === 'collapse'
							? {
									id,
									kind: choice.kind,
									text,
									title: existing && 'title' in existing ? existing.title : '',
									marks:
										existing && 'text' in existing && existing.text === text
											? existing.marks
											: undefined,
								}
							: {
									id,
									kind: choice.kind,
									text,

									...(existing &&
										'listDepth' in existing &&
										isPageListKind(choice.kind) && {
											listDepth: existing.listDepth,
										}),
									...(existing &&
									'text' in existing &&
									existing.text === text &&
									existing.marks
										? { marks: existing.marks }
										: {}),
									...(existing &&
									'checked' in existing &&
									existing.checked !== undefined
										? { checked: existing.checked }
										: {}),
								}
		if (picker.mode !== 'insert' && existing) update(next)
		else if (blocks.length < 250)
			change([
				...blocks.slice(0, picker.after + 1),
				next,
				...blocks.slice(picker.after + 1),
			])
		setPicker(null)
		if ('text' in next) setFocus({ id })
	}
	function closePicker(restoreFocus = false) {
		if (picker?.mode === 'slash' && picker.id) {
			// Like other editors: the typed "/" stays as text, the caret after it.
			dismissedSlash.current = picker.id
			setFocus({ id: picker.id, end: true })
		} else if (restoreFocus && picker?.id) setFocus({ id: picker.id })
		else if (restoreFocus && picker?.trigger) {
			const trigger = picker.trigger
			requestAnimationFrame(() => trigger.focus({ preventScroll: true }))
		}
		setPicker(null)
	}
	const editorContext = useMemo(
		() => ({
			renderFile,
			embedded,
			editable,
			openPicker: setPicker,
			headings,
			loadLinkTitle,
			collapsible,
			collapsedSections,
			hiddenBlocks,
			toggleSection,
		}),
		[
			renderFile,
			embedded,
			editable,
			headings,
			loadLinkTitle,
			collapsible,
			collapsedSections,
			hiddenBlocks,
			toggleSection,
		],
	)
	/** Shared Page content reaches this editor after an idle delay; actions read the live document. */
	function currentBlocks() {
		if (!collaboration || !editor) return blocks
		return (
			readWorkspacePage(writeWorkspacePage(documentToBlocks(editor.state.doc)))
				?.blocks ?? blocks
		)
	}
	function actions(target: Element): Array<ContextAction> | undefined {
		if (embedded) return
		const blocks = currentBlocks()
		const id = target.closest<HTMLElement>('[data-page-block-id]')?.dataset
			.pageBlockId
		const index = blocks.findIndex((block) => block.id === id)
		const block = blocks[index]
		if (!block) return
		// File previews retain file actions, while their gutter manages the embed block.
		if (block.kind === 'file' && !target.closest('[data-block-gutter]')) return
		const result: Array<ContextAction> = [
			{
				id: 'copy-link',
				label: 'Copy block link',
				run: async () => {
					try {
						const url = new URL(window.location.href)
						url.hash = 'block-' + block.id
						await navigator.clipboard.writeText(url.href)
					} catch {
						setMessage('Could not copy the link.')
					}
				},
			},
		]
		if (pageId && ('text' in block || block.kind === 'table'))
			result.push({
				id: 'copy-synced-block',
				label: 'Copy synced block link',
				run: async () => {
					try {
						const url = new URL(location.pathname, location.origin)
						url.searchParams.set('file', pageId)
						url.hash = 'sync-block-' + block.id
						await navigator.clipboard.writeText(url.href)
					} catch {
						setMessage('Could not copy the link.')
					}
				},
			})
		if ('text' in block)
			result.unshift({
				id: 'copy',
				label: 'Copy text',
				run: async () => {
					try {
						await navigator.clipboard.writeText(blockPlainText(block))
					} catch {
						setMessage('Could not copy the text.')
					}
				},
			})
		if (onComment) {
			const selection = selectedCommentAnchor()
			const quote =
				block.kind === 'file'
					? (files.find((file) => file.id === block.fileId)?.name ??
						'Attached file')
					: block.kind === 'toc' || block.kind === 'contents'
						? 'Table of contents'
						: block.kind === 'table'
							? 'Table'
							: block.text.slice(0, 2000)
			result.unshift({
				id: 'comment',
				label: 'Comment',
				run: () =>
					onComment(
						selection?.kind === 'text'
							? selection
							: { kind: 'block', blockId: block.id, quote },
					),
			})
		}
		if (
			block.kind === 'table' &&
			editor &&
			onChange &&
			target.closest('td, th')
		) {
			const cell = target.closest<HTMLElement>('td, th')!
			const position = editor.view.posAtDOM(cell, 0) + 1
			const state = editor.state.apply(
				editor.state.tr.setSelection(
					TextSelection.near(editor.state.doc.resolve(position)),
				),
			)
			if (isInTable(state)) {
				for (const [label, command] of [
					['Insert row below', addRowAfter],
					['Insert column right', addColumnAfter],
					['Delete row', deleteRow],
					['Delete column', deleteColumn],
					['Toggle header row', toggleHeaderRow],
				] as const) {
					result.push({
						id: label,
						label,
						disabled: !command(state),
						run: () => {
							editor.commands.setTextSelection(position)
							command(editor.state, editor.view.dispatch)
							editor.commands.focus()
						},
					})
				}
			}
		}
		if (!onChange) return result
		if ('text' in block)
			result.unshift({
				id: 'turn',
				label: 'Turn into…',
				run: () => {
					const element = canvas.current?.querySelector<HTMLElement>(
						`[data-page-block-id="${block.id}"]`,
					)
					if (element)
						setPicker({
							id: block.id,
							after: index,
							mode: 'turn',
							anchor: element.getBoundingClientRect(),
						})
				},
			})
		result.push({
			id: 'duplicate',
			label: 'Duplicate block',
			disabled: blocks.length >= 250,
			run: () => {
				const id = crypto.randomUUID()
				change([
					...blocks.slice(0, index + 1),
					{ ...block, id },
					...blocks.slice(index + 1),
				])
				setFocus({ id })
			},
		})
		if (!embedded) {
			for (const [direction, offset] of [
				['up', -1],
				['down', 1],
			] as const)
				result.push({
					id: 'move-' + direction,
					label: 'Move ' + direction,
					disabled: index + offset < 0 || index + offset >= blocks.length,
					run: () => {
						if (collaboration && editor) {
							const before =
								blocks[offset < 0 ? index - 1 : index + 2]?.id ?? null
							movePageBlocksInEditor(editor.state, [block.id], before)
							return
						}
						const next = [...blocks]
						const other = next[index + offset]
						if (other) {
							next[index] = other
							next[index + offset] = block
							change(next)
						}
					},
				})
		}
		result.push({
			id: 'remove',
			label: 'Remove block',
			danger: true,
			run: () => {
				change(blocks.filter((entry) => entry.id !== block.id))
				const previous = blocks[index - 1]
				if (previous) setFocus({ id: previous.id, end: true })
			},
		})
		return result
	}
	return (
		<WorkspaceEditorContext.Provider value={editorContext}>
			<ContextMenuSurface
				resolve={actions}
				allowTextEditing={(target) =>
					Boolean(
						onComment ||
						(editable &&
							target.closest(
								'.workspace-table-scroll td, .workspace-table-scroll th',
							)),
					)
				}
			>
				{commentRect && (editable || onComment) && (
					<CommentSelectionToolbar
						rect={commentRect}
						onComment={
							onComment && collaboration ? commentSelection : undefined
						}
					>
						{editable &&
							editor &&
							Object.entries(inlineStyles).map(([style, item]) => (
								<Button
									variant="ghost"
									key={style}
									type="button"
									aria-label={item.label}
									aria-pressed={editor.isActive(style)}
									css={{
										...control,
										minWidth: 28,
										minHeight: 30,
										'&[aria-pressed=true]': {
											background: colors.primarySoft,
											color: colors.primaryText,
										},
									}}
									onMouseDown={(event) => event.preventDefault()}
									onClick={() => editor.chain().focus().toggleMark(style).run()}
								>
									{createElement(item.tag, null, item.letter)}
								</Button>
							))}
						{editable && editor && !editor.state.selection.empty && (
							<ControlTooltip
								trigger={
									<Button
										variant="ghost"
										type="button"
										aria-label={
											editor.isActive('link') ? 'Edit link' : 'Add link'
										}
										css={{ ...control, minWidth: 28, minHeight: 30 }}
										onMouseDown={(event) => event.preventDefault()}
										onClick={openLinkEditor}
									>
										{renderIcon('link')}
									</Button>
								}
							>
								{editor.isActive('link') ? 'Edit link' : 'Add link'}
							</ControlTooltip>
						)}
						{editable &&
							!collaboration &&
							!embedded &&
							editor &&
							editor.state.selection.$from.index(0) !==
								editor.state.selection.$to.index(0) &&
							(
								[
									[-1, 'up'],
									[1, 'down'],
								] as const
							).map(([direction, label]) => (
								<ControlTooltip
									key={label}
									trigger={
										<Button
											variant="ghost"
											type="button"
											aria-label={'Move selected blocks ' + label}
											css={{ ...control, minWidth: 28, minHeight: 30 }}
											disabled={!moveSelectedBlocks(direction)(editor.state)}
											onMouseDown={(event) => event.preventDefault()}
											onClick={() => {
												if (
													moveSelectedBlocks(direction)(
														editor.state,
														editor.view.dispatch,
													)
												)
													editor.view.focus()
											}}
										>
											{renderIcon(
												label === 'up' ? 'chevron-up' : 'chevron-down',
											)}
										</Button>
									}
								>
									{'Move selected blocks ' + label}
								</ControlTooltip>
							))}
						{onSuggest &&
							editor &&
							!editor.state.selection.empty &&
							editor.state.selection.$from.sameParent(
								editor.state.selection.$to,
							) &&
							editor.state.selection.$from.parent.type.name ===
								'workspaceText' && (
								<ControlTooltip
									trigger={
										<Button
											variant="ghost"
											type="button"
											aria-label="Suggest an edit"
											css={{ ...control, minWidth: 28 }}
											onMouseDown={(event) => event.preventDefault()}
											onClick={suggestSelection}
										>
											{renderIcon('edit')}
										</Button>
									}
								>
									Suggest an edit
								</ControlTooltip>
							)}
					</CommentSelectionToolbar>
				)}
				<WorkspacePageCanvas canvas={canvas}>
					{findMode && editor && (
						<WorkspacePageFind
							input={findInput}
							expanded={editable && findMode === 'replace'}
							onToggle={() =>
								setFindMode(findMode === 'find' ? 'replace' : 'find')
							}
							editor={editor}
							editable={editable}
							onRevealBlock={revealSection}
							onClose={() => {
								setFindMode(null)
								editor.commands.focus()
							}}
						/>
					)}
					{!embedded && headings.length > 0 && (
						<details css={{ marginBlockEnd: spacing.md }}>
							<summary css={{ color: colors.textMuted, cursor: 'pointer' }}>
								Outline
							</summary>
							<PageHeadingLinks label="Page outline" headings={headings} />
						</details>
					)}
					{editor ? (
						<>
							<EditorContent editor={editor} ref={editorSurface} />
							{collaboration && (
								<div
									ref={editLayer}
									aria-hidden="true"
									css={{
										...agentEditLayerStyle,
										marginInline: tableBreakoutMargin,
									}}
								/>
							)}
						</>
					) : (
						blocks.map((block) => (
							<div
								key={block.id}
								id={embedded ? undefined : 'block-' + block.id}
								data-page-block-id={embedded ? undefined : block.id}
								data-kind={block.kind}
								data-list-depth={
									isPageListKind(block.kind) && 'listDepth' in block
										? (block.listDepth ?? 0)
										: undefined
								}
								hidden={hiddenBlocks.has(block.id)}
								className="workspace-block"
							>
								{block.kind === 'file' ? (
									renderFile(block.fileId, block)
								) : block.kind === 'toc' || block.kind === 'contents' ? (
									<PageHeadingLinks
										label="Table of contents"
										headings={headings}
									/>
								) : block.kind === 'link' ? (
									<LinkCard title={block.title} source={block.text} />
								) : block.kind === 'mermaid' && block.text.trim() ? (
									<WorkspaceMermaid source={block.text} />
								) : block.kind === 'collapse' ? (
									<details>
										<summary>{block.title || 'Section'}</summary>
										<div className="block-text">{renderInlineText(block)}</div>
									</details>
								) : block.kind === 'table' ? (
									<div className="workspace-table-scroll">
										<Table>
											<tbody>
												{block.rows.map((row, rowIndex) => (
													<tr key={rowIndex}>
														{row.map((cell, columnIndex) =>
															createElement(
																cell.header ? 'th' : 'td',
																{
																	key: columnIndex,
																	colSpan: cell.colspan,
																	rowSpan: cell.rowspan,
																},
																cell.paragraphs.map((paragraph, index) => (
																	<p key={index}>
																		{renderInlineText(paragraph)}
																	</p>
																)),
															),
														)}
													</tr>
												))}
											</tbody>
										</Table>
									</div>
								) : (
									<div className="block-row">
										{block.kind === 'task' && (
											<Checkbox
												aria-label={block.text || 'Task'}
												checked={block.checked ?? false}
												disabled
											/>
										)}
										{(block.kind === 'ordered' ||
											block.kind === 'numbered') && (
											<span className="block-number" aria-hidden="true" />
										)}
										{block.kind === 'bullet' && (
											<span className="block-bullet" aria-hidden="true">
												•
											</span>
										)}
										{block.kind === 'heading' && (
											<SectionToggle id={block.id} text={block.text} />
										)}
										<div className="block-text">{renderInlineText(block)}</div>
									</div>
								)}
							</div>
						))
					)}
					{onChange && !embedded && blocks.length < 250 && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							css={{ marginTop: spacing.sm }}
							aria-label="Add block"
							onClick={(event) =>
								setPicker({
									after: currentBlocks().length - 1,
									mode: 'insert',
									anchor: event.currentTarget.getBoundingClientRect(),
									trigger: event.currentTarget,
								})
							}
						>
							{renderIcon('plus', { size: '14px' })}
							Add block
						</Button>
					)}
					{picker && (
						<BlockPicker
							anchor={picker.anchor}
							files={files.filter(
								(file) => file.mediaType !== workspacePageMediaType,
							)}
							includeNonTextBlocks={picker.mode !== 'turn'}
							onSelect={choose}
							onClose={closePicker}
						/>
					)}
					<Button
						variant="ghost"
						type="button"
						css={control}
						onClick={showWordCount}
					>
						Word count
					</Button>
					{editor && !findMode && (
						<Button
							variant="ghost"
							type="button"
							css={control}
							onClick={() => openFind(false)}
						>
							Find in page
						</Button>
					)}
					{count && (
						<ModalDialog
							label={
								count.selected ? 'Selection word count' : 'Page word count'
							}
							onClose={() => setCount(null)}
							width={320}
						>
							<h2 css={{ marginTop: 0 }}>
								{count.selected ? 'Selection word count' : 'Page word count'}
							</h2>
							<p>{count.words.toLocaleString()} words</p>
							<p>{count.characters.toLocaleString()} characters</p>
							<Button
								variant="ghost"
								type="button"
								css={control}
								onClick={() => setCount(null)}
							>
								Done
							</Button>
						</ModalDialog>
					)}
					{linkDraft && editor && (
						<ModalDialog
							label={linkDraft.text === undefined ? 'Edit link' : 'Insert link'}
							width={420}
							onClose={() => setLinkDraft(undefined)}
						>
							<form
								css={{ display: 'grid', gap: `calc(${spacing.xs} * 12 / 4)` }}
								onSubmit={(event) => {
									event.preventDefault()
									let href = linkDraft.href.trim()
									const text = linkDraft.text?.trim()
									if (!isPageLink(href) || text === '') return
									if (!pageLinkBlockId(href)) {
										const target = new URL(href)
										const current = window.location
										if (
											target.origin === current.origin &&
											target.pathname === current.pathname &&
											target.search === current.search &&
											pageLinkBlockId(target.hash)
										)
											href = target.hash
									}
									if (editor.state.doc !== linkDraft.doc) {
										setMessage(
											'The Page changed. Select the text again to edit its link.',
										)
									} else {
										const attrs = {
											href,
											target: pageLinkBlockId(href) ? '_self' : '_blank',
										}
										editor
											.chain()
											.focus()
											.setTextSelection({
												from: linkDraft.from,
												to: linkDraft.to,
											})
											.command(({ commands }) => {
												if (text === undefined) return commands.setLink(attrs)
												return commands.insertContent({
													type: 'text',
													text,
													marks: [{ type: 'link', attrs }],
												})
											})
											.run()
									}
									setLinkDraft(undefined)
								}}
							>
								{linkDraft.text !== undefined && (
									<label css={{ display: 'grid', gap: spacing.xs }}>
										Link text
										<Input
											css={getFieldControlCss()}
											value={linkDraft.text}
											onChange={(event) =>
												setLinkDraft({ ...linkDraft, text: event.target.value })
											}
										/>
									</label>
								)}
								<label css={{ display: 'grid', gap: spacing.xs }}>
									Link address
									<Input
										type="text"
										inputMode="url"
										css={getFieldControlCss()}
										value={linkDraft.href}
										placeholder="https://example.com"
										onChange={(event) =>
											setLinkDraft({ ...linkDraft, href: event.target.value })
										}
									/>
								</label>
								{pageLinkOptions.length > 0 && (
									<Combobox
										id={pagePickerId}
										label="Workspace Page"
										placeholder="Search Pages"
										options={pageLinkOptions}
										value={linkDraft.href}
										onChange={(href) => setLinkDraft({ ...linkDraft, href })}
									/>
								)}
								{headings.length > 0 && (
									<Combobox
										id={headingPickerId}
										label="Or link to a heading"
										placeholder="Choose heading"
										options={headings.map(({ id, text }) => ({
											id: '#block-' + id,
											label: text,
										}))}
										value={linkDraft.href}
										onChange={(href) => {
											if (href) setLinkDraft({ ...linkDraft, href })
										}}
									/>
								)}
								<div
									css={{
										display: 'flex',
										justifyContent: 'end',
										gap: spacing.sm,
									}}
								>
									{isPageLink(linkDraft.href.trim()) && (
										<Button
											variant="ghost"
											css={{ marginInlineEnd: 'auto' }}
											href={linkDraft.href.trim()}
											reloadDocument
											target={
												pageLinkBlockId(linkDraft.href.trim())
													? '_self'
													: '_blank'
											}
											onClick={() => setLinkDraft(undefined)}
											rel="noopener noreferrer"
										>
											Open link
										</Button>
									)}
									{editor.isActive('link') && (
										<Button
											variant="ghost"
											css={control}
											type="button"
											onClick={() => {
												if (editor.state.doc === linkDraft.doc)
													editor
														.chain()
														.focus()
														.setTextSelection({
															from: linkDraft.from,
															to: linkDraft.to,
														})
														.unsetLink()
														.run()
												else
													setMessage(
														'The Page changed. Select the text again to edit its link.',
													)
												setLinkDraft(undefined)
											}}
										>
											Remove link
										</Button>
									)}
									<Button
										variant="ghost"
										css={control}
										type="button"
										onClick={() => setLinkDraft(undefined)}
									>
										Cancel
									</Button>
									<Button
										variant="primary"
										size="sm"
										type="submit"
										disabled={
											!isPageLink(linkDraft.href.trim()) ||
											linkDraft.text?.trim() === ''
										}
									>
										Save link
									</Button>
								</div>
							</form>
						</ModalDialog>
					)}

					{suggestion && onSuggest && (
						<ModalDialog
							label="Suggest an edit"
							width={440}
							onClose={() => {
								if (!suggesting) setSuggestion(undefined)
							}}
						>
							<form
								css={{ display: 'grid', gap: `calc(${spacing.xs} * 12 / 4)` }}
								onSubmit={async (event) => {
									event.preventDefault()
									if (
										suggesting ||
										suggestion.replacement === suggestion.anchor.quote
									)
										return
									setSuggesting(true)
									setSuggestionError('')
									try {
										await onSuggest(suggestion.anchor, suggestion.replacement)
										setSuggestion(undefined)
									} catch (error) {
										setSuggestionError(
											error instanceof Error
												? error.message
												: 'Could not suggest this edit.',
										)
									} finally {
										setSuggesting(false)
									}
								}}
							>
								<h2 css={{ margin: 0 }}>Suggest an edit</h2>
								<blockquote
									css={{
										margin: 0,
										overflowWrap: 'anywhere',
										whiteSpace: 'pre-wrap',
										color: colors.textMuted,
									}}
								>
									{suggestion.anchor.quote}
								</blockquote>
								<label>
									Replacement
									<Textarea
										css={getFieldControlCss()}
										value={suggestion.replacement}
										rows={3}
										maxLength={8000}
										onFocus={(event) => event.currentTarget.select()}
										onChange={(event) =>
											setSuggestion({
												...suggestion,
												replacement: event.target.value,
											})
										}
										disabled={suggesting}
									/>
								</label>
								{suggestionError && <p role="alert">{suggestionError}</p>}
								<div
									css={{
										display: 'flex',
										gap: spacing.sm,
										justifyContent: 'flex-end',
									}}
								>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										disabled={suggesting}
										onClick={() => setSuggestion(undefined)}
									>
										Cancel
									</Button>
									<Button
										type="submit"
										variant="primary"
										size="sm"
										disabled={
											suggesting ||
											suggestion.replacement === suggestion.anchor.quote
										}
									>
										Suggest edit
									</Button>
								</div>
							</form>
						</ModalDialog>
					)}

					{message && <p role="status">{message}</p>}
				</WorkspacePageCanvas>
			</ContextMenuSurface>
		</WorkspaceEditorContext.Provider>
	)
}

function WorkspacePageCanvas({
	canvas,
	children,
}: {
	canvas: RefObject<HTMLDivElement | null>
	children: ReactNode
}) {
	return (
		<div css={documentCss}>
			<div ref={canvas} css={pageColumn}>
				{children}
			</div>
		</div>
	)
}

type PickerState = {
	id?: string
	after: number
	mode: 'insert' | 'turn' | 'slash'
	anchor: DOMRect
	trigger?: HTMLButtonElement
}
const WorkspaceEditorContext = createContext<{
	renderFile: RenderPageFile<ReactNode>
	editable: boolean
	loadLinkTitle?: (url: string) => Promise<string | null>
	embedded: boolean
	openPicker: (picker: PickerState) => void
	headings: ReturnType<typeof workspacePageHeadings>
	collapsible: ReadonlySet<string>
	collapsedSections: ReadonlySet<string>
	hiddenBlocks: ReadonlySet<string>
	toggleSection: (id: string) => void
}>({
	renderFile: () => null,
	editable: false,
	embedded: false,
	openPicker: () => {},
	headings: [],
	collapsible: new Set(),
	collapsedSections: new Set(),
	hiddenBlocks: new Set(),
	toggleSection: () => {},
})

function PageHeadingLinks({
	label,
	headings,
}: {
	label: string
	headings: ReturnType<typeof workspacePageHeadings>
}) {
	return (
		<nav aria-label={label} contentEditable={false}>
			{headings.length ? (
				<ul>
					{headings.map(({ id, text }) => (
						<li key={id}>
							<a href={'#block-' + id}>{text}</a>
						</li>
					))}
				</ul>
			) : (
				<p css={{ color: colors.textMuted }}>No headings yet</p>
			)}
		</nav>
	)
}

function SectionToggle({ id, text }: { id: string; text: string }) {
	const { embedded, collapsible, collapsedSections, toggleSection } =
		useContext(WorkspaceEditorContext)
	if (embedded || !collapsible.has(id)) return null
	const collapsed = collapsedSections.has(id)
	return (
		<Button
			variant="ghost"
			type="button"
			contentEditable={false}
			aria-expanded={!collapsed}
			aria-label={
				(collapsed ? 'Expand ' : 'Collapse ') + (text.trim() || 'section')
			}
			css={{
				...control,
				flexShrink: 0,
				alignSelf: 'flex-start',
				marginTop: `calc(${spacing.xs} * 14 / 4)`,
			}}
			onClick={() => toggleSection(id)}
		>
			{renderIcon(collapsed ? 'chevron-right' : 'chevron-down', {
				size: '14px',
			})}
		</Button>
	)
}

function WorkspaceLinkBlock({
	node,
	editor,
	getPos,
	updateAttributes,
}: Pick<NodeViewProps, 'node' | 'editor' | 'getPos' | 'updateAttributes'>) {
	const { editable, loadLinkTitle } = useContext(WorkspaceEditorContext)
	const source = node.textContent
	const title = node.attrs.title ?? ''
	const url = workspaceLinkUrl(source)
	const [editing, setEditing] = useState(!url)
	const [fetching, setFetching] = useState(false)
	const [message, setMessage] = useState('')
	const showFields = editable && (editing || !url)

	async function fetchTitle(href: string) {
		if (!loadLinkTitle) return
		setFetching(true)
		setMessage('')
		try {
			const fetched = await loadLinkTitle(href)
			const pos = getPos()
			const current =
				typeof pos === 'number' ? editor.state.doc.nodeAt(pos) : null
			if (
				!current ||
				current.attrs.kind !== 'link' ||
				current.textContent !== source ||
				current.attrs.title !== node.attrs.title
			)
				return
			if (fetched) updateAttributes({ title: fetched })
			else setMessage('Could not fetch the page title.')
		} catch {
			setMessage('Could not fetch the page title.')
		} finally {
			setFetching(false)
		}
	}

	return (
		<>
			{!showFields && (
				<div contentEditable={false}>
					<LinkCard title={title} source={source} />
					{editable && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => setEditing(true)}
						>
							Edit link
						</Button>
					)}
				</div>
			)}
			<NodeViewContent
				className="block-text block-link-url"
				aria-label="Link URL"
				data-placeholder={labels.link}
				hidden={!showFields}
				onPointerDown={() => setEditing(true)}
			/>
			{showFields && (
				<div className="block-link-controls" contentEditable={false}>
					<Input
						className="block-section-title"
						aria-label="Link title"
						placeholder="Link title"
						value={title}
						onPointerDown={isolateEditorControl}
						onMouseDown={isolateEditorControl}
						onChange={(event) =>
							updateAttributes({ title: event.target.value })
						}
					/>
					{loadLinkTitle && url?.protocol === 'https:' && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							disabled={fetching}
							onClick={() => void fetchTitle(url.href)}
						>
							{fetching ? 'Fetching title…' : 'Fetch page title'}
						</Button>
					)}
					{url && (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							onClick={() => setEditing(false)}
						>
							Done
						</Button>
					)}
					{message && <span role="status">{message}</span>}
				</div>
			)}
		</>
	)
}

/**
 * A block's top-level index. Block views no longer re-render on every
 * keystroke, so a move or insert elsewhere must still refresh "Block N"
 * labels; this re-renders a block only when its own index changes.
 */
function useBlockIndex(
	editor: NodeViewProps['editor'],
	getPos: NodeViewProps['getPos'],
) {
	const subscribe = useCallback(
		(notify: () => void) => {
			editor.on('transaction', notify)
			return () => {
				editor.off('transaction', notify)
			}
		},
		[editor],
	)
	const read = () => {
		const pos = getPos()
		return typeof pos === 'number' && pos <= editor.state.doc.content.size
			? editor.state.doc.resolve(pos).index()
			: 0
	}
	return useSyncExternalStore(subscribe, read, read)
}

function WorkspaceBlockView({
	node,
	editor,
	getPos,
	updateAttributes,
}: NodeViewProps) {
	const { renderFile, editable, embedded, openPicker, headings, hiddenBlocks } =
		useContext(WorkspaceEditorContext)
	const index = useBlockIndex(editor, getPos)
	const kind =
		node.type.name === 'workspaceFile'
			? 'file'
			: node.type.name === 'workspaceContents'
				? 'toc'
				: ['table', 'workspaceTable'].includes(node.type.name)
					? 'table'
					: node.attrs.kind
	const [expanded, setExpanded] = useState(editable)
	function editTable(command: Command) {
		const position = getPos()
		if (typeof position !== 'number') return
		const { view } = editor
		const { $from, $to } = view.state.selection
		if (
			$from.depth === 0 ||
			$to.depth === 0 ||
			$from.before(1) !== position ||
			$to.before(1) !== position
		) {
			view.dispatch(
				view.state.tr.setSelection(
					TextSelection.near(view.state.doc.resolve(position + 3)),
				),
			)
		}
		command(view.state, view.dispatch, view)
		view.focus()
	}
	return (
		<NodeViewWrapper
			className="workspace-block"
			data-kind={kind}
			data-list-depth={
				isPageListKind(kind) ? (node.attrs.listDepth ?? 0) : undefined
			}
			hidden={hiddenBlocks.has(node.attrs.id)}
			data-page-block-id={embedded ? undefined : node.attrs.id}
			id={embedded ? undefined : `block-${node.attrs.id}`}
		>
			{editable && !embedded && (
				<div
					contentEditable={false}
					data-block-gutter=""
					className="block-gutter"
				>
					{/* oxlint-disable-next-line kody-custom/prefer-shared-button -- block gutter handle sized by the gutter stylesheet */}
					<button
						type="button"
						css={control}
						aria-label={`Insert after block ${index + 1}`}
						onClick={(event) =>
							openPicker({
								after: index,
								mode: 'insert',
								anchor: event.currentTarget.getBoundingClientRect(),
								trigger: event.currentTarget,
							})
						}
					>
						{renderIcon('plus', { size: '14px' })}
					</button>
					<span data-drag-handle="">
						<ContextMenuButton
							label={`Block ${index + 1} actions`}
							onDragStart={(event) => {
								event.dataTransfer.setData(
									'application/x-kody-page-block',
									node.attrs.id,
								)
							}}
							css={control}
						>
							<span aria-hidden="true">⠿</span>
						</ContextMenuButton>
					</span>
				</div>
			)}
			{kind === 'file' ? (
				<div contentEditable={false}>
					{renderFile(node.attrs.fileId, {
						workbookRange: node.attrs.workbookRange ?? undefined,
						sourceBlockId: node.attrs.sourceBlockId ?? undefined,
						workbookFilterView: node.attrs.workbookFilterView ?? undefined,
					})}
				</div>
			) : kind === 'toc' ? (
				<PageHeadingLinks label="Table of contents" headings={headings} />
			) : kind === 'link' ? (
				<WorkspaceLinkBlock {...{ node, editor, getPos, updateAttributes }} />
			) : kind === 'mermaid' ? (
				<>
					<NodeViewContent
						className="block-text"
						aria-label="Mermaid source"
						data-placeholder={labels.mermaid}
						hidden={!editable}
					/>
					{node.textContent.trim() && (
						<div contentEditable={false}>
							<WorkspaceMermaid
								source={node.textBetween(0, node.content.size, '\n', '\n')}
							/>
						</div>
					)}
				</>
			) : kind === 'table' ? (
				<>
					<div className="workspace-table-scroll">
						<NodeViewContent<'table'> as="table" />
					</div>
					{editable && (
						<div contentEditable={false} className="block-table-actions">
							{(
								[
									['Add row', addRowAfter],
									['Add column', addColumnAfter],
									['Remove row', deleteRow],
									['Remove column', deleteColumn],
								] as const
							).map(([label, command]) => (
								<Button
									key={label}
									type="button"
									variant="ghost"
									size="xs"
									onMouseDown={(event) => event.preventDefault()}
									onClick={() => editTable(command)}
								>
									{label}
								</Button>
							))}
						</div>
					)}
				</>
			) : kind === 'collapse' ? (
				<details
					open={expanded}
					onToggle={(event) => setExpanded(event.currentTarget.open)}
				>
					<summary contentEditable={false}>
						{editable ? (
							<Input
								className="block-section-title"
								aria-label="Section title"
								placeholder="Section title"
								value={node.attrs.title ?? ''}
								onPointerDown={isolateEditorControl}
								onMouseDown={isolateEditorControl}
								onClick={isolateEditorControl}
								onChange={(event) =>
									updateAttributes({ title: event.target.value })
								}
							/>
						) : (
							node.attrs.title || 'Section'
						)}
					</summary>
					<NodeViewContent
						className="block-text"
						data-placeholder={labels.collapse}
					/>
				</details>
			) : (
				<div className="block-row">
					{kind === 'task' && (
						<Checkbox
							contentEditable={false}
							aria-label={node.textContent || 'Task'}
							checked={node.attrs.checked ?? false}
							disabled={!editable}
							onChange={(event) =>
								updateAttributes({ checked: event.target.checked })
							}
						/>
					)}
					{(kind === 'ordered' || kind === 'numbered') && (
						<span
							contentEditable={false}
							className="block-number"
							aria-hidden="true"
						/>
					)}
					{kind === 'bullet' && (
						<span
							contentEditable={false}
							className="block-bullet"
							aria-hidden="true"
						>
							•
						</span>
					)}
					{kind === 'heading' && (
						<SectionToggle id={node.attrs.id} text={node.textContent} />
					)}
					<NodeViewContent
						className="block-text"
						data-placeholder={
							kind === 'paragraph'
								? 'Type / for commands'
								: labels[kind as keyof typeof labels]
						}
					/>
				</div>
			)}
		</NodeViewWrapper>
	)
}

function changeListDepth(editor: Editor, offset: -1 | 1) {
	const { doc, tr } = editor.state
	const view = editor.view
	let selection = editor.state.selection
	const native = view.dom.ownerDocument.getSelection()
	if (
		native?.anchorNode &&
		native.focusNode &&
		view.dom.contains(native.anchorNode) &&
		view.dom.contains(native.focusNode)
	) {
		// A click followed immediately by Tab can arrive before the editor's
		// selection-change event. Use the visible caret in that case.
		selection = TextSelection.between(
			doc.resolve(view.posAtDOM(native.anchorNode, native.anchorOffset)),
			doc.resolve(view.posAtDOM(native.focusNode, native.focusOffset)),
		)
	}
	const { $from, $to } = selection
	if (
		!editor.isEditable ||
		!(selection instanceof TextSelection) ||
		$from.depth !== 1 ||
		$to.depth !== 1
	)
		return false
	const start = $from.index(0)
	let end = $to.index(0)
	if (end > start && $to.parentOffset === 0) end--
	const first = doc.child(start)
	const last = doc.child(end)
	if (!isPageListKind(first.attrs.kind) || !isPageListKind(last.attrs.kind))
		return false
	if (offset === 1) {
		const previous = start > 0 ? doc.child(start - 1) : undefined
		if (
			!isPageListKind(previous?.attrs.kind) ||
			(first.attrs.listDepth ?? 0) > (previous?.attrs.listDepth ?? 0)
		)
			return false
	}
	const lastDepth = last.attrs.listDepth ?? 0
	while (end + 1 < doc.childCount) {
		const next = doc.child(end + 1)
		if (
			!isPageListKind(next.attrs.kind) ||
			(next.attrs.listDepth ?? 0) <= lastDepth
		)
			break
		end++
	}
	for (let index = start; index <= end; index++) {
		const node = doc.child(index)
		const depth = (node.attrs.listDepth ?? 0) + offset
		if (
			!isPageListKind(node.attrs.kind) ||
			depth < 0 ||
			depth > maxPageListDepth
		)
			return false
	}
	if (!selection.eq(tr.selection)) tr.setSelection(selection)
	doc.forEach((node, position, index) => {
		if (index >= start && index <= end)
			tr.setNodeMarkup(position, undefined, {
				...node.attrs,
				listDepth: (node.attrs.listDepth ?? 0) + offset || null,
			})
	})
	editor.view.dispatch(tr)
	return true
}

const WorkspaceText = Node.create({
	name: 'workspaceText',
	group: 'block',
	content: 'inline*',
	draggable: true,
	addAttributes() {
		return workspaceTextAttributes
	},
	parseHTML() {
		return [
			{ tag: 'div[data-workspace-text]' },
			{ tag: 'li > p', skip: true },
			{ tag: 'blockquote > p', skip: true },
			{ tag: 'pre > code', skip: true, priority: 100 },
			{ tag: 'p', getAttrs: () => ({ kind: 'paragraph' }) },
			...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((tag) => ({
				tag,
				getAttrs: () => ({ kind: 'heading' }),
			})),
			{ tag: 'blockquote', getAttrs: () => ({ kind: 'quote' }) },
			{
				tag: 'aside[data-workspace-callout]',
				getAttrs: () => ({ kind: 'callout' }),
			},
			{
				tag: 'pre',
				preserveWhitespace: 'full' as const,
				getAttrs: () => ({ kind: 'code' }),
			},
			{
				tag: 'li',
				getAttrs: (item) => {
					let depth = 0
					for (
						let parent = item.parentElement?.closest('li');
						parent && depth < maxPageListDepth;
						parent = parent.parentElement?.closest('li')
					)
						depth++
					const checkbox = item.querySelector<HTMLInputElement>(
						':scope > input[type="checkbox"], :scope > p > input[type="checkbox"], :scope > label > input[type="checkbox"]',
					)
					if (checkbox || item.getAttribute('data-type') === 'taskItem')
						return {
							kind: 'task',
							listDepth: depth || null,
							checked:
								checkbox?.checked ??
								item.getAttribute('data-checked') === 'true',
						}
					return {
						kind: item.parentElement?.tagName === 'OL' ? 'ordered' : 'bullet',
						listDepth: depth || null,
					}
				},
			},
		]
	},
	renderHTML({ HTMLAttributes }) {
		return HTMLAttributes.kind === 'callout'
			? ['aside', { 'data-workspace-callout': '', ...HTMLAttributes }, 0]
			: ['div', { 'data-workspace-text': '', ...HTMLAttributes }, 0]
	},
	addNodeView() {
		return ReactNodeViewRenderer(WorkspaceBlockView)
	},
	addKeyboardShortcuts() {
		return {
			Tab: () => changeListDepth(this.editor, 1),
			'Shift-Tab': () => changeListDepth(this.editor, -1),
			Enter: () => {
				const { $from, empty } = this.editor.state.selection
				const node = $from.parent
				if (node.type.name !== 'workspaceText') return false
				if (
					node.attrs.kind === 'code' ||
					node.attrs.kind === 'callout' ||
					node.attrs.kind === 'collapse' ||
					node.attrs.kind === 'mermaid'
				)
					return this.editor.commands.setHardBreak()
				if (node.attrs.kind === 'link') return true
				if (empty && !node.textContent && isPageListKind(node.attrs.kind))
					return this.editor.commands.updateAttributes(
						'workspaceText',
						node.attrs.listDepth
							? { listDepth: node.attrs.listDepth - 1 || null }
							: { kind: 'paragraph', checked: null, listDepth: null },
					)
				const kind = isPageListKind(node.attrs.kind)
					? node.attrs.kind
					: 'paragraph'
				return this.editor
					.chain()
					.splitBlock()
					.updateAttributes('workspaceText', {
						id: null,
						kind,
						checked: kind === 'task' ? false : null,
						listDepth: isPageListKind(kind) ? node.attrs.listDepth : null,
					})
					.run()
			},
		}
	},
	addInputRules() {
		return Object.entries(shortcuts).map(
			([text, kind]) =>
				new InputRule({
					find: new RegExp(
						'^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$',
					),
					handler: ({ state, range }) => {
						const node = state.selection.$from.parent
						if (
							node.type.name !== 'workspaceText' ||
							node.attrs.kind !== 'paragraph'
						)
							return null
						state.tr
							.delete(range.from, range.to)
							.setNodeMarkup(state.selection.$from.before(), undefined, {
								...node.attrs,
								kind,
							})
					},
				}),
		)
	},
})
const WorkspaceFile = Node.create({
	name: 'workspaceFile',
	group: 'block',
	atom: true,
	draggable: true,
	addAttributes() {
		return {
			id: { default: null },
			fileId: { default: null },
			workbookRange: { default: null },
			workbookFilterView: { default: null },
			sourceBlockId: { default: null },
		}
	},
	parseHTML() {
		return [{ tag: 'div[data-workspace-file]' }]
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', { 'data-workspace-file': '', ...HTMLAttributes }]
	},
	addNodeView() {
		return ReactNodeViewRenderer(WorkspaceBlockView)
	},
})
const WorkspaceContents = Node.create({
	name: 'workspaceContents',
	group: workspaceContentsNode.group,
	atom: true,
	draggable: true,
	addAttributes() {
		return workspaceContentsNode.attrs
	},
	parseHTML() {
		return [{ tag: 'div[data-workspace-contents]' }]
	},
	renderHTML({ HTMLAttributes }) {
		return ['div', { 'data-workspace-contents': '', ...HTMLAttributes }]
	},
	addNodeView() {
		return ReactNodeViewRenderer(WorkspaceBlockView)
	},
})
const WorkspaceTable = Node.create({
	name: 'table',
	group: 'block',
	content: 'table_row+',
	isolating: true,
	addAttributes: () => ({ id: { default: null } }),
	parseHTML: () => [{ tag: 'table' }],
	renderHTML: ({ HTMLAttributes }) => ['table', HTMLAttributes, ['tbody', 0]],
	addNodeView() {
		return ReactNodeViewRenderer(WorkspaceBlockView, {
			contentDOMElementTag: 'tbody',
		})
	},
})
const StableBlockIds = Extension.create({
	name: 'stableWorkspaceBlockIds',
	addProseMirrorPlugins() {
		return [stableBlockIdsPlugin()]
	},
})
const WorkspaceBlockMovement = Extension.create({
	name: 'workspaceBlockMovement',
	addKeyboardShortcuts() {
		const run = (direction: -1 | 1) => () =>
			this.editor.isEditable &&
			moveSelectedBlocks(direction)(
				this.editor.state,
				this.editor.view.dispatch,
			)
		return {
			'Alt-Shift-ArrowUp': run(-1),
			'Alt-Shift-ArrowDown': run(1),
		}
	},
})

const documentExtensions = [
	StarterKit.configure({
		paragraph: false,
		heading: false,
		blockquote: false,
		bulletList: false,
		orderedList: false,
		listItem: false,
		listKeymap: false,
		codeBlock: false,
		link: {
			autolink: false,
			linkOnPaste: false,
			openOnClick: 'whenNotEditable',
			isAllowedUri: isPageLink,
			HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
		},
		horizontalRule: false,
		trailingNode: false,
	}),
	WorkspaceText,
	WorkspaceFile,
	WorkspaceContents,
	LegacyWorkspaceTable.extend({
		addNodeView() {
			return ReactNodeViewRenderer(WorkspaceBlockView, {
				contentDOMElementTag: 'tbody',
			})
		},
	}),
	...workspaceTableParts,
	WorkspaceTables,
	...workspaceTableExtensions(WorkspaceTable),
	StableBlockIds,
	WorkspacePageFindExtension,
]
const listCounters = Array.from(
	{ length: maxPageListDepth + 1 },
	(_, index) => 'page-list-' + index,
)
const resetListCounters = listCounters.map((name) => name + ' 0')
const pageColumn = {
	maxWidth: workspaceProse.width,
	marginInline: 'auto',
	position: 'relative',
} as const
const tableBreakoutMargin = 'calc((100% - 100cqi) / 2)'
const commentMarkerWidth = 23
const commentMarkerGutter = commentMarkerWidth + 4
const documentCss: import('@emotion/react').CSSObject = {
	...workspaceProse.body,
	containerType: 'inline-size',
	minWidth: 0,
	'& a': {
		color: colors.primary,
		textDecoration: 'underline',
		textUnderlineOffset: 3,
	},
	'& .block-table-actions': {
		display: 'flex',
		flexWrap: 'wrap',
		gap: spacing.xs,
	},
	'& .workspace-table-scroll': { overflowX: 'auto', maxWidth: '100%' },
	'& .workspace-table-scroll table': {
		borderCollapse: 'collapse',
		width: 'max-content',
		minWidth: 'min(100%, 15rem)',
	},
	'& .workspace-table-scroll th, & .workspace-table-scroll td': {
		position: 'relative',
		border: `1px solid ${colors.border}`,
		padding: `calc(${spacing.xs} * 5 / 4) calc(${spacing.xs} * 9 / 4)`,
		minWidth: '6rem',
		verticalAlign: 'top',
	},
	'& .workspace-table-scroll th': {
		background: colors.borderSubtle,
		textAlign: 'start',
	},
	'& .workspace-table-scroll p': { margin: 0 },
	'& .workspace-table-scroll .selectedCell::after': {
		content: '""',
		position: 'absolute',
		inset: 0,
		pointerEvents: 'none',
		background: colors.primarySoft,
	},
	'& .page-find-match': {
		background: `color-mix(in srgb, ${colors.primary} 23%, transparent)`,
	},
	'& .page-find-current': {
		background: `color-mix(in srgb, ${colors.primary} 48%, transparent)`,
	},
	'& .collaboration-carets__caret': {
		borderLeft: '2px solid',
		position: 'relative',
		marginInline: '-1px',
		'&::before': {
			content: '""',
			position: 'absolute',
			inset: '0 -3px',
		},
	},
	'& .collaboration-carets__selection': { opacity: 0.25 },
	'& .workspace-block[hidden]': { display: 'none' },
	'& .workspace-block': {
		position: 'relative' as const,
		...workspaceProse.block,
	},
	'& .workspace-block[data-kind="table"]': {
		marginInline: tableBreakoutMargin,
		[`@container (width > ${workspaceProse.width}px)`]: {
			'& > .block-gutter': { insetInlineStart: -24, flexDirection: 'column' },
		},
		'&:has(.workspace-comment-marker)': {
			paddingInlineEnd: commentMarkerGutter,
		},
		'& .workspace-comment-marker': { insetInlineEnd: 0 },
	},
	'& .block-row': {
		display: 'flex',
		alignItems: 'baseline',
		gap: spacing.sm,
		minWidth: 0,
	},
	'& .block-text': {
		font: 'inherit',
		color: 'inherit',
		lineHeight: workspaceProse.body.lineHeight,
		width: '100%',
		minWidth: 0,
		...workspaceProse.text,
		whiteSpace: 'pre-wrap' as const,
		overflowWrap: 'anywhere' as const,
	},
	'& [data-kind="heading"] .block-text': workspaceProse.heading,
	'& [data-kind="quote"] .block-text': workspaceProse.quote,
	'& [data-kind="callout"] .block-row': {
		background: colors.primarySoft,
		borderInlineStart: '3px solid ' + colors.primary,
		borderRadius: 6,
		padding: `calc(${spacing.xs} * 6 / 4) calc(${spacing.xs} * 10 / 4)`,
	},
	'& [data-kind="code"] .block-text': workspaceProse.code,
	'& .block-gutter': {
		position: 'absolute' as const,
		insetInlineStart: -49,
		top: 0,
		display: 'flex',
		gap: 1,
		opacity: 0,
		userSelect: 'none' as const,
	},
	'& [data-kind="heading"] > .block-gutter': { top: 13 },
	'& .workspace-block:hover > .block-gutter, & .workspace-block:focus-within > .block-gutter':
		{ opacity: 1 },
	'& .block-gutter button': { width: 23, height: 26 },
	counterReset: listCounters.join(' '),
	'& .tiptap': { outline: 'none', counterReset: listCounters.join(' ') },
	'& .workspace-block:not([data-list-depth])': {
		counterSet: resetListCounters.join(' '),
	},
	...Object.fromEntries(
		listCounters.map((counter, depth) => [
			'& .workspace-block[data-list-depth="' + depth + '"]',
			{
				marginInlineStart: depth
					? `min(${depth * 24}px, ${depth * 4}%)`
					: undefined,
				counterSet: resetListCounters.slice(depth).join(' '),
				'&:is([data-kind="ordered"], [data-kind="numbered"])': {
					counterIncrement: counter,
					counterSet: resetListCounters.slice(depth + 1).join(' ') || 'none',
				},
				'& .block-number::before': { content: 'counter(' + counter + ') "."' },
			},
		]),
	),
	'& .block-bullet, & .block-number': { userSelect: 'none' as const },
	'& input[type="checkbox"]': { accentColor: colors.primary, flexShrink: 0 },
	'& .workspace-comment-anchor': {
		background: '#c4922330',
		boxShadow: 'inset 0 -1px #c4922380',
		cursor: 'pointer',
	},
	'& .workspace-comment-active': {
		background: '#c492234d',
		boxShadow: 'inset 0 -2px #c49223b0',
	},
	'& .workspace-comment-marker': {
		position: 'absolute',
		insetInlineEnd: -commentMarkerGutter,
		top: 3,
		width: commentMarkerWidth,
		height: 22,
		display: 'grid',
		placeItems: 'center',
		border: `1px solid ${colors.border}`,
		borderRadius: '5px 5px 5px 1px',
		background: colors.surface,
		color: '#bd8b27',
		fontSize: 10,
		cursor: 'pointer',
		zIndex: 2,
		'&:hover': { background: '#c4922330' },
		'&:focus-visible': { outline: `2px solid ${colors.primary}` },
	},
	'& .ProseMirror-selectednode': {
		outline: `1px solid ${colors.primary}`,
		borderRadius: 4,
	},
	'@media (hover: none)': { '& .block-gutter': { opacity: 1 } },
	'@media (max-width:760px)': {
		paddingInlineStart: spacing.xl,
		'& .block-gutter': { insetInlineStart: -30, gap: 0 },
		'& .block-gutter button': { width: 15 },
	},
}
