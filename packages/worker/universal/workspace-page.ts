import { workbookRangeLinkSchema } from './workspace-workbook.ts'
import { z } from 'zod'

export const workspaceDirectoryMediaType = 'application/vnd.kody.directory'

export function isWorkspaceContainer(mediaType: string) {
	return (
		mediaType === workspaceDirectoryMediaType ||
		mediaType === workspacePageMediaType
	)
}

export const workspacePageMediaType = 'application/vnd.kody.page+json'
export const maxPageListDepth = 8

export function isPageListKind(
	kind: unknown,
): kind is 'bullet' | 'ordered' | 'task' {
	return kind === 'bullet' || kind === 'ordered' || kind === 'task'
}
const pageTextKinds = [
	'paragraph',
	'heading',
	'bullet',
	'ordered',
	'task',
	'quote',
	'callout',
	'code',
] as const
const blockId = z.string().uuid()

const pageFileReferenceSchema = z.object({
	workbookRange: workbookRangeLinkSchema.optional(),
	sourceBlockId: blockId.optional(),
	workbookFilterView: blockId.optional(),
})
export type PageFileReference = z.infer<typeof pageFileReferenceSchema>
export type RenderPageFile<T> = (id: string, reference?: PageFileReference) => T

export function pageFileLink(href: string, reference?: PageFileReference) {
	if (reference?.sourceBlockId)
		return href + '#block-' + reference.sourceBlockId
	const query = new URLSearchParams()
	if (reference?.workbookRange)
		query.set('workbookRange', reference.workbookRange)
	if (reference?.workbookFilterView)
		query.set('filterView', reference.workbookFilterView)
	return query.size ? href + (href.includes('?') ? '&' : '?') + query : href
}
export const pageTextStyles = [
	'bold',
	'italic',
	'strike',
	'underline',
	'code',
] as const
export function pageLinkBlockId(href: string) {
	return href.startsWith('#block-') && blockId.safeParse(href.slice(7)).success
		? href.slice(7)
		: undefined
}

export function isPageLink(href: string) {
	if (pageLinkBlockId(href)) return true
	if (
		href.length > 2048 ||
		!/^https?:\/\//i.test(href) ||
		/[\s\u0000-\u001f]/.test(href)
	)
		return false
	try {
		const url = new URL(href)
		return url.protocol === 'https:' || url.protocol === 'http:'
	} catch {
		return false
	}
}

const textRange = z.object({
	from: z.int().nonnegative(),
	to: z.int().positive(),
})
const pageTextMark = z.union([
	textRange.extend({ style: z.enum(pageTextStyles) }),
	textRange.extend({
		style: z.literal('link'),
		href: z.string().refine(isPageLink),
	}),
])
const pageText = z.object({
	text: z.string(),
	marks: z.array(pageTextMark).optional(),
})
const marksFitText = ({ text, marks }: z.infer<typeof pageText>) =>
	!marks?.some(({ from, to }) => from >= to || to > text.length)
const tableCell = z.object({
	paragraphs: z.array(pageText.refine(marksFitText)).min(1),
	header: z.boolean().optional(),
	colspan: z.int().min(1).max(250).optional(),
	rowspan: z.int().min(1).max(250).optional(),
})
const pageBlockSchema = z.union([
	pageText
		.extend({
			id: blockId,
			kind: z.enum(pageTextKinds),
			checked: z.boolean().optional(),
			listDepth: z.int().min(0).max(maxPageListDepth).optional(),
		})
		.refine(marksFitText)
		.refine((block) => !block.listDepth || isPageListKind(block.kind)),
	pageFileReferenceSchema.extend({
		id: blockId,
		kind: z.literal('file'),
		fileId: blockId,
	}),
	z.object({ id: blockId, kind: z.literal('toc') }),
	z.object({
		id: blockId,
		kind: z.literal('table'),
		rows: z.array(z.array(tableCell).max(250)).min(1).max(250),
	}),
])
const pageSchema = z
	.object({
		version: z.literal(1),
		blocks: z.array(pageBlockSchema).max(250),
	})
	.refine(
		({ blocks }) => new Set(blocks.map(({ id }) => id)).size === blocks.length,
	)

export type PageBlock = z.infer<typeof pageBlockSchema>

export type PageText = z.infer<typeof pageText>
export type PageTextMark = z.infer<typeof pageTextMark>

export function pageTextRuns({ text, marks = [] }: PageText) {
	const events = new Map<number, Array<{ mark: PageTextMark; delta: number }>>([
		[0, []],
		[text.length, []],
	])
	for (const mark of marks) {
		for (const [offset, delta] of [
			[mark.from, 1],
			[mark.to, -1],
		] as const) {
			const atOffset = events.get(offset) ?? []
			atOffset.push({ mark, delta })
			events.set(offset, atOffset)
		}
	}
	const active = new Map<PageTextMark['style'], number>()
	const links = new Set<PageTextMark & { style: 'link' }>()
	const boundaries = [...events.keys()].sort((a, b) => a - b)
	return boundaries.slice(1).map((to, index) => {
		const from = boundaries[index]!
		for (const { mark, delta } of events.get(from)!) {
			if (mark.style === 'link') {
				if (delta > 0) links.add(mark)
				else links.delete(mark)
			} else {
				active.set(mark.style, (active.get(mark.style) ?? 0) + delta)
			}
		}
		const href = [...links].at(-1)?.href
		return {
			text: text.slice(from, to),
			styles: pageTextStyles.filter((style) => (active.get(style) ?? 0) > 0),
			...(href && { href }),
		}
	})
}

export function workspacePageHeadings(blocks: PageBlock[]) {
	return blocks.flatMap((block) =>
		block.kind === 'heading' && block.text.trim()
			? [{ id: block.id, text: block.text }]
			: [],
	)
}

export function readWorkspacePage(content: string) {
	try {
		const result = pageSchema.safeParse(JSON.parse(content))
		return result.success ? result.data : null
	} catch {
		return null
	}
}

export function writeWorkspacePage(blocks: PageBlock[]) {
	return JSON.stringify({ version: 1, blocks })
}

const pageEditSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('insert'),
		after_id: blockId.nullable(),
		block: pageBlockSchema,
	}),
	z.object({ kind: z.literal('replace'), block: pageBlockSchema }),
	z.object({ kind: z.literal('remove'), block_id: blockId }),
	z.object({
		kind: z.literal('move'),
		block_id: blockId,
		after_id: blockId.nullable(),
	}),
])
export const pagePatchSchema = z.object({
	file_id: blockId,
	write_id: blockId,
	base_revision_id: blockId,
	operations: z.array(pageEditSchema).min(1).max(100),
})

/** Apply a batch to a copy. Missing anchors and duplicate IDs fail the entire batch. */
export function patchWorkspacePage(
	content: string,
	operations: z.infer<typeof pagePatchSchema>['operations'],
) {
	const page = readWorkspacePage(content)
	if (!page) throw new Error('Invalid workspace page contents.')
	const blocks = [...page.blocks]
	for (const operation of operations) {
		if (
			operation.kind === 'remove' ||
			operation.kind === 'replace' ||
			operation.kind === 'move'
		) {
			const id =
				operation.kind === 'replace' ? operation.block.id : operation.block_id
			const index = blocks.findIndex((block) => block.id === id)
			if (index < 0) throw new Error('Page block not found: ' + id)
			if (operation.kind === 'replace') {
				blocks[index] = operation.block
				continue
			}
			if (operation.kind === 'remove') {
				blocks.splice(index, 1)
				continue
			}
			if (operation.after_id === id)
				throw new Error('A page block cannot move after itself.')
			const [moving] = blocks.splice(index, 1)
			const destination =
				operation.after_id === null
					? -1
					: blocks.findIndex((block) => block.id === operation.after_id)
			if (operation.after_id !== null && destination < 0)
				throw new Error('Page block destination not found.')
			blocks.splice(destination + 1, 0, moving!)
		} else {
			if (blocks.some((block) => block.id === operation.block.id))
				throw new Error('Page block ID already exists.')
			const destination =
				operation.after_id === null
					? -1
					: blocks.findIndex((block) => block.id === operation.after_id)
			if (operation.after_id !== null && destination < 0)
				throw new Error('Page block destination not found.')
			blocks.splice(destination + 1, 0, operation.block)
		}
	}
	return JSON.stringify(pageSchema.parse({ version: 1, blocks }))
}

function markdownText(text: string) {
	return text
		.replace(/[\\\x60*_{}[\]<>#!|]/g, '\\$&')
		.replace(/^(\s*)([-+]|\d+\.) /gm, '$1\\$2 ')
}

const styleTags = {
	bold: 'strong',
	italic: 'em',
	underline: 'u',
	strike: 's',
	code: 'code',
} as const

function escapeHtmlText(text: string) {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
}

function formattedHtml(block: PageText) {
	return pageTextRuns(block)
		.map(({ text, styles, href }) => {
			const styled = styles.reduceRight(
				(value, style) =>
					'<' + styleTags[style] + '>' + value + '</' + styleTags[style] + '>',
				escapeHtmlText(text).replaceAll('\n', '<br>'),
			)
			return href
				? '<a href="' +
						escapeHtmlText(href).replaceAll('"', '&quot;') +
						'">' +
						styled +
						'</a>'
				: styled
		})
		.join('')
}

function markdownInlineCode(text: string) {
	if (text.includes('\n') || !text.trim())
		return '<code>' + escapeHtmlText(text).replaceAll('\n', '<br>') + '</code>'
	const tickCount = Math.max(
		0,
		...(text.match(/`+/g) ?? []).map((part) => part.length),
	)
	const fence = '`'.repeat(tickCount + 1)
	const pad = /^[` ]|[` ]$/.test(text) ? ' ' : ''
	return fence + pad + text + pad + fence
}

function formattedMarkdown(block: PageText) {
	if (!block.marks?.length) return markdownText(block.text)
	const render = (
		runs: ReturnType<typeof pageTextRuns>,
		depth: number,
	): string => {
		let result = ''
		for (let index = 0; index < runs.length;) {
			const run = runs[index]!
			const style = run.styles[depth]
			if (!style) {
				result += markdownText(run.text.replaceAll('&', '&amp;'))
				index++
				continue
			}
			let end = index + 1
			while (end < runs.length && runs[end]!.styles[depth] === style) end++
			const group = runs.slice(index, end)
			index = end
			if (style === 'code') {
				result += markdownInlineCode(group.map(({ text }) => text).join(''))
				continue
			}
			const inner = render(group, depth + 1)
			const content = inner.trim()
			if (!content) {
				result += inner
				continue
			}
			const openingSpace = inner.slice(0, inner.indexOf(content))
			const closingSpace = inner.slice(openingSpace.length + content.length)
			const delimiter =
				style === 'bold' ? '**' : style === 'italic' ? '*' : '~~'
			result +=
				openingSpace +
				(style === 'underline'
					? '<u>' + content + '</u>'
					: delimiter + content + delimiter) +
				closingSpace
		}
		return result
	}
	const runs = pageTextRuns(block)
	let output = ''
	for (let index = 0; index < runs.length;) {
		const href = runs[index]!.href
		let end = index + 1
		while (end < runs.length && runs[end]!.href === href) end++
		const text = render(runs.slice(index, end), 0)
		output += href
			? '[' +
				text.replaceAll('\n', ' ') +
				'](<' +
				href.replaceAll('<', '%3C').replaceAll('>', '%3E') +
				'>)'
			: text
		index = end
	}
	return output
}

function tableMarkdown(block: Extract<PageBlock, { kind: 'table' }>) {
	const [heading, ...body] = block.rows
	const simpleCell = (cell: (typeof block.rows)[number][number]) =>
		cell.colspan === undefined &&
		cell.rowspan === undefined &&
		cell.paragraphs.length === 1 &&
		!cell.paragraphs[0]!.text.includes('\n') &&
		!cell.paragraphs[0]!.marks?.some(
			({ style }) => style === 'code' || style === 'underline',
		)
	if (
		heading?.length &&
		heading.every((cell) => cell.header && simpleCell(cell)) &&
		body.every(
			(row) =>
				row.length === heading.length &&
				row.every((cell) => !cell.header && simpleCell(cell)),
		)
	) {
		const rowMarkdown = (row: typeof heading) =>
			'| ' +
			row.map((cell) => formattedMarkdown(cell.paragraphs[0]!)).join(' | ') +
			' |'
		return [
			rowMarkdown(heading),
			'| ' + heading.map(() => '---').join(' | ') + ' |',
			...body.map(rowMarkdown),
		].join('\n')
	}

	return tableHtml(block)
}

function tableHtml(block: Extract<PageBlock, { kind: 'table' }>) {
	const rows = block.rows.map(
		(row) =>
			'<tr>' +
			row
				.map((cell) => {
					const tag = cell.header ? 'th' : 'td'
					const attrs =
						(cell.colspan ? ' colspan="' + cell.colspan + '"' : '') +
						(cell.rowspan ? ' rowspan="' + cell.rowspan + '"' : '')
					return (
						'<' +
						tag +
						attrs +
						'>' +
						cell.paragraphs
							.map((paragraph) => '<p>' + formattedHtml(paragraph) + '</p>')
							.join('') +
						'</' +
						tag +
						'>'
					)
				})
				.join('') +
			'</tr>',
	)
	const headerCount = block.rows.findIndex(
		(row) => !row.length || row.some((cell) => !cell.header),
	)
	const headers = headerCount === -1 ? rows.length : headerCount
	return (
		'<table>' +
		(headers ? '<thead>' + rows.slice(0, headers).join('') + '</thead>' : '') +
		'<tbody>' +
		rows.slice(headers).join('') +
		'</tbody></table>'
	)
}

export function workspacePageFileReferences(blocks: PageBlock[]) {
	const references = new Map<string, { fileId: string; path: string }>()
	for (const block of blocks) {
		if (block.kind === 'file') {
			references.set(block.fileId, { fileId: block.fileId, path: '' })
			continue
		}
		const text =
			block.kind === 'table'
				? block.rows.flatMap((row) => row.flatMap((cell) => cell.paragraphs))
				: 'text' in block
					? [block]
					: []
		for (const item of text) {
			for (const mark of item.marks ?? []) {
				const url = mark.style === 'link' ? URL.parse(mark.href) : null
				if (!url || !/^\/@[A-Za-z0-9_-]+\/-\/files\/?$/.test(url.pathname))
					continue
				const target = blockId.safeParse(
					url.searchParams.get('file') ?? url.searchParams.get('active'),
				)
				if (!target.success) continue
				const path = url.origin + url.pathname.replace(/\/$/, '')
				references.set(target.data + path, { fileId: target.data, path })
			}
		}
	}
	return [...references.values()]
}

/** A readable export. Asset links keep their original IDs and access checks. */
export function workspacePageLinkTargets(blocks: PageBlock[]) {
	const targets = new Set<string>()
	for (const block of blocks) {
		const text =
			block.kind === 'table'
				? block.rows.flatMap((row) => row.flatMap((cell) => cell.paragraphs))
				: 'text' in block
					? [block]
					: []
		for (const item of text) {
			for (const mark of item.marks ?? []) {
				const id = mark.style === 'link' && pageLinkBlockId(mark.href)
				if (id) targets.add(id)
			}
		}
	}
	return targets
}

export function workspacePageMarkdown(
	title: string,
	content: string,
	files: Array<{ id: string; name: string; href: string }>,
) {
	const page = readWorkspacePage(content)
	if (!page) throw new Error('Invalid workspace page contents.')
	const assets = new Map(files.map((file) => [file.id, file]))
	const hasContents = page.blocks.some((block) => block.kind === 'toc')
	const linkedBlocks = workspacePageLinkTargets(page.blocks)
	const rendered = page.blocks.map((block) => {
		if (block.kind === 'toc')
			return workspacePageHeadings(page.blocks)
				.map(
					({ id, text }) =>
						'- [' +
						markdownText(text).replaceAll('\n', ' ') +
						'](#block-' +
						id +
						')',
				)
				.join('\n')
		if (block.kind === 'table') return tableMarkdown(block)
		if (block.kind === 'file') {
			const asset = assets.get(block.fileId)
			return asset
				? `[${markdownText(asset.name).replaceAll('\n', ' ')}](<${pageFileLink(asset.href, block).replaceAll('>', '%3E')}>)`
				: 'Attachment unavailable'
		}
		if (block.kind === 'code') {
			const longest = Math.max(
				0,
				...(block.text.match(/`+/g) ?? []).map((run) => run.length),
			)
			const fence = '`'.repeat(Math.max(3, longest + 1))
			return `${fence}\n${block.text}\n${fence}`
		}
		const text = formattedMarkdown(block)
		if (block.kind === 'heading') return '## ' + text.replaceAll('\n', ' ')
		if (block.kind === 'quote' || block.kind === 'callout')
			return (
				(block.kind === 'callout' ? '> [!NOTE]\n' : '') +
				text
					.split('\n')
					.map((line) => '> ' + line)
					.join('\n')
			)
		if (isPageListKind(block.kind)) {
			const prefix =
				block.kind === 'ordered'
					? '1. '
					: block.kind === 'bullet'
						? '- '
						: block.checked
							? '- [x] '
							: '- [ ] '
			const indent = ' '.repeat((block.listDepth ?? 0) * 4)
			return (
				indent +
				prefix +
				text.replaceAll('\n', '\n' + indent + ' '.repeat(prefix.length))
			)
		}
		return text
	})
	return (
		'# ' +
		markdownText(title).replaceAll('\n', ' ') +
		'\n\n' +
		rendered
			.map((text, index) => {
				const block = page.blocks[index]!
				return linkedBlocks.has(block.id) ||
					(hasContents && block.kind === 'heading')
					? ' '.repeat(
							('listDepth' in block ? (block.listDepth ?? 0) : 0) * 4,
						) +
							'<a id="block-' +
							block.id +
							'"></a>\n\n' +
							text
					: text
			})
			.join('\n\n') +
		'\n'
	)
}

type PagePrintFile = {
	id: string
	name: string
	href: string
	imageUrl?: string
}

function printUrl(value: string | undefined) {
	if (!value) return undefined
	try {
		const url = new URL(value)
		if (url.protocol === 'https:' || url.protocol === 'http:')
			return escapeHtmlText(url.href).replaceAll('"', '&quot;')
	} catch {}
}

function printableListItem(
	block: PageBlock | undefined,
): block is Extract<PageBlock, { text: string }> {
	return Boolean(block && isPageListKind(block.kind))
}

function printList(
	blocks: PageBlock[],
	start: number,
	first: Extract<PageBlock, { text: string }>,
): { html: string; next: number } {
	const depth = first.listDepth ?? 0
	const kind = first.kind
	const tag = kind === 'ordered' ? 'ol' : 'ul'
	const entries: string[] = []
	let index = start
	let item = blocks[index]
	while (
		printableListItem(item) &&
		item.kind === kind &&
		(item.listDepth ?? 0) === depth
	) {
		const task =
			item.kind === 'task'
				? '<span class="task-box" aria-label="' +
					(item.checked ? 'Complete">☑' : 'Incomplete">☐') +
					'</span> '
				: ''
		let entry = '<li id="block-' + item.id + '">' + task + formattedHtml(item)
		item = blocks[++index]
		while (printableListItem(item) && (item.listDepth ?? 0) > depth) {
			const child = printList(blocks, index, item)
			entry += child.html
			index = child.next
			item = blocks[index]
		}
		entries.push(entry + '</li>')
	}
	return {
		html:
			'<' +
			tag +
			(kind === 'task' ? ' class="task-list"' : '') +
			'>' +
			entries.join('') +
			'</' +
			tag +
			'>',
		next: index,
	}
}

export function workspacePagePrintDocument(
	title: string,
	content: string,
	files: PagePrintFile[],
) {
	const page = readWorkspacePage(content)
	if (!page) throw new Error('Invalid workspace page contents.')
	const assets = new Map(files.map((file) => [file.id, file]))
	const headings = workspacePageHeadings(page.blocks)
	const id = (block: PageBlock) => ' id="block-' + block.id + '"'
	const body: string[] = []
	for (let index = 0; index < page.blocks.length; index++) {
		const block = page.blocks[index]!
		switch (block.kind) {
			case 'file': {
				const asset = assets.get(block.fileId)
				const href = asset && printUrl(pageFileLink(asset.href, block))
				const image = printUrl(asset?.imageUrl)
				const name = escapeHtmlText(asset?.name ?? 'Attachment unavailable')
				body.push(
					'<figure' +
						id(block) +
						'>' +
						(image
							? '<img src="' +
								image +
								'" alt="' +
								name.replaceAll('"', '&quot;') +
								'">'
							: '') +
						'<figcaption>' +
						(href
							? '<a href="' + href + '" target="_blank">' + name + '</a>'
							: name) +
						'</figcaption></figure>',
				)
				break
			}
			case 'table':
				body.push('<div' + id(block) + '>' + tableHtml(block) + '</div>')
				break
			case 'toc':
				if (headings.length)
					body.push(
						'<nav aria-label="Table of contents"' +
							id(block) +
							'><ul>' +
							headings
								.map(
									(heading) =>
										'<li><a href="#block-' +
										heading.id +
										'">' +
										escapeHtmlText(heading.text) +
										'</a></li>',
								)
								.join('') +
							'</ul></nav>',
					)
				break
			case 'bullet':
			case 'ordered':
			case 'task': {
				const list = printList(page.blocks, index, block)
				index = list.next - 1
				body.push(list.html)
				break
			}
			case 'heading':
				body.push('<h2' + id(block) + '>' + formattedHtml(block) + '</h2>')
				break
			case 'quote':
				body.push(
					'<blockquote' +
						id(block) +
						'>' +
						formattedHtml(block) +
						'</blockquote>',
				)
				break
			case 'callout':
				body.push(
					'<aside' +
						id(block) +
						' class="callout">' +
						formattedHtml(block) +
						'</aside>',
				)
				break
			case 'code':
				body.push(
					'<pre' +
						id(block) +
						'><code>' +
						escapeHtmlText(block.text) +
						'</code></pre>',
				)
				break
			default:
				body.push(
					'<p' + id(block) + '>' + (formattedHtml(block) || '<br>') + '</p>',
				)
		}
	}
	const escapedTitle = escapeHtmlText(title)
	return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escapedTitle}</title>
<style>
@page{margin:17mm}
*{box-sizing:border-box}
body{margin:0;color:#181b20;background:#fff;font:11pt/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
h1,h2{line-height:1.2;break-after:avoid}
h1{font-size:25pt;margin:0 0 18pt}
h2{margin:16pt 0 5pt;font-size:15pt}
p,ol,ul,blockquote,pre,figure,table{margin:0 0 10pt}
ul,ol{padding-inline-start:1.7em}
.task-list{list-style:none;padding-inline-start:0}
li>.task-list{padding-inline-start:1.7em}
.task-box{font-family:system-ui,sans-serif}
blockquote{border-inline-start:2px solid #a5acb5;padding-inline-start:10pt}
.callout{margin:0 0 10pt;padding:8pt 10pt;border-inline-start:3px solid #2563eb;background:#eff6ff}
pre,code{font-family:ui-monospace,monospace;font-size:.92em}
pre{white-space:pre-wrap;background:#f2f4f6;padding:8pt}
table{border-collapse:collapse;width:100%;table-layout:fixed}
tr,figure{break-inside:avoid}
th,td{border:1px solid #b7bec7;text-align:start;vertical-align:top;padding:4pt 6pt}
th{background:#edf0f3}
td p:last-child,th p:last-child{margin-bottom:0}
img{display:block;max-width:100%;max-height:150mm;object-fit:contain}
a{color:#174e86}
p,li{orphans:2;widows:2}
@media screen{body{max-width:215mm;margin:auto;padding:17mm}}
@media print{body{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
</style></head><body><main><h1>${escapedTitle}</h1>${body.join('')}</main></body></html>`
}
