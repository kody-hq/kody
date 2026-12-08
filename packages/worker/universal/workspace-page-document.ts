import type { JSONContent } from '@tiptap/core'
import { Fragment, type Node } from '@tiptap/pm/model'
import { tableNodes } from '@tiptap/pm/tables'
import {
	isPageListKind,
	isPageLink,
	pageLinkBlockId,
	pageTextRuns,
	pageTextStyles,
	type PageBlock,
	type PageText,
	type PageTextMark,
} from './workspace-page.ts'

const tableSpecs = tableNodes({
	tableGroup: 'block',
	cellContent: 'table_paragraph+',
	cellAttributes: {},
})
export const pageTableNodes = {
	...tableSpecs,
	table: { ...tableSpecs.table, attrs: { id: { default: null } } },
	table_paragraph: {
		content: 'inline*',
		parseDOM: [
			{ tag: 'p', context: 'table_cell/|table_header/', priority: 100 },
		],
	},
}

function textToDocument(block: PageText): JSONContent[] {
	return pageTextRuns(block).flatMap(({ text, styles, href }) =>
		text.split('\n').flatMap((line, index) => [
			...(index ? [{ type: 'hardBreak' }] : []),
			...(line
				? [
						{
							type: 'text',
							text: line,
							...((styles.length || href) && {
								marks: [
									...styles.map((type) => ({ type })),
									...(href
										? [
												{
													type: 'link',
													attrs: {
														href,
														target: pageLinkBlockId(href) ? '_self' : '_blank',
													},
												},
											]
										: []),
								],
							}),
						},
					]
				: []),
		]),
	)
}

function blockToDocument(block: PageBlock): JSONContent {
	switch (block.kind) {
		case 'file':
			return {
				type: 'workspaceFile',
				attrs: {
					id: block.id,
					fileId: block.fileId,
					workbookRange: block.workbookRange ?? null,
					workbookFilterView: block.workbookFilterView ?? null,
					sourceBlockId: block.sourceBlockId ?? null,
				},
			}
		case 'toc':
			return { type: 'workspaceContents', attrs: { id: block.id } }
		case 'table':
			return {
				type: 'table',
				attrs: { id: block.id },
				content: block.rows.map((row) => ({
					type: 'table_row',
					content: row.map((cell) => ({
						type: cell.header ? 'table_header' : 'table_cell',
						attrs: { colspan: cell.colspan ?? 1, rowspan: cell.rowspan ?? 1 },
						content: cell.paragraphs.map((paragraph) => ({
							type: 'table_paragraph',
							content: textToDocument(paragraph),
						})),
					})),
				})),
			}
		default:
			return {
				type: 'workspaceText',
				attrs: {
					id: block.id,
					kind: block.kind,
					checked: block.checked ?? null,
					listDepth: block.listDepth ?? null,
				},
				content: textToDocument(block),
			}
	}
}

export function pageBlocksToDocument(blocks: PageBlock[]): JSONContent {
	return { type: 'doc', content: blocks.map(blockToDocument) }
}

function readTextMarks(node: Node): PageTextMark[] {
	const byStyle = new Map<PageTextMark['style'], PageTextMark[]>()
	const links: Array<PageTextMark & { style: 'link' }> = []
	node.forEach((child, offset) => {
		if (!child.isText) return
		const href = child.marks.find(({ type }) => type.name === 'link')?.attrs
			.href
		if (typeof href === 'string' && isPageLink(href)) {
			const previous = links.at(-1)
			if (previous?.href === href && previous.to === offset)
				previous.to += child.nodeSize
			else
				links.push({
					style: 'link',
					href,
					from: offset,
					to: offset + child.nodeSize,
				})
		}
		for (const style of pageTextStyles) {
			if (!child.marks.some(({ type }) => type.name === style)) continue
			const runs = byStyle.get(style) ?? []
			const previous = runs.at(-1)
			if (previous?.to === offset) previous.to += child.nodeSize
			else runs.push({ style, from: offset, to: offset + child.nodeSize })
			byStyle.set(style, runs)
		}
	})
	return [
		...pageTextStyles.flatMap((style) => byStyle.get(style) ?? []),
		...links,
	]
}

function readBlockText(node: Node): PageText {
	const marks = readTextMarks(node)
	return {
		text: node.textBetween(0, node.content.size, '\n', '\n'),
		...(marks.length && { marks }),
	}
}

function readTable(node: Node): Extract<PageBlock, { kind: 'table' }> {
	const rows: Extract<PageBlock, { kind: 'table' }>['rows'] = []
	node.forEach((row) => {
		const cells: (typeof rows)[number] = []
		row.forEach((cell) => {
			const paragraphs: PageText[] = []
			cell.forEach((paragraph) => paragraphs.push(readBlockText(paragraph)))
			cells.push({
				paragraphs,
				...(cell.type.name === 'table_header' && { header: true }),
				...(cell.attrs.colspan > 1 && { colspan: cell.attrs.colspan }),
				...(cell.attrs.rowspan > 1 && { rowspan: cell.attrs.rowspan }),
			})
		})
		rows.push(cells)
	})
	return { id: node.attrs.id, kind: 'table', rows }
}

export function projectPageBlockOrder(
	doc: Node,
	ranks: { get(id: string): number | undefined },
): Node {
	const children: Node[] = []
	const ranked: { node: Node; id: string; rank: number }[] = []
	const slots: number[] = []
	doc.forEach((node, _offset, index) => {
		children.push(node)
		const id = node.attrs.id
		if (typeof id !== 'string') return
		const rank = ranks.get(id)
		if (rank === undefined || !Number.isFinite(rank)) return
		ranked.push({ node, id, rank })
		slots.push(index)
	})
	if (ranked.length < 2) return doc
	// A block inserted by an offline peer keeps its slot until it has a rank.
	ranked.sort((left, right) => {
		if (left.rank !== right.rank) return left.rank - right.rank
		return left.id < right.id ? -1 : Number(left.id > right.id)
	})
	let changed = false
	for (const [index, { node }] of ranked.entries()) {
		const slot = slots[index]!
		changed ||= children[slot] !== node
		children[slot] = node
	}
	return changed ? doc.copy(Fragment.fromArray(children)) : doc
}

/** Translate a position inside a block between stored and displayed order. */
export function mapPageBlockPosition(
	source: Node,
	target: Node,
	position: number,
) {
	if (source === target) return position
	const resolved = source.resolve(position)
	if (!resolved.depth) return null
	const block = resolved.node(1)
	const offset = position - resolved.start(1)
	let mapped: number | null = null
	target.forEach((node, start) => {
		if (
			node.attrs.id === block.attrs.id &&
			node.type === block.type &&
			offset <= node.content.size
		)
			mapped = start + 1 + offset
	})
	return mapped
}

/** Keep retained nodes in storage order and leave new nodes in their slots. */
export function pageDocumentInStorageOrder(stored: Node, edited: Node): Node {
	const incoming = new Map<string, Node>()
	edited.forEach((node) => incoming.set(node.attrs.id, node))
	const retained: Node[] = []
	const retainedIds = new Set<string>()
	stored.forEach((node) => {
		const replacement = incoming.get(node.attrs.id)
		if (!replacement) return
		retained.push(replacement)
		retainedIds.add(node.attrs.id)
	})
	let index = 0
	const children: Node[] = []
	edited.forEach((node) => {
		children.push(retainedIds.has(node.attrs.id) ? retained[index++]! : node)
	})
	return edited.copy(Fragment.fromArray(children))
}

export function pageDocumentToBlocks(doc: Node): PageBlock[] {
	const blocks: PageBlock[] = []
	doc.forEach((node) => {
		if (node.type.name === 'workspaceFile') {
			blocks.push({
				id: node.attrs.id,
				kind: 'file',
				fileId: node.attrs.fileId,
				...(node.attrs.sourceBlockId && {
					sourceBlockId: node.attrs.sourceBlockId,
				}),
				...(node.attrs.workbookFilterView && {
					workbookFilterView: node.attrs.workbookFilterView,
				}),
				...(node.attrs.workbookRange && {
					workbookRange: node.attrs.workbookRange,
				}),
			})
			return
		}
		if (node.type.name === 'workspaceContents') {
			blocks.push({ id: node.attrs.id, kind: 'toc' })
			return
		}
		if (node.type.name === 'table') {
			blocks.push(readTable(node))
			return
		}
		blocks.push({
			id: node.attrs.id,
			kind: node.attrs.kind,
			...readBlockText(node),
			...(node.attrs.checked !== null && { checked: node.attrs.checked }),
			...(isPageListKind(node.attrs.kind) &&
				node.attrs.listDepth && { listDepth: node.attrs.listDepth }),
		})
	})
	return blocks
}
