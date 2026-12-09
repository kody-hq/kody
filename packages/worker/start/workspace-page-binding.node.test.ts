import { Schema } from '@tiptap/pm/model'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { expect, it } from 'vitest'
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
