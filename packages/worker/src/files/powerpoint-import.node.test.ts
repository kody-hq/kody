import { readFile } from 'node:fs/promises'
import JSZip from 'jszip'

import { expect, test } from 'vitest'
import { importPowerPointPresentation } from './powerpoint-import.ts'

test('imports the workspace PowerPoint fixture in slide order', async () => {
	const bytes = new Uint8Array(
		await readFile(
			new URL('../../../../e2e/fixtures/files/launch.pptx', import.meta.url),
		),
	)
	const fileId = '918ee113-0673-4bae-9661-2a53c5587943'
	const { presentation } = await importPowerPointPresentation(fileId, bytes)
	expect(presentation.slides.map((slide) => slide.title)).toEqual([
		'Launch review',
		'Next steps',
	])
	expect(presentation.slides[0]?.html).toContain('Team workspace previews')
	expect(presentation.slides[1]?.html).toContain('Invite the first three teams')
	const repeated = await importPowerPointPresentation(fileId, bytes)
	expect(repeated.presentation.slides.map((slide) => slide.id)).toEqual(
		presentation.slides.map((slide) => slide.id),
	)
})

test('keeps speaker notes out of rendered slide HTML', async () => {
	const archive = await JSZip.loadAsync(
		await readFile(
			new URL('../../../../e2e/fixtures/files/launch.pptx', import.meta.url),
		),
	)
	const relationsPath = 'ppt/slides/_rels/slide1.xml.rels'
	const relationships = await archive.file(relationsPath)!.async('string')
	archive.file(
		relationsPath,
		relationships.replace(
			'</Relationships>',
			'<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
		),
	)
	archive.file(
		'ppt/notesSlides/notesSlide1.xml',
		'<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Private speaker cue</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
	)
	const { presentation } = await importPowerPointPresentation(
		'918ee113-0673-4bae-9661-2a53c5587943',
		new Uint8Array(await archive.generateAsync({ type: 'arraybuffer' })),
	)
	expect(presentation.slides[0]?.notes).toBe('Private speaker cue')
	expect(presentation.slides[0]?.html).not.toContain('Private speaker cue')
})
