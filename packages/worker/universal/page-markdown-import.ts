import type { BlockNode, InlineNode } from '@tanstack/markdown'
import { fileContentSchema } from './files.ts'
import { nextMarkdownHeadingId, parseKodyMarkdown } from './markdown.ts'
import {
	decodeMarkdownText,
	firstPartyAlertKind,
	stripFirstPartyAlertMarker,
} from './markdown-first-party.ts'
import {
	isPageLink,
	maxPageListDepth,
	readWorkspacePage,
	writeWorkspacePage,
	type PageBlock,
	type PageText,
	type PageTextMark,
} from './workspace-page.ts'

type TextKind = Extract<PageBlock, { text: string }>['kind']

function inlineText(nodes: InlineNode[]): PageText {
	const marks: PageTextMark[] = []
	let text = ''
	function walk(node: InlineNode) {
		const from = text.length
		switch (node.type) {
			case 'text':
				text += decodeMarkdownText(node.value)
				break
			case 'inlineCode':
				text += node.value
				break
			case 'break':
				text += '\n'
				break
			case 'image':
				text += node.alt || node.src
				break
			case 'footnoteReference':
				text += '[' + node.number + ']'
				break
			case 'inlineHtml':
				if (!/^<!--.*-->$/s.test(node.value.trim())) text += node.value
				break
			default:
				if ('children' in node) node.children.forEach(walk)
		}
		if (from === text.length) return
		const range = { from, to: text.length }
		if (node.type === 'link' || node.type === 'image') {
			const href = node.type === 'link' ? node.href : node.src
			if (isPageLink(href) || href.startsWith('#'))
				marks.push({ ...range, style: 'link', href })
			return
		}
		const style =
			node.type === 'strong'
				? 'bold'
				: node.type === 'emphasis'
					? 'italic'
					: node.type === 'strike'
						? 'strike'
						: node.type === 'inlineCode'
							? 'code'
							: undefined
		if (style) marks.push({ ...range, style })
	}
	nodes.forEach(walk)
	return { text, ...(marks.length > 0 && { marks }) }
}

export function importMarkdownPage(source: string) {
	const blocks: PageBlock[] = []
	const anchors = new Map<string, string>()
	const headingCounts = new Map<string, number>()
	let pendingAnchor: string | undefined
	function append(block: PageBlock) {
		if (blocks.length === 250)
			throw new Error(
				'This document has more than 250 blocks. Split it into smaller files to import it.',
			)
		if (pendingAnchor) {
			anchors.set(pendingAnchor, block.id)
			pendingAnchor = undefined
		}
		blocks.push(block)
	}
	function convert(nodes: BlockNode[], context?: TextKind, listDepth = 0) {
		for (const node of nodes) {
			const id = crypto.randomUUID()
			switch (node.type) {
				case 'heading': {
					const text = inlineText(node.children)
					anchors.set(nextMarkdownHeadingId(headingCounts, text.text), id)
					append({ id, kind: 'heading', ...text })
					break
				}
				case 'paragraph':
					append({
						id,
						kind: context ?? 'paragraph',
						...inlineText(node.children),
					})
					break
				case 'code':
					append({ id, kind: 'code', text: node.value })
					break
				case 'blockquote': {
					const callout = firstPartyAlertKind(node)
					convert(
						callout ? stripFirstPartyAlertMarker(node.children) : node.children,
						callout ? 'callout' : 'quote',
					)
					break
				}
				case 'table':
					append({
						id,
						kind: 'table',
						rows: [node.header, ...node.rows].map((row, index) =>
							row.map((cell) => ({
								header: index === 0,
								paragraphs: [inlineText(cell.children)],
							})),
						),
					})
					break
				case 'list':
					for (const item of node.items) {
						const [first, ...rest] = item.children
						if (first?.type === 'paragraph') {
							append({
								id: crypto.randomUUID(),
								kind:
									item.checked !== undefined
										? 'task'
										: node.ordered
											? 'ordered'
											: 'bullet',
								...(item.checked !== undefined && { checked: item.checked }),
								...(listDepth && { listDepth }),
								...inlineText(first.children),
							})
							convert(
								rest,
								undefined,
								Math.min(listDepth + 1, maxPageListDepth),
							)
						} else convert(item.children, undefined, listDepth)
					}
					break
				case 'html': {
					const anchor = /^<a id="(block-[0-9a-f-]+)"><\/a>$/i.exec(
						node.value.trim(),
					)?.[1]
					if (anchor) pendingAnchor = anchor
					else if (node.value.replace(/<!--[\s\S]*?-->/g, '').trim())
						append({ id, kind: 'paragraph', text: node.value })
					break
				}
				case 'thematicBreak':
					append({ id, kind: 'paragraph', text: '---' })
					break
				case 'footnotes':
					append({ id, kind: 'heading', text: 'Footnotes' })
					for (const item of node.items) convert(item.children, 'ordered')
					break
				default:
					if ('children' in node) convert(node.children, context, listDepth)
			}
		}
	}
	convert(parseKodyMarkdown(source).children)
	function resolveLinks({ text, marks }: PageText): PageText {
		const mapped = (marks ?? []).flatMap((mark) => {
			if (mark.style !== 'link' || !mark.href.startsWith('#')) return [mark]
			const anchor = mark.href.slice(1)
			const target = anchors.get(anchor)
			return target ? [{ ...mark, href: '#block-' + target }] : []
		})
		return { text, ...(mapped.length > 0 && { marks: mapped }) }
	}
	const content = writeWorkspacePage(
		blocks.map((block) =>
			'text' in block
				? {
						id: block.id,
						kind: block.kind,
						...resolveLinks(block),
						...(block.checked !== undefined && { checked: block.checked }),
						...(block.listDepth && { listDepth: block.listDepth }),
					}
				: block.kind === 'table'
					? {
							...block,
							rows: block.rows.map((row) =>
								row.map((cell) => ({
									...cell,
									paragraphs: cell.paragraphs.map(resolveLinks),
								})),
							),
						}
					: block,
		),
	)
	if (!fileContentSchema.safeParse(content).success)
		throw new Error(
			'This document is too large for one Page. Split it into smaller files to import it.',
		)
	if (!readWorkspacePage(content))
		throw new Error('This document has a table that is too large for a Page.')
	return content
}
