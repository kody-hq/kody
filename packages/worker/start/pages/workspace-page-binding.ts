import type { Schema } from '@tiptap/pm/model'
import {
	Plugin,
	PluginKey,
	Selection,
	TextSelection,
	type EditorState,
} from '@tiptap/pm/state'
import {
	absolutePositionToRelativePosition,
	initProseMirrorDoc,
	relativePositionToAbsolutePosition,
} from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import {
	moveRankedPageBlocks,
	writePageStorageDocument,
} from '#universal/collaborative-document.ts'
import {
	mapPageBlockPosition,
	pageDocumentInStorageOrder,
	projectPageBlockOrder,
} from '#universal/workspace-page-document.ts'

export function readRankedPage(document: Y.Doc, schema: Schema) {
	const fragment = document.getXmlFragment('default')
	const { doc: stored, mapping } = initProseMirrorDoc(fragment, schema)
	const visible = projectPageBlockOrder(
		stored,
		document.getMap<number>('page-block-ranks'),
	)
	return {
		stored,
		visible,
		encode(position: number) {
			const offset = mapPageBlockPosition(visible, stored, position)
			return offset === null
				? null
				: absolutePositionToRelativePosition(offset, fragment, mapping)
		},
		decode(position: Y.RelativePosition) {
			const offset = relativePositionToAbsolutePosition(
				document,
				fragment,
				position,
				mapping,
			)
			return offset === null
				? null
				: mapPageBlockPosition(stored, visible, offset)
		},
	}
}

type RankedPageBinding = { document: Y.Doc; undo?: Y.UndoManager }
const localTextOrigin = Symbol('Page typing')
const blockMoveOrigin = Symbol('Page block move')
export const rankedPageBindingKey = new PluginKey<RankedPageBinding>(
	'rankedPageBinding',
)

export function movePageBlocksInEditor(
	state: EditorState,
	ids: ReadonlyArray<string>,
	before: string | null,
) {
	const binding = rankedPageBindingKey.getState(state)
	if (!binding?.undo) return false
	binding.undo.stopCapturing()
	moveRankedPageBlocks(binding.document, ids, before, blockMoveOrigin)
	binding.undo.stopCapturing()
	return true
}

export function rankedPageBinding(document: Y.Doc) {
	return new Plugin<RankedPageBinding>({
		key: rankedPageBindingKey,
		state: {
			init: () => ({ document }),
			apply: (_transaction, current) => current,
		},
		view(view) {
			const fragment = document.getXmlFragment('default')
			const ranks = document.getMap<number>('page-block-ranks')
			const watched = new Set<unknown>([fragment, ranks])
			const binding = rankedPageBindingKey.getState(view.state)!
			const undo = new Y.UndoManager([fragment, ranks], {
				trackedOrigins: new Set([localTextOrigin, blockMoveOrigin]),
			})
			binding.undo = undo
			let rendering = false
			let page = readRankedPage(document, view.state.schema)
			let selection:
				| { anchor: Y.RelativePosition | null; head: Y.RelativePosition | null }
				| undefined
			function remember(transaction: Y.Transaction) {
				if (
					transaction.origin === localTextOrigin ||
					!view.state.doc.eq(page.visible)
				)
					return
				selection = {
					anchor: page.encode(view.state.selection.anchor),
					head: page.encode(view.state.selection.head),
				}
			}
			function render() {
				if (view.isDestroyed) return
				page = readRankedPage(document, view.state.schema)
				if (view.state.doc.eq(page.visible)) return
				const transaction = view.state.tr.replaceWith(
					0,
					view.state.doc.content.size,
					page.visible.content,
				)
				const anchor = selection?.anchor ? page.decode(selection.anchor) : null
				const head = selection?.head ? page.decode(selection.head) : null
				if (anchor !== null && head !== null)
					transaction.setSelection(
						TextSelection.between(
							transaction.doc.resolve(anchor),
							transaction.doc.resolve(head),
						),
					)
				else
					transaction.setSelection(
						Selection.near(
							transaction.doc.resolve(
								Math.min(
									view.state.selection.head,
									transaction.doc.content.size,
								),
							),
						),
					)
				rendering = true
				try {
					view.dispatch(transaction.setMeta('addToHistory', false))
				} finally {
					rendering = false
				}
			}
			function changed(transaction: Y.Transaction) {
				if (
					transaction.origin !== localTextOrigin &&
					[...transaction.changedParentTypes.keys()].some((type) =>
						watched.has(type),
					)
				)
					render()
				selection = undefined
			}
			document.on('beforeTransaction', remember)
			document.on('afterTransaction', changed)
			queueMicrotask(render)
			return {
				update(next, previous) {
					if (rendering || next.state.doc.eq(previous.doc)) return
					writePageStorageDocument(
						document,
						pageDocumentInStorageOrder(page.stored, next.state.doc),
						localTextOrigin,
					)
					page = readRankedPage(document, next.state.schema)
				},
				destroy() {
					document.off('beforeTransaction', remember)
					document.off('afterTransaction', changed)
					undo.destroy()
					delete binding.undo
				},
			}
		},
	})
}
