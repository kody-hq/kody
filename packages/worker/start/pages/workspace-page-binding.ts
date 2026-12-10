import { Fragment, type Mark, type Node, type Schema } from '@tiptap/pm/model'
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
	type ProsemirrorMapping,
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

type MappedType = Parameters<ProsemirrorMapping['delete']>[0]
type RankedPage = ReturnType<typeof rankedPage>

function rankedPage(
	document: Y.Doc,
	stored: Node,
	visible: Node,
	mapping: ProsemirrorMapping,
) {
	const fragment = document.getXmlFragment('default')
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

export function readRankedPage(document: Y.Doc, schema: Schema) {
	const fragment = document.getXmlFragment('default')
	const { doc: stored, mapping } = initProseMirrorDoc(fragment, schema)
	const visible = projectPageBlockOrder(
		stored,
		document.getMap<number>('page-block-ranks'),
	)
	return rankedPage(document, stored, visible, mapping)
}

// Matches the overlapping-mark suffix y-prosemirror adds to attribute names.
const hashedMarkName = /(.*)(--[a-zA-Z0-9+/=]{8})$/

/** The Yjs binding's repair: the creator folds a following text into this one. */
function mergeNextText(text: Y.XmlText) {
	const content = text._item?.right?.content
	const next = content instanceof Y.ContentType ? content.type : null
	if (!(next instanceof Y.Text)) return
	const item = next._item
	const doc = next.doc
	if (!item || !doc || item.deleted || item.id.client !== doc.clientID) return
	text.applyDelta([{ retain: text.length }, ...next.toDelta()])
	doc.transact((transaction) => item.delete(transaction))
}

/**
 * Keeps one projection of the shared Page and reprojects only the blocks a Yjs
 * transaction touched, so typing and remote edits cost one block, not the Page.
 */
function rankedPageReader(document: Y.Doc, schema: Schema) {
	const fragment = document.getXmlFragment('default')
	const ranks = document.getMap<number>('page-block-ranks')
	let mapping: ProsemirrorMapping = new Map()
	let page: RankedPage | undefined
	let blocks = new Map<Node, Y.XmlElement>()
	let writing = false
	let reading = false

	function project(element: Y.XmlElement): Node {
		const cached = mapping.get(element)
		if (cached && !Array.isArray(cached)) return cached
		const children: Array<Node> = []
		for (const child of element.toArray()) {
			if (child instanceof Y.XmlElement) children.push(project(child))
			else if (child instanceof Y.XmlText) {
				mergeNextText(child)
				for (const { insert, attributes } of child.toDelta() as Array<{
					insert: unknown
					attributes?: Record<string, Record<string, unknown>>
				}>) {
					if (typeof insert !== 'string')
						throw new Error('Unsupported shared text.')
					const marks: Array<Mark> = []
					for (const name in attributes)
						marks.push(
							schema.mark(
								hashedMarkName.exec(name)?.[1] ?? name,
								attributes[name],
							),
						)
					children.push(schema.text(insert, marks))
				}
			}
		}
		const node = schema.node(
			element.nodeName,
			element.getAttributes(),
			children,
		)
		mapping.set(element, node)
		return node
	}

	function readStored() {
		const elements = fragment.toArray()
		try {
			const children = elements.map((element) => {
				if (!(element instanceof Y.XmlElement))
					throw new Error('Invalid shared page structure.')
				return project(element)
			})
			const previous = page?.stored
			blocks = new Map(
				children.map((node, index) => [node, elements[index] as Y.XmlElement]),
			)
			return previous &&
				previous.childCount === children.length &&
				children.every((node, index) => previous.child(index) === node)
				? previous
				: schema.topNodeType.create(null, Fragment.fromArray(children))
		} catch {
			// The library projection repairs or removes content the schema rejects.
			const initial = initProseMirrorDoc(fragment, schema)
			mapping = initial.mapping
			blocks = new Map()
			initial.doc.forEach((node, _offset, index) => {
				const element = fragment.get(index)
				if (element instanceof Y.XmlElement) blocks.set(node, element)
			})
			return initial.doc
		}
	}

	/** Drop a changed type and its ancestors; true when it lies in the Page. */
	function forget(type: MappedType) {
		for (let current: MappedType | null = type; current;) {
			mapping.delete(current)
			if (current === fragment) return true
			const parent: unknown = current._item?.parent
			current = parent instanceof Y.AbstractType ? (parent as MappedType) : null
		}
		return false
	}

	function invalidate(transaction: Y.Transaction) {
		let changed = false
		Y.iterateDeletedStructs(transaction, transaction.deleteSet, (struct) => {
			if (struct instanceof Y.Item && struct.content instanceof Y.ContentType)
				mapping.delete(struct.content.type as unknown as MappedType)
		})
		for (const key of transaction.changed.keys()) {
			const type = key as unknown as MappedType
			if (type === (ranks as unknown)) changed = true
			// This reader's own writes already paired each Y type with its node.
			else if (writing)
				changed ||= type === fragment || Y.isParentOf(fragment, type._item)
			else changed = forget(type) || changed
		}
		if (changed) page = undefined
	}
	document.on('beforeObserverCalls', invalidate)

	return {
		schema,
		/** Null while a repair made by this read is itself being observed. */
		read(): RankedPage | null {
			if (page) return page
			if (reading) return null
			reading = true
			try {
				const stored = readStored()
				page = rankedPage(
					document,
					stored,
					projectPageBlockOrder(stored, ranks),
					mapping,
				)
				return page
			} finally {
				reading = false
			}
		},
		/** Write an editor document already arranged in storage order. */
		write(storage: Node, origin: unknown) {
			writing = true
			try {
				writePageStorageDocument(document, storage, origin, mapping)
			} catch (error) {
				// A partial write leaves pairs this reader cannot trust; reproject all.
				mapping = new Map()
				page = undefined
				throw error
			} finally {
				writing = false
			}
		},
		/** Reuse editor nodes equal to projected ones so later diffs stay by identity. */
		adopt(pairs: ReadonlyArray<readonly [projected: Node, editor: Node]>) {
			for (const [projected, editor] of pairs) {
				const element = blocks.get(projected)
				if (element && mapping.get(element) === projected) {
					mapping.set(element, editor)
					page = undefined
				}
			}
		},
		destroy() {
			document.off('beforeObserverCalls', invalidate)
		},
	}
}

type RankedPageReader = ReturnType<typeof rankedPageReader>
type RankedPageBinding = {
	document: Y.Doc
	undo?: Y.UndoManager
	reader?: RankedPageReader
}
const localTextOrigin = Symbol('Page typing')
const blockMoveOrigin = Symbol('Page block move')
export const rankedPageBindingKey = new PluginKey<RankedPageBinding>(
	'rankedPageBinding',
)

/** The Page as the editor shows it, shared by every reader of this state's document. */
export function rankedPageOf(state: EditorState) {
	const binding = rankedPageBindingKey.getState(state)
	if (!binding) return undefined
	return binding.reader?.schema === state.schema
		? binding.reader.read()
		: readRankedPage(binding.document, state.schema)
}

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

/** Compare top-level blocks, by identity first, and adopt equal editor nodes. */
function changedBlocks(current: Node, next: Node, reader: RankedPageReader) {
	const adopted: Array<readonly [Node, Node]> = []
	const same = (index: number, nextIndex: number) => {
		const block = current.child(index)
		const projected = next.child(nextIndex)
		if (block === projected) return true
		if (!block.eq(projected)) return false
		adopted.push([projected, block])
		return true
	}
	let start = 0
	let from = 0
	while (
		start < current.childCount &&
		start < next.childCount &&
		same(start, start)
	)
		from += current.child(start++).nodeSize
	let end = current.childCount
	let nextEnd = next.childCount
	let to = current.content.size
	while (end > start && nextEnd > start && same(end - 1, nextEnd - 1)) {
		to -= current.child(--end).nodeSize
		nextEnd--
	}
	reader.adopt(adopted)
	if (start === end && start === nextEnd) return null
	const content: Array<Node> = []
	for (let index = start; index < nextEnd; index++)
		content.push(next.child(index))
	return { from, to, content: Fragment.fromArray(content) }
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
			const reader = rankedPageReader(document, view.state.schema)
			binding.reader = reader
			const undo = new Y.UndoManager([fragment, ranks], {
				trackedOrigins: new Set([localTextOrigin, blockMoveOrigin]),
			})
			binding.undo = undo
			let rendering = false
			let selection:
				| { anchor: Y.RelativePosition | null; head: Y.RelativePosition | null }
				| undefined
			function remember(transaction: Y.Transaction) {
				if (transaction.origin === localTextOrigin) return
				const page = reader.read()
				if (!page || !view.state.doc.eq(page.visible)) return
				selection = {
					anchor: page.encode(view.state.selection.anchor),
					head: page.encode(view.state.selection.head),
				}
			}
			function render() {
				if (view.isDestroyed) return
				const page = reader.read()
				if (!page) return
				const change = changedBlocks(view.state.doc, page.visible, reader)
				if (!change) return
				let transaction = view.state.tr.replaceWith(
					change.from,
					change.to,
					change.content,
				)
				// Schema fitting can reshape a partial replace; the Page must match exactly.
				if (!transaction.doc.eq(page.visible))
					transaction = view.state.tr.replaceWith(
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
					const page =
						reader.read() ?? readRankedPage(document, next.state.schema)
					reader.write(
						pageDocumentInStorageOrder(page.stored, next.state.doc),
						localTextOrigin,
					)
				},
				destroy() {
					document.off('beforeTransaction', remember)
					document.off('afterTransaction', changed)
					reader.destroy()
					undo.destroy()
					delete binding.undo
					delete binding.reader
				},
			}
		},
	})
}
