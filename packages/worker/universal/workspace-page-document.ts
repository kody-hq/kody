import type { JSONContent } from '@tiptap/core'
import { Fragment, type Node, type NodeSpec } from '@tiptap/pm/model'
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

function textToDocument(block: PageText): Array<JSONContent> {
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

export const workspaceContentsNode = {
	group: 'block',
	atom: true,
	attrs: { id: { default: null }, kind: { default: null } },
} satisfies NodeSpec

export const workspaceTextAttributes = {
	id: { default: null },
	kind: { default: 'paragraph' },
	checked: { default: null },
	title: { default: null },
	listDepth: { default: null },
}

const tableCellAttributes = {
	colspan: { default: 1 },
	rowspan: { default: 1 },
	colwidth: { default: null },
}

export const workspaceTableNodes = {
	workspaceTable: {
		group: 'block',
		content: 'workspaceTableRow+',
		tableRole: 'table',
		attrs: { id: { default: null } },
	},
	workspaceTableRow: {
		content: '(workspaceTableCell | workspaceTableHeader)+',
		tableRole: 'row',
	},
	workspaceTableCell: {
		content: 'inline*',
		tableRole: 'cell',
		isolating: true,
		attrs: tableCellAttributes,
	},
	workspaceTableHeader: {
		content: 'inline*',
		tableRole: 'header_cell',
		isolating: true,
		attrs: tableCellAttributes,
	},
} satisfies Record<string, NodeSpec>

export function inlineContent(value: string): Array<JSONContent> {
	return value
		.split('\n')
		.flatMap((text, index) => [
			...(index ? [{ type: 'hardBreak' }] : []),
			...(text ? [{ type: 'text', text }] : []),
		])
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
		case 'contents':
			return {
				type: 'workspaceContents',
				attrs: { id: block.id, kind: block.kind },
			}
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
					checked: 'checked' in block ? (block.checked ?? null) : null,
					title: 'title' in block ? block.title : null,
					listDepth: 'listDepth' in block ? (block.listDepth ?? null) : null,
				},
				content: textToDocument(block),
			}
	}
}

export function pageBlocksToDocument(blocks: Array<PageBlock>): JSONContent {
	return { type: 'doc', content: blocks.map(blockToDocument) }
}

function readTextMarks(node: Node): Array<PageTextMark> {
	const byStyle = new Map<PageTextMark['style'], Array<PageTextMark>>()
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
			const paragraphs: Array<PageText> = []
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
	const children: Array<Node> = []
	const ranked: Array<{ node: Node; id: string; rank: number }> = []
	const slots: Array<number> = []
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
	const retained: Array<Node> = []
	const retainedIds = new Set<string>()
	stored.forEach((node) => {
		const replacement = incoming.get(node.attrs.id)
		if (!replacement) return
		retained.push(replacement)
		retainedIds.add(node.attrs.id)
	})
	let index = 0
	const children: Array<Node> = []
	edited.forEach((node) => {
		children.push(retainedIds.has(node.attrs.id) ? retained[index++]! : node)
	})
	return edited.copy(Fragment.fromArray(children))
}

export function pageDocumentToBlocks(doc: Node): Array<PageBlock> {
	const blocks: Array<PageBlock> = []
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
			blocks.push({ id: node.attrs.id, kind: node.attrs.kind ?? 'contents' })
			return
		}
		if (node.type.name === 'workspaceTable') {
			const rows: Extract<PageBlock, { kind: 'table' }>['rows'] = []
			node.forEach((row) => {
				const cells: (typeof rows)[number] = []
				row.forEach((cell) =>
					cells.push({
						paragraphs: [readBlockText(cell)],
						...(cell.type.name === 'workspaceTableHeader' && { header: true }),
						...(cell.attrs.colspan > 1 && { colspan: cell.attrs.colspan }),
						...(cell.attrs.rowspan > 1 && { rowspan: cell.attrs.rowspan }),
					}),
				)
				rows.push(cells)
			})
			blocks.push({ id: node.attrs.id, kind: 'table', rows })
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
			...((node.attrs.kind === 'collapse' || node.attrs.kind === 'link') && {
				title: node.attrs.title ?? '',
			}),
			...(node.attrs.checked !== null && { checked: node.attrs.checked }),
			...(isPageListKind(node.attrs.kind) &&
				node.attrs.listDepth && { listDepth: node.attrs.listDepth }),
		})
	})
	return blocks
}
