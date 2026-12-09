import { Plugin, TextSelection, type Command } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { Mapping } from '@tiptap/pm/transform'
import { fileIdSchema } from '#universal/files.ts'
import type { JSONContent } from '@tiptap/core'
import { pageBlocksToDocument } from '#universal/workspace-page-document.ts'
export { pageDocumentToBlocks as documentToBlocks } from '#universal/workspace-page-document.ts'
import type { PageBlock } from '#universal/workspace-page.ts'

export function blocksToDocument(blocks: Array<PageBlock>): JSONContent {
	return pageBlocksToDocument(
		blocks.length
			? blocks
			: [{ id: crypto.randomUUID(), kind: 'paragraph', text: '' }],
	)
}

export function stableBlockIdsPlugin() {
	return new Plugin({
		filterTransaction: (tr) => tr.doc.childCount <= 250,
		appendTransaction: (transactions, old, state) => {
			if (!transactions.some((tr) => tr.docChanged)) return null
			const mapping = new Mapping()
			for (const transaction of transactions)
				mapping.appendMapping(transaction.mapping)
			const original = new Map<string, number>()
			old.doc.forEach((node, pos) => original.set(node.attrs.id, pos))
			const groups = new Map<string, Array<number>>()
			state.doc.forEach((node, pos) =>
				groups.set(node.attrs.id, [...(groups.get(node.attrs.id) ?? []), pos]),
			)
			const tr = state.tr
			for (const [id, positions] of groups) {
				const oldPos = original.get(id)
				const mapped =
					oldPos === undefined ? undefined : mapping.mapResult(oldPos, 1)
				const keep = fileIdSchema.safeParse(id).success
					? mapped && !mapped.deleted && positions.includes(mapped.pos)
						? mapped.pos
						: positions[0]
					: undefined
				for (const pos of positions)
					if (pos !== keep)
						tr.setNodeMarkup(pos, undefined, {
							...tr.doc.nodeAt(pos)!.attrs,
							id: crypto.randomUUID(),
						})
			}
			return tr.docChanged ? tr : null
		},
	})
}

export function moveSelectedBlocks(direction: -1 | 1): Command {
	return (state, dispatch) => {
		const { doc, selection, tr } = state
		if (!(selection instanceof TextSelection)) return false
		const { $from, $to, anchor, head } = selection
		if (!$from.depth || !$to.depth) return false
		const start = $from.before(1)
		const end = $to.after(1)
		const neighbor =
			direction < 0 ? doc.childBefore(start) : doc.childAfter(end)
		if (!neighbor.node) return false
		if (!dispatch) return true

		// Leave the selected range in place and move the neighboring block around it.
		const size = neighbor.node.nodeSize
		tr.delete(neighbor.offset, neighbor.offset + size)
		tr.insert(direction < 0 ? end - size : start, neighbor.node)
		const delta = direction * size
		tr.setSelection(TextSelection.create(tr.doc, anchor + delta, head + delta))
		dispatch(closeHistory(tr).scrollIntoView())
		return true
	}
}
