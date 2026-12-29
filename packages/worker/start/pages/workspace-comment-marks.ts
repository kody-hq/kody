import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { pageEditorPositions } from './workspace-page-positions.ts'
import type {
	FileThread,
	CommentAnchor,
} from '#universal/file-collaboration.ts'

export function workspaceCommentMarks(
	current: () => {
		threads: Array<FileThread>
		select?: (thread: FileThread) => void
		activeThreadId?: string | null
		draftAnchor?: CommentAnchor
	},
) {
	let cached:
		| {
				doc: ProseMirrorNode
				source: object | undefined
				threads: Array<FileThread>
				activeThreadId: string | null | undefined
				draftAnchor: CommentAnchor | undefined
				set: DecorationSet
		  }
		| undefined
	function commentDecorations(
		doc: ProseMirrorNode,
		positions: ReturnType<typeof pageEditorPositions>,
		data: ReturnType<typeof current>,
	) {
		const marks: Array<Decoration> = []
		const threads = data.threads.filter(
			(thread) =>
				(!thread.resolvedAt || thread.id === data.activeThreadId) &&
				!thread.outdated &&
				thread.anchor.kind !== 'file',
		)
		const anchors = threads.map((thread) => ({
			anchor: thread.anchor,
			id: thread.id,
			active: thread.id === data.activeThreadId,
		}))
		if (data.draftAnchor && data.draftAnchor.kind !== 'file')
			anchors.push({ anchor: data.draftAnchor, id: '', active: true })
		// Index blocks once instead of scanning the Page for every discussion.
		const blocks = new Map<
			unknown,
			Array<{ node: ProseMirrorNode; offset: number }>
		>()
		doc.forEach((node, offset) => {
			const entries = blocks.get(node.attrs.id)
			if (entries) entries.push({ node, offset })
			else blocks.set(node.attrs.id, [{ node, offset }])
		})
		for (const entry of anchors) {
			const { anchor } = entry
			const attrs: Record<string, string> = {
				class: `workspace-comment-anchor${entry.active ? ' workspace-comment-active' : ''}`,
			}
			if (entry.id) attrs['data-comment-thread'] = entry.id
			else attrs['data-comment-draft'] = 'true'
			if (anchor.kind === 'block') {
				for (const { node, offset } of blocks.get(anchor.blockId) ?? [])
					marks.push(Decoration.node(offset, offset + node.nodeSize, attrs))
			} else if (anchor.kind === 'text' && positions) {
				try {
					const from = positions.decode(anchor.start)
					const to = positions.decode(anchor.end)
					if (from !== null && to !== null && from !== to)
						marks.push(
							Decoration.inline(Math.min(from, to), Math.max(from, to), attrs),
						)
				} catch {
					/* Deleted anchors remain available in the discussion rail. */
				}
			}
		}
		const byBlock = new Map<unknown, Array<FileThread>>()
		for (const thread of threads) {
			if (thread.anchor.kind !== 'block' && thread.anchor.kind !== 'text')
				continue
			const grouped = byBlock.get(thread.anchor.blockId)
			if (grouped) grouped.push(thread)
			else byBlock.set(thread.anchor.blockId, [thread])
		}
		doc.forEach((node, offset) => {
			const grouped = byBlock.get(node.attrs.id)
			if (!grouped) return
			marks.push(
				Decoration.widget(
					offset + node.nodeSize - 1,
					() => {
						const button = document.createElement('button')
						button.type = 'button'
						button.contentEditable = 'false'
						button.className = 'workspace-comment-marker'
						button.setAttribute(
							'aria-label',
							`Open ${grouped.length === 1 ? 'discussion' : `${grouped.length} discussions`} on this block`,
						)
						button.textContent = String(grouped.length)
						button.addEventListener('mousedown', (event) =>
							event.preventDefault(),
						)
						button.addEventListener('click', (event) => {
							event.stopPropagation()
							const data = current()
							data.select?.(
								data.threads.find(
									(thread) =>
										grouped.some((item) => item.id === thread.id) &&
										thread.id === data.activeThreadId,
								) ?? grouped[0]!,
							)
						})
						return button
					},
					{
						key: `comment-marker:${node.attrs.id}:${grouped.map((thread) => thread.id).join(',')}`,
						stopEvent: () => true,
					},
				),
			)
		})
		return DecorationSet.create(doc, marks)
	}
	return Extension.create({
		name: 'workspaceCommentMarks',
		addProseMirrorPlugins() {
			return [
				new Plugin({
					state: {
						init: () => null,
						// Carry the marks across each edit: see `decorations` for when
						// they are used instead of a fresh decode.
						apply(transaction) {
							if (transaction.docChanged && cached?.doc === transaction.before)
								cached = {
									...cached,
									doc: transaction.doc,
									set: cached.set.map(transaction.mapping, transaction.doc),
								}
							return null
						},
					},
					props: {
						decorations(state) {
							const positions = pageEditorPositions(state)
							const data = current()
							// A local edit reaches the shared Page only after the editor
							// draws it, so positions decoded now would be one edit behind
							// and the highlight would sit a character off its words.
							if (
								cached &&
								positions &&
								cached.doc === state.doc &&
								cached.threads === data.threads &&
								cached.activeThreadId === data.activeThreadId &&
								cached.draftAnchor === data.draftAnchor &&
								!positions.current(state.doc)
							)
								return cached.set
							// Selection-only updates reuse the marks; they depend on the
							// document, the shared positions and the discussions alone.
							if (
								cached &&
								positions?.source !== undefined &&
								cached.doc === state.doc &&
								cached.source === positions.source &&
								cached.threads === data.threads &&
								cached.activeThreadId === data.activeThreadId &&
								cached.draftAnchor === data.draftAnchor
							)
								return cached.set
							const set = commentDecorations(state.doc, positions, data)
							cached = {
								doc: state.doc,
								source: positions?.source,
								threads: data.threads,
								activeThreadId: data.activeThreadId,
								draftAnchor: data.draftAnchor,
								set,
							}
							return set
						},
						handleClick(_view, _pos, event) {
							const id =
								event.target instanceof Element
									? event.target
											.closest('[data-comment-thread]')
											?.getAttribute('data-comment-thread')
									: null
							const thread = current().threads.find(
								(thread) => thread.id === id,
							)
							if (thread) current().select?.(thread)
							return false
						},
					},
				}),
			]
		},
	})
}
