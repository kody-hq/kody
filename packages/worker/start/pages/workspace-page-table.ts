import { Extension, Node } from '@tiptap/core'
import type { NodeSpec, TagParseRule } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { goToNextCell, tableEditing } from '@tiptap/pm/tables'
import {
	pageTableNodes,
	workspaceTableNodes,
} from '#universal/workspace-page-document.ts'

export function workspaceTableExtensions(
	table: ReturnType<typeof Node.create>,
) {
	return [
		table,
		...Object.entries(pageTableNodes).flatMap(
			([name, spec]: [string, NodeSpec]) =>
				name === 'table'
					? []
					: [
							Node.create({
								name,
								content: spec.content,
								isolating: spec.isolating,
								addAttributes() {
									const parser = (
										spec.parseDOM?.[0] as TagParseRule | undefined
									)?.getAttrs
									return Object.fromEntries(
										Object.entries(spec.attrs ?? {}).map(([key, attribute]) => [
											key,
											{
												...attribute,
												rendered: false,
												parseHTML: (element: HTMLElement) => {
													const attrs = parser?.(element)
													const value = attrs ? attrs[key] : attribute.default
													if (key === 'colspan' || key === 'rowspan')
														return Number.isInteger(value) &&
															value >= 1 &&
															value <= 250
															? value
															: 1
													return value
												},
											},
										]),
									)
								},
								parseHTML() {
									return spec.parseDOM ?? []
								},
								renderHTML({ node }) {
									return spec.toDOM?.(node) ?? ['p', 0]
								},
							}),
						],
		),
		Extension.create({
			name: 'workspaceTableEditing',
			extendNodeSchema(node) {
				const spec: NodeSpec | undefined =
					pageTableNodes[node.name as keyof typeof pageTableNodes] ??
					workspaceTableNodes[node.name as keyof typeof workspaceTableNodes]
				return spec?.tableRole ? { tableRole: spec.tableRole } : {}
			},
			addProseMirrorPlugins() {
				return [
					new Plugin({
						filterTransaction(transaction) {
							if (!transaction.docChanged) return true
							let withinLimits = true
							transaction.doc.forEach((node) => {
								if (node.type.name !== 'table') return
								if (node.childCount > 250) withinLimits = false
								node.forEach((row) => {
									let columns = 0
									row.forEach((cell) => {
										columns += cell.attrs.colspan
									})
									if (columns > 250) withinLimits = false
								})
							})
							return withinLimits
						},
					}),
					tableEditing(),
				]
			},
			addKeyboardShortcuts() {
				const goToCell = (direction: 1 | -1) =>
					goToNextCell(direction)(this.editor.state, this.editor.view.dispatch)
				return { Tab: () => goToCell(1), 'Shift-Tab': () => goToCell(-1) }
			},
		}),
	]
}
