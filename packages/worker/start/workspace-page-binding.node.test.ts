import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import {
	createCollaborativeDocument,
	initializePageBlockRanks,
	replaceCollaborativeContent,
} from '#universal/collaborative-document.ts'
import {
	workspacePageMediaType,
	writeWorkspacePage,
} from '#universal/workspace-page.ts'
import {
	rankedPageBinding,
	rankedPageBindingKey,
	readRankedPage,
	movePageBlocksInEditor,
} from './pages/workspace-page-binding.ts'
import { pageEditorPositions } from './pages/workspace-page-positions.ts'

it('renders a rank move, preserves selection and comments, then edits the moved text', () => {
	const first = '00000000-0000-4000-8000-000000000001'
	const second = '00000000-0000-4000-8000-000000000002'
	const document = createCollaborativeDocument(
		writeWorkspacePage([
			{ id: first, kind: 'paragraph', text: 'First' },
			{ id: second, kind: 'paragraph', text: 'Second' },
		]),
		workspacePageMediaType,
	)
	initializePageBlockRanks(document)
	const schema = new Schema({
		nodes: {
			doc: { content: 'workspaceText+' },
			workspaceText: {
				content: 'text*',
				attrs: { id: { default: null }, kind: { default: 'paragraph' } },
			},
			text: {},
		},
	})
	const page = readRankedPage(document, schema)
	const binding = rankedPageBinding(document)
	const start = page.visible.firstChild!.nodeSize + 1
	const view = {
		state: EditorState.create({
			doc: page.visible,
			selection: TextSelection.create(page.visible, start, start + 6),
			plugins: [binding],
		}),
		isDestroyed: false,
		dispatch(transaction: Transaction) {
			this.state = this.state.apply(transaction)
		},
	}
	const lifecycle = binding.spec.view!(view as unknown as EditorView)
	try {
		const anchor = pageEditorPositions(view.state)!.encode(start)!
		expect(movePageBlocksInEditor(view.state, [second], first)).toBe(true)
		expect(view.state.doc.firstChild?.textContent).toBe('Second')
		expect(view.state.selection.from).toBe(1)
		expect(view.state.selection.to).toBe(7)
		expect(pageEditorPositions(view.state)!.decode(anchor)).toBe(1)

		const previous = view.state
		view.dispatch(view.state.tr.insertText('!', 7))
		lifecycle.update!(view as unknown as EditorView, previous)
		const edited = readRankedPage(document, schema)
		expect(edited.visible.firstChild?.textContent).toBe('Second!')
		expect(edited.stored.lastChild?.textContent).toBe('Second!')
		replaceCollaborativeContent(
			document,
			workspacePageMediaType,
			writeWorkspacePage([
				{ id: second, kind: 'paragraph', text: 'Second!' },
				{ id: first, kind: 'paragraph', text: 'First edited remotely' },
			]),
		)
		const undo = rankedPageBindingKey.getState(view.state)!.undo!
		undo.undo()
		expect(view.state.doc.firstChild?.textContent).toBe('Second')
		undo.undo()
		expect(view.state.doc.firstChild?.textContent).toBe('First edited remotely')
		undo.redo()
		expect(view.state.doc.firstChild?.textContent).toBe('Second')
		expect(view.state.doc.lastChild?.textContent).toBe('First edited remotely')
	} finally {
		lifecycle.destroy?.()
		view.isDestroyed = true
		document.destroy()
	}
})

function mountLongPage(blockCount: number) {
	const ids = Array.from(
		{ length: blockCount },
		(_, index) =>
			`00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
	)
	const document = createCollaborativeDocument(
		writeWorkspacePage(
			ids.map((id, index) => ({
				id,
				kind: 'paragraph',
				text: `Block ${index}`,
			})),
		),
		workspacePageMediaType,
	)
	initializePageBlockRanks(document)
	const schema = new Schema({
		nodes: {
			doc: { content: 'workspaceText+' },
			workspaceText: {
				content: 'text*',
				attrs: { id: { default: null }, kind: { default: 'paragraph' } },
			},
			text: {},
		},
	})
	const binding = rankedPageBinding(document)
	let lifecycle: ReturnType<NonNullable<typeof binding.spec.view>>
	const view = {
		state: EditorState.create({ schema, plugins: [binding] }),
		isDestroyed: false,
		dispatch(transaction: Transaction) {
			const previous = this.state
			this.state = this.state.apply(transaction)
			lifecycle.update?.(view as unknown as EditorView, previous)
		},
	}
	lifecycle = binding.spec.view!(view as unknown as EditorView)
	return {
		ids,
		document,
		view,
		/** Run the binding's first render, which the plugin queues as a microtask. */
		mounted: () => Promise.resolve(),
		destroy() {
			lifecycle.destroy?.()
			view.isDestroyed = true
			document.destroy()
		},
	}
}

function changedBlocks(document: Y.Doc, change: () => void) {
	const fragment = document.getXmlFragment('default')
	const touched = new Set<unknown>()
	function record(events: Array<Y.YEvent<Y.AbstractType<unknown>>>) {
		for (const event of events) {
			let type: Y.AbstractType<unknown> | null = event.target
			while (type && type.parent !== fragment)
				type = type.parent as Y.AbstractType<unknown> | null
			touched.add(type ?? fragment)
		}
	}
	fragment.observeDeep(record)
	try {
		change()
	} finally {
		fragment.unobserveDeep(record)
	}
	return touched
}

it('writes one typed character to only the edited block of a long Page', async () => {
	const page = mountLongPage(200)
	try {
		await page.mounted()
		expect(page.view.state.doc.childCount).toBe(200)
		let position = 0
		for (let index = 0; index < 120; index++)
			position += page.view.state.doc.child(index).nodeSize
		const target = page.document.getXmlFragment('default').get(120)
		const reads = vi.spyOn(Y.XmlText.prototype, 'toDelta')
		const touched = changedBlocks(page.document, () =>
			page.view.dispatch(page.view.state.tr.insertText('!', position + 2)),
		)
		expect([...touched]).toEqual([target])
		// Reading or diffing every block's text would make typing cost the Page.
		expect(reads.mock.calls.length).toBeLessThan(10)
		reads.mockRestore()
		const touchedAgain = changedBlocks(page.document, () =>
			page.view.dispatch(page.view.state.tr.insertText('?', position + 3)),
		)
		expect([...touchedAgain]).toEqual([target])
		expect(
			readRankedPage(page.document, page.view.state.schema).visible.child(120)
				.textContent,
		).toBe('B!?lock 120')
	} finally {
		page.destroy()
	}
})

it('renders a remote keystroke without replacing untouched editor blocks', async () => {
	const page = mountLongPage(200)
	const remote = new Y.Doc()
	try {
		await page.mounted()
		Y.applyUpdate(remote, Y.encodeStateAsUpdate(page.document))
		const before = page.view.state.doc
		const selection = TextSelection.create(before, 3, 3)
		page.view.dispatch(page.view.state.tr.setSelection(selection))
		const text = (
			remote.getXmlFragment('default').get(150) as Y.XmlElement
		).get(0) as Y.XmlText
		const vector = Y.encodeStateVector(page.document)
		text.insert(0, 'Remote ')
		Y.applyUpdate(page.document, Y.encodeStateAsUpdate(remote, vector))
		const after = page.view.state.doc
		expect(after.child(150).textContent).toBe('Remote Block 150')
		for (let index = 0; index < 200; index++)
			if (index !== 150) expect(after.child(index)).toBe(before.child(index))
		expect(page.view.state.selection.head).toBe(3)
		expect(
			pageEditorPositions(page.view.state)!.decode(
				pageEditorPositions(page.view.state)!.encode(3)!,
			),
		).toBe(3)
	} finally {
		remote.destroy()
		page.destroy()
	}
})

it('keeps the shared Page equal to the editor across block inserts, deletes and remote edits', async () => {
	const page = mountLongPage(5)
	const remote = new Y.Doc()
	try {
		await page.mounted()
		const { schema } = page.view.state
		const added = schema.nodes.workspaceText!.create(
			{ id: '00000000-0000-4000-8000-0000000000aa' },
			schema.text('Added'),
		)
		const second = page.view.state.doc.child(0).nodeSize
		page.view.dispatch(page.view.state.tr.insert(second, added))
		const third = second + page.view.state.doc.child(1).nodeSize
		page.view.dispatch(
			page.view.state.tr.delete(
				third,
				third + page.view.state.doc.child(2).nodeSize,
			),
		)
		expect(
			readRankedPage(page.document, schema).visible.eq(page.view.state.doc),
		).toBe(true)

		Y.applyUpdate(remote, Y.encodeStateAsUpdate(page.document))
		const vector = Y.encodeStateVector(page.document)
		const fragment = remote.getXmlFragment('default')
		;(fragment.get(0) as Y.XmlElement).setAttribute('kind', 'heading')
		fragment.delete(fragment.length - 1, 1)
		Y.applyUpdate(page.document, Y.encodeStateAsUpdate(remote, vector))
		expect(page.view.state.doc.childCount).toBe(4)
		expect(page.view.state.doc.child(0).attrs.kind).toBe('heading')
		expect(page.view.state.doc.child(1).textContent).toBe('Added')

		page.view.dispatch(page.view.state.tr.insertText('!', 1))
		expect(
			readRankedPage(page.document, schema).visible.eq(page.view.state.doc),
		).toBe(true)
		expect(page.view.state.doc.child(0).textContent).toBe('!Block 0')
	} finally {
		remote.destroy()
		page.destroy()
	}
})
