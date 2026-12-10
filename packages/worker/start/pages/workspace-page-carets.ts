import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { mountPageCaretLabels } from './workspace-page-caret-labels.ts'
import { pageEditorPositions } from './workspace-page-positions.ts'

export function rankedPageCarets(awareness: Awareness) {
	const labels = new WeakMap<HTMLElement, { label: HTMLElement; id: number }>()
	return new Plugin({
		props: {
			decorations(state) {
				const positions = pageEditorPositions(state)
				if (!positions) return null
				const decorations: Array<Decoration> = []
				for (const [id, { user, cursor }] of awareness.getStates()) {
					if (id === awareness.clientID || !user || !cursor) continue
					let head: number | null
					let anchor: number | null
					try {
						head = positions.decode(JSON.stringify(cursor.head))
						anchor = positions.decode(JSON.stringify(cursor.anchor))
					} catch {
						continue
					}
					if (head === null || anchor === null) continue
					decorations.push(
						Decoration.widget(
							head,
							() => {
								const caret = CollaborationCaret.options.render(user)
								const label = caret.querySelector<HTMLElement>(
									'.collaboration-carets__label',
								)
								if (label) {
									label.remove()
									labels.set(caret, { label, id })
									caret.tabIndex = 0
									caret.setAttribute('aria-label', label.textContent ?? '')
								}
								if (typeof user.sessionId === 'string')
									caret.dataset.presenceSession = user.sessionId
								return caret
							},
							{
								key: JSON.stringify([id, user.name, user.color]),
								side: 10,
								ignoreSelection: true,
								stopEvent: (event) => event.type === 'keydown',
							},
						),
					)
					if (anchor !== head)
						decorations.push(
							Decoration.inline(
								Math.min(anchor, head),
								Math.max(anchor, head),
								CollaborationCaret.options.selectionRender(user),
							),
						)
				}
				return DecorationSet.create(state.doc, decorations)
			},
		},
		view(view) {
			const cursors = new Map<number, { key: string; time: number }>()
			const win = view.dom.ownerDocument.defaultView!
			const overlay = mountPageCaretLabels(view.dom, labels, cursors)
			let editVersion = 0
			const pageTypes = new Set<unknown>([
				awareness.doc.getXmlFragment('default'),
				awareness.doc.getMap<number>('page-block-ranks'),
			])
			function edited(transaction: Y.Transaction) {
				if (
					transaction.local &&
					[...transaction.changedParentTypes.keys()].some((type) =>
						pageTypes.has(type),
					)
				) {
					editVersion++
					queueMicrotask(publish)
				}
			}
			function updateActivity(id: number) {
				if (id === awareness.clientID) return
				const cursor = awareness.getStates().get(id)?.cursor
				if (!cursor) {
					cursors.delete(id)
					return
				}
				const key = JSON.stringify([cursor.anchor, cursor.head])
				if (cursors.get(id)?.key !== key)
					cursors.set(id, { key, time: win.performance.now() })
			}
			function publish() {
				if (view.isDestroyed) return
				const positions = view.hasFocus() && pageEditorPositions(view.state)
				const anchor = positions
					? positions.encode(view.state.selection.anchor)
					: null
				const head = positions
					? positions.encode(view.state.selection.head)
					: null
				const cursor = awareness.getLocalState()?.cursor
				if (!anchor || !head) {
					if (cursor) awareness.setLocalStateField('cursor', null)
					return
				}
				const next = {
					anchor: Y.createRelativePositionFromJSON(JSON.parse(anchor)),
					head: {
						...Y.createRelativePositionFromJSON(JSON.parse(head)),
						editVersion,
					},
				}
				if (
					cursor &&
					cursor.head.editVersion === editVersion &&
					Y.compareRelativePositions(cursor.anchor, next.anchor) &&
					Y.compareRelativePositions(cursor.head, next.head)
				)
					return
				awareness.setLocalStateField('cursor', next)
			}
			function refresh({
				added,
				updated,
				removed,
			}: {
				added: Array<number>
				updated: Array<number>
				removed: Array<number>
			}) {
				const ids = [...added, ...updated, ...removed].filter(
					(id) => id !== awareness.clientID,
				)
				if (!ids.length) return
				for (const id of ids) updateActivity(id)
				if (!view.isDestroyed)
					view.dispatch(view.state.tr.setMeta('addToHistory', false))
			}
			for (const id of awareness.getStates().keys()) updateActivity(id)
			awareness.on('change', refresh)
			awareness.doc.on('afterTransaction', edited)
			view.dom.addEventListener('focusin', publish)
			view.dom.addEventListener('focusout', publish)
			return {
				update() {
					publish()
					overlay.update()
				},
				destroy() {
					overlay.destroy()
					awareness.off('change', refresh)
					awareness.doc.off('afterTransaction', edited)
					view.dom.removeEventListener('focusin', publish)
					view.dom.removeEventListener('focusout', publish)
					if (awareness.getLocalState()?.cursor)
						awareness.setLocalStateField('cursor', null)
				},
			}
		},
	})
}
