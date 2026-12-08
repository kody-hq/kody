import { fileByteLimit, fileContentSchema } from '#universal/files.ts'
import { descendants, openOffice } from './file-viewers/hosts/office-content.ts'
import {
	isPageLink,
	maxPageListDepth,
	readWorkspacePage,
	writeWorkspacePage,
	type PageBlock,
	type PageText,
	type PageTextMark,
} from '#universal/workspace-page.ts'

function children(element: Element | undefined, name: string) {
	return Array.from(element?.children ?? []).filter(
		(child) => child.localName === name,
	)
}

function value(element: Element | undefined, name = 'val') {
	return element?.getAttributeNS(element.namespaceURI, name) ?? undefined
}

function runIsOn(properties: Element | undefined, name: string) {
	const entry = children(properties, name)[0]
	return !!entry && !['0', 'false', 'off', 'none'].includes(value(entry) ?? '')
}

function applyWordRevisions(body: Element) {
	const deletedParagraphMarks: Array<Element> = []
	let trackedChanges = false
	for (const revision of Array.from(
		body.getElementsByTagNameNS(body.namespaceURI, '*'),
	).reverse()) {
		const tag = revision.localName
		if (/^(?:pPr|rPr|sectPr|tblPr|trPr|tcPr|tblGrid)Change$/.test(tag)) {
			trackedChanges = true
			revision.remove()
			continue
		}
		if (!['ins', 'del', 'moveFrom', 'moveTo'].includes(tag)) continue
		trackedChanges = true
		const parent = revision.parentElement
		if (tag === 'del' && parent?.localName === 'trPr') {
			parent.parentElement?.remove()
			continue
		}
		if (
			tag === 'del' &&
			parent?.localName === 'rPr' &&
			parent.parentElement?.localName === 'pPr'
		) {
			const paragraph = parent.parentElement.parentElement
			if (paragraph?.localName === 'p') deletedParagraphMarks.push(paragraph)
		}
		if (tag === 'ins' || tag === 'moveTo')
			for (const child of Array.from(revision.childNodes))
				revision.before(child)
		revision.remove()
	}
	for (const paragraph of deletedParagraphMarks) {
		const next = paragraph.nextElementSibling
		if (next?.localName !== 'p' || !body.contains(paragraph)) continue
		const properties = children(next, 'pPr')[0]
		const before = properties ? properties.nextSibling : next.firstChild
		for (const child of Array.from(paragraph.children)) {
			if (child.localName !== 'pPr') next.insertBefore(child, before)
		}
		paragraph.remove()
	}
	return trackedChanges
}

function paragraphText(element: Element, links: Map<string, string>): PageText {
	let text = ''
	const marks: Array<PageTextMark> = []
	for (const run of descendants(element, 'r')) {
		const from = text.length
		for (const child of Array.from(run.children)) {
			if (child.localName === 't') text += child.textContent ?? ''
			if (child.localName === 'tab') text += '\t'
			if (child.localName === 'br' || child.localName === 'cr') text += '\n'
		}
		if (text.length === from) continue
		const hyperlink =
			run.parentElement?.localName === 'hyperlink'
				? run.parentElement
				: undefined
		const linkId = hyperlink?.getAttributeNS(
			'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
			'id',
		)
		const anchor = value(hyperlink, 'anchor')
		const href = linkId
			? links.get(linkId)
			: anchor
				? links.get('#' + anchor)
				: undefined
		if (href) {
			const previous = marks.at(-1)
			if (
				previous?.style === 'link' &&
				previous.to === from &&
				previous.href === href
			)
				previous.to = text.length
			else marks.push({ style: 'link', from, to: text.length, href })
		}

		const properties = children(run, 'rPr')[0]
		const styles = [
			['b', 'bold'],
			['i', 'italic'],
			['strike', 'strike'],
			['u', 'underline'],
		] as const
		for (const [tag, style] of styles) {
			if (runIsOn(properties, tag)) marks.push({ from, to: text.length, style })
		}
		const fonts = children(properties, 'rFonts')[0]
		if (/^(Consolas|Courier New)$/i.test(value(fonts, 'ascii') ?? ''))
			marks.push({ from, to: text.length, style: 'code' })
	}
	return { text, ...(marks.length > 0 && { marks }) }
}

function listKinds(numbering: Document | undefined) {
	const kinds = new Map<string, 'bullet' | 'ordered'>()
	if (!numbering) return kinds
	const abstracts = new Map(
		descendants(numbering, 'abstractNum').map((entry) => [
			value(entry, 'abstractNumId'),
			entry,
		]),
	)
	for (const num of descendants(numbering, 'num')) {
		const id = value(num, 'numId')
		const abstract = abstracts.get(value(children(num, 'abstractNumId')[0]))
		for (const level of children(abstract, 'lvl')) {
			const format = value(children(level, 'numFmt')[0])
			const depth = value(level, 'ilvl') ?? '0'
			if (format && format !== 'none')
				kinds.set(id + ':' + depth, format === 'bullet' ? 'bullet' : 'ordered')
		}
	}
	return kinds
}

function tableRows(
	table: Element,
	links: Map<string, string>,
): Extract<PageBlock, { kind: 'table' }>['rows'] {
	const merged = new Map<number, { cell: { rowspan?: number }; end: number }>()
	return children(table, 'tr').map((row, index) => {
		let column =
			Number(value(children(children(row, 'trPr')[0], 'gridBefore')[0])) || 0
		const header = runIsOn(children(row, 'trPr')[0], 'tblHeader')
		const cells: Extract<PageBlock, { kind: 'table' }>['rows'][number] = []
		for (const cell of children(row, 'tc')) {
			const props = children(cell, 'tcPr')[0]
			const colspan = Math.max(
				1,
				Math.min(250, Number(value(children(props, 'gridSpan')[0])) || 1),
			)
			const merge = children(props, 'vMerge')[0]
			const previous = merged.get(column)
			if (merge && value(merge) !== 'restart' && previous?.end === index - 1) {
				previous.cell.rowspan = (previous.cell.rowspan ?? 1) + 1
				previous.end = index
			} else {
				const paragraphs = children(cell, 'p').map((element) =>
					paragraphText(element, links),
				)
				const next: (typeof cells)[number] = {
					paragraphs: paragraphs.length ? paragraphs : [{ text: '' }],
					header,
					colspan,
				}
				cells.push(next)
				if (merge) merged.set(column, { cell: next, end: index })
				else merged.delete(column)
			}
			column += colspan
		}
		return cells
	})
}

function isHeading(properties: Element | undefined) {
	const style = value(children(properties, 'pStyle')[0]) ?? ''
	return (
		/^heading[1-9]$/i.test(style) ||
		children(properties, 'outlineLvl').length > 0
	)
}

type ImportedPicture = {
	id: string
	name: string
	mediaType: 'image/png' | 'image/jpeg'
	bytes: Uint8Array
}
const officeRelationships =
	'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

function picturePart(target: string) {
	try {
		const url = new URL(target, 'https://word.invalid/word/document.xml')
		if (url.origin !== 'https://word.invalid' || url.search || url.hash) return
		const path = decodeURIComponent(url.pathname)
		if (!/^\/word\/media\/[^/\\]+$/.test(path)) return
		return path.slice(1)
	} catch {}
}

async function importPictures(
	office: Awaited<ReturnType<typeof openOffice>>,
	body: Element,
	relationships: Document | undefined,
) {
	const byRelationship = new Map<string, ImportedPicture>()
	const byPath = new Map<string, ImportedPicture>()
	const parts = new Map<string, string>()
	for (const relation of relationships
		? descendants(relationships, 'Relationship')
		: []) {
		const id = relation.getAttribute('Id')
		const target = relation.getAttribute('Target')
		if (
			!id ||
			!target ||
			relation.getAttribute('TargetMode') === 'External' ||
			!relation.getAttribute('Type')?.endsWith('/image')
		)
			continue
		const path = picturePart(target)
		if (path) parts.set(id, path)
	}
	let budget = fileByteLimit
	let skipped = false
	const attempted = new Set<string>()
	const blips = Array.from(body.children).flatMap((element) =>
		element.localName === 'p' || element.localName === 'tbl'
			? descendants(element, 'blip')
			: [],
	)
	if (blips.length < descendants(body, 'blip').length) skipped = true
	for (const blip of blips) {
		const relationshipId = blip.getAttributeNS(officeRelationships, 'embed')
		if (!relationshipId || attempted.has(relationshipId)) continue
		attempted.add(relationshipId)
		const path = parts.get(relationshipId)
		if (!path) {
			skipped = true
			continue
		}
		const existing = byPath.get(path)
		if (existing) {
			byRelationship.set(relationshipId, existing)
			continue
		}
		const bytes = budget
			? await office.binary(path, budget).catch(() => undefined)
			: undefined
		const png =
			bytes &&
			[137, 80, 78, 71, 13, 10, 26, 10].every(
				(byte, index) => bytes[index] === byte,
			)
		const jpeg =
			bytes && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
		if (!bytes || (!png && !jpeg)) {
			skipped = true
			continue
		}
		const extension = png ? '.png' : '.jpg'
		const name =
			(
				blip.parentElement?.parentElement
					?.getElementsByTagNameNS('*', 'cNvPr')[0]
					?.getAttribute('name') ||
				path.split('/').at(-1) ||
				'Image'
			)
				.replace(/\.[a-z0-9]+$/i, '')
				.replace(/[\u0000-\u001f/\\]/g, '')
				.trim()
				.slice(0, 190) || 'Image'
		const picture: ImportedPicture = {
			id: crypto.randomUUID(),
			name: name + extension,
			mediaType: png ? 'image/png' : 'image/jpeg',
			bytes,
		}
		byPath.set(path, picture)
		byRelationship.set(relationshipId, picture)
		budget -= bytes.byteLength
	}
	return { byRelationship, pictures: [...byPath.values()], skipped }
}

export async function importWordPage(bytes: ArrayBuffer) {
	const office = await openOffice(bytes)
	const document = await office.xml('word/document.xml')
	const body = descendants(document, 'body')[0]
	if (!body) throw new Error('The Word document is missing its body.')
	const trackedChanges = applyWordRevisions(body)
	const numbering = await office
		.xml('word/numbering.xml')
		.catch(() => undefined)
	const lists = listKinds(numbering)
	const links = new Map<string, string>()
	const relationships = await office
		.xml('word/_rels/document.xml.rels')
		.catch(() => undefined)
	if (relationships) {
		for (const relationship of descendants(relationships, 'Relationship')) {
			const href = relationship.getAttribute('Target')
			const id = relationship.getAttribute('Id')
			if (
				id &&
				!id.startsWith('#') &&
				href &&
				href[0] !== '#' &&
				isPageLink(href) &&
				relationship.getAttribute('Type')?.endsWith('/hyperlink') &&
				relationship.getAttribute('TargetMode') === 'External'
			)
				links.set(id, href)
		}
	}

	const images = await importPictures(office, body, relationships)
	function pictureBlocks(element: Element): Array<PageBlock> {
		return descendants(element, 'blip').flatMap((blip) => {
			const id = blip.getAttributeNS(officeRelationships, 'embed')
			const picture = id ? images.byRelationship.get(id) : undefined
			return picture
				? [{ id: crypto.randomUUID(), kind: 'file', fileId: picture.id }]
				: []
		})
	}

	const elements = Array.from(body.children, (element) => ({
		element,
		id: crypto.randomUUID(),
	}))
	for (const { element, id } of elements) {
		if (element.localName !== 'p' && element.localName !== 'tbl') continue
		for (const bookmark of descendants(element, 'bookmarkStart')) {
			const name = value(bookmark, 'name')
			if (name) links.set('#' + name, '#block-' + id)
		}
	}

	const blocks: Array<PageBlock> = []
	let title: string | undefined
	for (const { element: child, id } of elements) {
		if (child.localName === 'tbl') {
			const rows = tableRows(child, links)
			if (rows.length) blocks.push({ id, kind: 'table', rows })
			blocks.push(...pictureBlocks(child))
			continue
		}
		if (child.localName !== 'p') continue
		const paragraph = paragraphText(child, links)
		const properties = children(child, 'pPr')[0]
		const style = value(children(properties, 'pStyle')[0]) ?? ''
		if (
			!blocks.length &&
			!title &&
			style.toLowerCase() === 'title' &&
			paragraph.text.trim()
		) {
			title = paragraph.text.trim()
			blocks.push(...pictureBlocks(child))
			continue
		}
		const number = children(properties, 'numPr')[0]
		const level = Number(value(children(number, 'ilvl')[0]) ?? '0')
		const listDepth = Number.isInteger(level)
			? Math.max(0, Math.min(level, maxPageListDepth))
			: 0
		const list = lists.get(
			value(children(number, 'numId')[0]) +
				':' +
				(value(children(number, 'ilvl')[0]) ?? '0'),
		)
		const heading = isHeading(properties)
		const kind = heading
			? 'heading'
			: (list ??
				(style === 'KodyCallout'
					? 'callout'
					: /quote/i.test(style)
						? 'quote'
						: 'paragraph'))
		const pictures = pictureBlocks(child)
		const checkbox = /^(☑|☐) /.exec(paragraph.text)
		if (checkbox && kind === 'paragraph') {
			const prefix = checkbox[0].length
			const indent = Number(value(children(properties, 'ind')[0], 'left'))
			const taskDepth = Number.isFinite(indent)
				? Math.max(0, Math.min(Math.round(indent / 360), maxPageListDepth))
				: 0
			blocks.push({
				id,
				kind: 'task',
				checked: checkbox[1] === '☑',
				...(taskDepth && { listDepth: taskDepth }),
				text: paragraph.text.slice(prefix),
				marks: paragraph.marks
					?.filter(({ to }) => to > prefix)
					.map((mark) => ({
						...mark,
						from: Math.max(0, mark.from - prefix),
						to: mark.to - prefix,
					})),
			})
		} else if (paragraph.text || !pictures.length) {
			blocks.push({
				id,
				kind,
				...paragraph,
				...(!heading && list && listDepth && { listDepth }),
			})
		}
		blocks.push(...pictures)
	}
	if (blocks.length > 250)
		throw new Error(
			'This document has more than 250 blocks. Split it into smaller documents to import it.',
		)
	const content = writeWorkspacePage(blocks)
	if (!fileContentSchema.safeParse(content).success)
		throw new Error(
			'This document is too large for one Page. Split it into smaller documents to import it.',
		)
	if (!readWorkspacePage(content))
		throw new Error(
			'This document contains a table that is too large for a Page.',
		)
	return {
		title,
		content,
		trackedChanges,
		blocks,
		pictures: images.pictures,
		skippedPictures: images.skipped,
	}
}
