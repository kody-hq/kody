import JSZip from 'jszip'
import { fileByteLimit } from '#universal/files.ts'
import {
	isPageListKind,
	maxPageListDepth,
	pageFileLink,
	pageLinkBlockId,
	pageTextRuns,
	readWorkspacePage,
	workspacePageHeadings,
	workspacePageLinkTargets,
	type PageBlock,
	type PageText,
} from '#universal/workspace-page.ts'

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const office =
	'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const drawingWord =
	'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const drawingPicture =
	'http://schemas.openxmlformats.org/drawingml/2006/picture'
const packageRelationships =
	'http://schemas.openxmlformats.org/package/2006/relationships'
const mediaType =
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

type WordImage = {
	bytes: ArrayBuffer
	extension: 'png' | 'jpeg'
	width: number
	height: number
}

async function loadWordImage(url: string): Promise<WordImage | undefined> {
	try {
		const response = await fetch(url)
		if (!response.ok) return
		const blob = await response.blob()
		const extension =
			blob.type === 'image/png'
				? 'png'
				: blob.type === 'image/jpeg'
					? 'jpeg'
					: undefined
		if (!extension || blob.size > fileByteLimit) return
		const bitmap = await createImageBitmap(blob)
		try {
			const scale = Math.min(1, 672 / bitmap.width, 768 / bitmap.height)
			return {
				bytes: await blob.arrayBuffer(),
				extension,
				width: Math.max(1, Math.round(bitmap.width * scale * 9525)),
				height: Math.max(1, Math.round(bitmap.height * scale * 9525)),
			}
		} finally {
			bitmap.close()
		}
	} catch {
		// Keep the original file link when a picture is unavailable.
	}
}

function picture(
	image: WordImage,
	relationshipId: string,
	id: number,
	name: string,
) {
	const label = escapeXml(name)
	const extent = `cx="${image.width}" cy="${image.height}"`
	return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${extent}/><wp:docPr id="${id}" name="${label}" descr="${label}"/><a:graphic><a:graphicData uri="${drawingPicture}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${label}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relationshipId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${extent}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}

function escapeXml(value: string) {
	return value
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
}

type WordLink = (href: string, runs: string) => string

function textRuns(value: PageText, code = false, link?: WordLink) {
	return pageTextRuns(value)
		.map(({ text, styles, href }) => {
			const formatting = [
				styles.includes('bold') && '<w:b/>',
				styles.includes('italic') && '<w:i/>',
				styles.includes('strike') && '<w:strike/>',
				href && '<w:color w:val="2563EB"/>',
				(href || styles.includes('underline')) && '<w:u w:val="single"/>',
				(code || styles.includes('code')) &&
					'<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>',
			]
				.filter(Boolean)
				.join('')
			const contents = escapeXml(text)
				.split(/(\r\n|\r|\n|\t)/)
				.map((part, index) =>
					index % 2 === 0
						? `<w:t xml:space="preserve">${part}</w:t>`
						: part === '\t'
							? '<w:tab/>'
							: '<w:br/>',
				)
				.join('')
			const runs = `<w:r>${formatting ? '<w:rPr>' + formatting + '</w:rPr>' : ''}${contents}</w:r>`
			return href && link ? link(href, runs) : runs
		})
		.join('')
}

function paragraph(runs: string, properties = '') {
	return `<w:p>${properties ? '<w:pPr>' + properties + '</w:pPr>' : ''}${runs}</w:p>`
}

function table(
	block: Extract<PageBlock, { kind: 'table' }>,
	link: WordLink,
	bookmark: (runs: string) => string,
) {
	let firstParagraph = true
	const merged = new Map<number, { columns: number; until: number }>()
	let columnCount = 1
	const rows = block.rows.map((row, index) => {
		let column = 0
		const cells: Array<string> = []
		const continuation = () => {
			const active = merged.get(column)
			if (!active || active.until <= index) return false
			cells.push(
				`<w:tc><w:tcPr><w:gridSpan w:val="${active.columns}"/><w:vMerge/></w:tcPr><w:p/></w:tc>`,
			)
			column += active.columns
			return true
		}
		for (const cell of row) {
			while (continuation()) {}
			const columns = cell.colspan ?? 1
			const span = cell.rowspan ?? 1
			if (span > 1) merged.set(column, { columns, until: index + span })
			const props =
				`<w:gridSpan w:val="${columns}"/>` +
				(span > 1 ? '<w:vMerge w:val="restart"/>' : '') +
				(cell.header ? '<w:shd w:fill="EEF2F6"/>' : '')
			cells.push(
				`<w:tc><w:tcPr>${props}</w:tcPr>${cell.paragraphs
					.map((value) => {
						const runs = textRuns(value, false, link)
						if (!firstParagraph) return paragraph(runs)
						firstParagraph = false
						return paragraph(bookmark(runs))
					})
					.join('')}</w:tc>`,
			)
			column += columns
		}
		for (const position of [...merged.keys()].sort((a, b) => a - b)) {
			const active = merged.get(position)!
			if (position < column || active.until <= index) continue
			while (column < position) {
				cells.push('<w:tc><w:p/></w:tc>')
				column++
			}
			continuation()
		}
		columnCount = Math.max(columnCount, column)
		const header = row.length > 0 && row.every((cell) => cell.header)
		return `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells.join('') || '<w:tc><w:p/></w:tc>'}</w:tr>`
	})
	const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
		.map((edge) => `<w:${edge} w:val="single" w:sz="4" w:color="CBD5E1"/>`)
		.join('')
	const grid = '<w:gridCol/>'.repeat(columnCount)
	return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${border}</w:tblBorders></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${rows.join('')}</w:tbl>`
}

function relationship(
	id: string,
	type: string,
	target: string,
	external = false,
) {
	return `<Relationship Id="${id}" Type="${office}/${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ''}/>`
}

function relationships(items: Array<string>) {
	return `${xml}<Relationships xmlns="${packageRelationships}">${items.join('')}</Relationships>`
}

function paragraphStyle(
	id: string,
	name: string,
	properties: string,
	runs = '',
) {
	return `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:pPr>${properties}</w:pPr><w:rPr>${runs}</w:rPr></w:style>`
}

export async function exportPageWord(
	title: string,
	content: string,
	files: Array<{ id: string; name: string; href: string; imageUrl?: string }>,
) {
	const page = readWorkspacePage(content)
	if (!page) throw new Error('Invalid workspace page contents.')
	const assets = new Map(files.map((file) => [file.id, file]))
	const documentRelationships = [
		relationship('styles', 'styles', 'styles.xml'),
		relationship('numbering', 'numbering', 'numbering.xml'),
	]
	const zip = new JSZip()
	const referenced = new Set(
		page.blocks.flatMap((block) =>
			block.kind === 'file' && !block.sourceBlockId ? [block.fileId] : [],
		),
	)
	const imageParts = new Map<
		string,
		{ image: WordImage; relationshipId: string }
	>()
	let imageBytes = 0
	for (const id of referenced) {
		const url = assets.get(id)?.imageUrl
		if (!url || imageBytes >= fileByteLimit) continue
		const image = await loadWordImage(url)
		if (!image || imageBytes + image.bytes.byteLength > fileByteLimit) continue
		const number = imageParts.size + 1
		const path = 'media/image' + number + '.' + image.extension
		const relationshipId = 'image' + number
		zip.file('word/' + path, image.bytes, { compression: 'STORE' })
		documentRelationships.push(relationship(relationshipId, 'image', path))
		imageParts.set(id, { image, relationshipId })
		imageBytes += image.bytes.byteLength
	}

	const headings = workspacePageHeadings(page.blocks)
	const targets = workspacePageLinkTargets(page.blocks)
	const bookmarks = new Map(
		page.blocks.flatMap((block, index) => {
			if (
				block.kind !== 'heading' &&
				(block.kind === 'file' ||
					block.kind === 'toc' ||
					block.kind === 'contents' ||
					!targets.has(block.id))
			)
				return []
			const id = index + 1
			return [
				[
					block.id,
					{ id, name: (block.kind === 'heading' ? 'heading_' : 'block_') + id },
				] as const,
			]
		}),
	)
	function bookmark(blockId: string, runs: string) {
		const marker = bookmarks.get(blockId)
		return marker
			? `<w:bookmarkStart w:id="${marker.id}" w:name="${marker.name}"/>${runs}<w:bookmarkEnd w:id="${marker.id}"/>`
			: runs
	}

	const linkIds = new Map<string, string>()
	const link: WordLink = (href, runs) => {
		const blockId = pageLinkBlockId(href)
		if (blockId) {
			const target = bookmarks.get(blockId)
			return target
				? `<w:hyperlink w:anchor="${target.name}">${runs}</w:hyperlink>`
				: runs
		}
		let id = linkIds.get(href)
		if (!id) {
			id = 'link' + documentRelationships.length
			linkIds.set(href, id)
			documentRelationships.push(relationship(id, 'hyperlink', href, true))
		}
		return `<w:hyperlink r:id="${id}">${runs}</w:hyperlink>`
	}

	const numbering = ['<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>']
	let orderedId = 0

	const blocks = page.blocks
		.map((block, index) => {
			if (block.kind === 'table')
				return table(block, link, (runs) => bookmark(block.id, runs))
			if (block.kind === 'toc' || block.kind === 'contents') {
				return headings
					.map(({ id, text }) =>
						paragraph(
							`<w:hyperlink w:anchor="${bookmarks.get(id)!.name}">${textRuns({ text })}</w:hyperlink>`,
						),
					)
					.join('')
			}
			if (block.kind === 'file') {
				const asset = assets.get(block.fileId)
				if (asset && /^https?:\/\//i.test(asset.href)) {
					const id = 'link' + documentRelationships.length
					documentRelationships.push(
						relationship(
							id,
							'hyperlink',
							pageFileLink(asset.href, block),
							true,
						),
					)
					const part = imageParts.get(block.fileId)
					const runs = part
						? picture(part.image, part.relationshipId, index + 1, asset.name)
						: `<w:r><w:rPr><w:color w:val="2563EB"/><w:u w:val="single"/></w:rPr><w:t>${escapeXml(asset.name)}</w:t></w:r>`
					return paragraph(`<w:hyperlink r:id="${id}">${runs}</w:hyperlink>`)
				}
				return paragraph(textRuns({ text: 'Attachment unavailable' }))
			}

			const runs = bookmark(
				block.id,
				textRuns(block, block.kind === 'code', link),
			)
			if (block.kind === 'heading')
				return paragraph(runs, '<w:pStyle w:val="Heading1"/>')
			if (block.kind === 'ordered' || block.kind === 'numbered') {
				if (!orderedId || !isPageListKind(page.blocks[index - 1]?.kind)) {
					orderedId = numbering.length + 1
					numbering.push(
						`<w:num w:numId="${orderedId}"><w:abstractNumId w:val="1"/></w:num>`,
					)
				}
			}
			if (
				block.kind === 'bullet' ||
				block.kind === 'ordered' ||
				block.kind === 'numbered'
			) {
				const id = block.kind === 'bullet' ? 1 : orderedId
				return paragraph(
					runs,
					`<w:numPr><w:ilvl w:val="${block.listDepth ?? 0}"/><w:numId w:val="${id}"/></w:numPr>`,
				)
			}
			if (block.kind === 'task')
				return paragraph(
					textRuns({ text: block.checked ? '☑ ' : '☐ ' }) + runs,
					block.listDepth
						? `<w:ind w:left="${block.listDepth * 360}"/>`
						: undefined,
				)
			if (block.kind === 'callout')
				return paragraph(runs, '<w:pStyle w:val="KodyCallout"/>')
			if (block.kind === 'quote')
				return paragraph(runs, '<w:ind w:left="360"/>')
			return paragraph(runs)
		})
		.join('')

	const override = (part: string) =>
		`<Override PartName="/word/${part}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${part === 'document' ? 'document.main' : part}+xml"/>`
	zip.file(
		'[Content_Types].xml',
		`${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>${override('document')}${override('styles')}${override('numbering')}</Types>`,
	)
	zip.file(
		'_rels/.rels',
		relationships([
			relationship('document', 'officeDocument', 'word/document.xml'),
		]),
	)
	zip.file('word/_rels/document.xml.rels', relationships(documentRelationships))
	zip.file(
		'word/document.xml',
		`${xml}<w:document xmlns:w="${word}" xmlns:r="${office}" xmlns:wp="${drawingWord}" xmlns:a="${drawing}" xmlns:pic="${drawingPicture}"><w:body>${paragraph(textRuns({ text: title }), '<w:pStyle w:val="Title"/>')}${blocks}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
	)
	zip.file(
		'word/styles.xml',
		`${xml}<w:styles xmlns:w="${word}">${paragraphStyle('Title', 'Title', '<w:spacing w:after="320"/>', '<w:b/><w:sz w:val="44"/>')}${paragraphStyle('Heading1', 'heading 1', '<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/>', '<w:b/><w:sz w:val="32"/>')}${paragraphStyle('KodyCallout', 'Callout', '<w:pBdr><w:left w:val="single" w:sz="16" w:space="6" w:color="2563EB"/></w:pBdr><w:shd w:fill="EFF6FF"/><w:spacing w:before="120" w:after="120"/><w:ind w:left="240"/>')}</w:styles>`,
	)
	const abstract = (id: number, format: 'bullet' | 'decimal') => {
		const levels = Array.from({ length: maxPageListDepth + 1 }, (_, depth) => {
			const text = format === 'bullet' ? '•' : '%' + (depth + 1) + '.'
			return `<w:lvl w:ilvl="${depth}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${(depth + 1) * 360}" w:hanging="180"/></w:pPr></w:lvl>`
		})
		return `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="multilevel"/>${levels.join('')}</w:abstractNum>`
	}
	zip.file(
		'word/numbering.xml',
		`${xml}<w:numbering xmlns:w="${word}">${abstract(0, 'bullet')}${abstract(1, 'decimal')}${numbering.join('')}</w:numbering>`,
	)
	return zip.generateAsync({
		type: 'blob',
		mimeType: mediaType,
		compression: 'DEFLATE',
	})
}
