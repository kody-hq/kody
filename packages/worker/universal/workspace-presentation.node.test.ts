import * as Y from 'yjs'
import { expect, test } from 'vitest'
import {
	collaborativeContent,
	createCollaborativeDocument,
	initializePresentationNotes,
	patchCollaborativePresentationSlide,
	replaceCollaborativeContent,
	updateCollaborativePresentationNote,
} from './collaborative-document.ts'
import {
	patchWorkspacePresentation,
	presentationNoteCues,
	readWorkspacePresentation,
	resolvePresentationReveal,
	workspacePresentationMediaType,
} from './workspace-presentation.ts'
import { publicWorkspacePresentation } from './public-workspace-presentation.ts'

test('concurrent edits to separate slides survive merging and checkpointing', () => {
	const slides = ['First', 'Second'].map((title) => ({
		id: crypto.randomUUID(),
		title,
		html: '<h1>' + title + '</h1>',
	}))
	const content = JSON.stringify({ version: 1, slides })
	const mediaType = workspacePresentationMediaType
	const first = createCollaborativeDocument(content, mediaType)
	const second = new Y.Doc()
	try {
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		for (const [index, doc] of [first, second].entries()) {
			replaceCollaborativeContent(
				doc,
				mediaType,
				patchWorkspacePresentation(content, [
					{
						kind: 'update',
						id: slides[index]!.id,
						changes: { notes: 'Note ' + index },
					},
				]),
			)
		}
		Y.applyUpdate(first, Y.encodeStateAsUpdate(second))
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		for (const doc of [first, second])
			expect(
				readWorkspacePresentation(
					collaborativeContent(doc, mediaType),
				).slides.map(({ notes }) => notes),
			).toEqual(['Note 0', 'Note 1'])
	} finally {
		first.destroy()
		second.destroy()
	}
})

test('public presentation content carries only the slide fields needed for playback', () => {
	const slide = {
		id: crypto.randomUUID(),
		title: 'Launch',
		html: '<h1>Launch</h1>',
	}
	const content = JSON.stringify({
		version: 1,
		slides: [{ ...slide, notes: 'Private notes' }],
	})
	expect(JSON.parse(publicWorkspacePresentation(content))).toEqual({
		version: 1,
		slides: [slide],
	})
})

test('public projection strips imported notes even from a raw timeline write', () => {
	const content = JSON.stringify({
		version: 1,
		slides: [{ id: crypto.randomUUID(), title: 'Launch', html: '' }],
		timelineHtml: `<div data-composition-id="launch"></div>
			<script type="application/hyperframes-slideshow+json">
				{"slides":[{"sceneId":"launch","fragments":[0],"notes":"Keep private"}]}
			</script>`,
	})
	const timeline = readWorkspacePresentation(
		publicWorkspacePresentation(content),
	).timelineHtml
	expect(timeline).toContain('"sceneId":"launch","fragments":[0]')
	expect(timeline).not.toContain('Keep private')
})

test('rejects slide HTML that exceeds the preview limit in UTF-8 bytes', () => {
	const content = JSON.stringify({
		version: 1,
		slides: [
			{ id: crypto.randomUUID(), title: 'Launch', html: 'é'.repeat(32_768) },
		],
	})
	const [slide] = readWorkspacePresentation(content).slides
	expect(() =>
		patchWorkspacePresentation(content, [
			{ kind: 'update', id: slide!.id, changes: { html: slide!.html + 'é' } },
		]),
	).toThrow('Slide HTML must be 64 KiB or smaller.')
})

test('moving a slide preserves its contents and stable ID', () => {
	const slides = ['Opening', 'Overview', 'Wrap-up'].map((title) => ({
		id: crypto.randomUUID(),
		title,
		html: '<h1>' + title + '</h1>',
		notes: 'Notes for ' + title,
	}))
	const [opening, overview, wrapUp] = slides
	const content = JSON.stringify({ version: 1, slides })
	const moved = patchWorkspacePresentation(content, [
		{ kind: 'move', id: wrapUp!.id, after_id: null },
		{ kind: 'move', id: opening!.id, after_id: overview!.id },
	])
	expect(readWorkspacePresentation(moved).slides).toEqual([
		wrapUp,
		overview,
		opening,
	])
	expect(() =>
		patchWorkspacePresentation(content, [
			{ kind: 'move', id: wrapUp!.id, after_id: wrapUp!.id },
		]),
	).toThrow('A slide cannot be moved after itself.')
})

test('a shared timeline and its slide times survive a collaborative checkpoint', () => {
	const slide = {
		id: crypto.randomUUID(),
		title: 'Second scene',
		html: '',
		time: 3,
		fragments: [3, 5],
	}
	const timelineHtml = '<h1>Shared timeline</h1>'
	const content = JSON.stringify({
		version: 1,
		timelineHtml,
		slides: [{ ...slide, notes: 'Private speaker note' }],
	})
	const doc = createCollaborativeDocument(
		content,
		workspacePresentationMediaType,
	)
	try {
		const saved = collaborativeContent(doc, workspacePresentationMediaType)
		expect(readWorkspacePresentation(saved)).toEqual(JSON.parse(content))
		expect(JSON.parse(publicWorkspacePresentation(saved))).toEqual({
			version: 1,
			timelineHtml,
			slides: [slide],
		})
	} finally {
		doc.destroy()
	}
})

test('editing a reveal note preserves adjacent notes and empty reveal positions', () => {
	const id = crypto.randomUUID()
	const doc = createCollaborativeDocument(
		JSON.stringify({
			version: 1,
			slides: [
				{
					id,
					title: 'Title',
					html: '',
					fragments: [0, 1, 2],
					notes: 'Opening',
				},
			],
		}),
		workspacePresentationMediaType,
	)
	const read = () =>
		readWorkspacePresentation(
			collaborativeContent(doc, workspacePresentationMediaType),
		).slides[0]!
	updateCollaborativePresentationNote(doc, id, 2, 'Last reveal')
	expect(presentationNoteCues(read().notes)).toEqual([
		'Opening',
		'',
		'Last reveal',
	])
	updateCollaborativePresentationNote(doc, id, 1, 'Middle reveal')
	expect(presentationNoteCues(read().notes)).toEqual([
		'Opening',
		'Middle reveal',
		'Last reveal',
	])
	updateCollaborativePresentationNote(doc, id, 1, '')
	updateCollaborativePresentationNote(doc, id, 3, 'Out of range')
	expect(presentationNoteCues(read().notes)).toEqual([
		'Opening',
		'',
		'Last reveal',
	])
})

test('an existing deck merges character edits to one note and edits to a separate reveal', () => {
	const id = crypto.randomUUID()
	const baseline = new Y.Doc()
	const slide = {
		id,
		title: 'Title',
		html: '',
		fragments: [0, 1],
		notes: 'red blue\n[click] green',
	}
	baseline.getMap('presentation-slides').set(id, slide)
	baseline.getArray('presentation-order').push([id])
	initializePresentationNotes(baseline)
	expect(collaborativeContent(baseline, workspacePresentationMediaType)).toBe(
		JSON.stringify({ version: 1, slides: [slide] }),
	)
	const first = new Y.Doc()
	const second = new Y.Doc()
	const snapshot = Y.encodeStateAsUpdate(baseline)
	for (const peer of [first, second]) Y.applyUpdate(peer, snapshot)
	updateCollaborativePresentationNote(first, id, 0, 'bright red blue')
	updateCollaborativePresentationNote(second, id, 0, 'red blue sky')
	updateCollaborativePresentationNote(second, id, 1, 'green field')
	Y.applyUpdate(first, Y.encodeStateAsUpdate(second))
	Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
	const read = (doc: Y.Doc) =>
		readWorkspacePresentation(
			collaborativeContent(doc, workspacePresentationMediaType),
		).slides[0]?.notes
	expect(read(first)).toBe('bright red blue sky\n[click] green field')
	expect(read(second)).toBe(read(first))
})

test('reveal IDs keep notes attached across reorder and fall back when removed', () => {
	const id = crypto.randomUUID()
	const first = crypto.randomUUID()
	const second = crypto.randomUUID()
	const content = JSON.stringify({
		version: 1,
		slides: [
			{
				id,
				title: 'Title',
				html: '',
				fragments: [0, 1],
				revealIds: [first, second],
				notes: 'First cue\n[click] Second cue',
			},
		],
	})
	const doc = createCollaborativeDocument(
		content,
		workspacePresentationMediaType,
	)
	const reordered = patchWorkspacePresentation(content, [
		{
			kind: 'update',
			id,
			changes: { fragments: [1, 0], revealIds: [second, first] },
		},
	])
	replaceCollaborativeContent(doc, workspacePresentationMediaType, reordered)
	const read = () =>
		readWorkspacePresentation(
			collaborativeContent(doc, workspacePresentationMediaType),
		).slides[0]!
	expect(presentationNoteCues(read().notes)).toEqual([
		'Second cue',
		'First cue',
	])
	expect(resolvePresentationReveal(read(), first)).toEqual({
		fragment: 1,
		missing: false,
	})
	const removed = patchWorkspacePresentation(reordered, [
		{
			kind: 'update',
			id,
			changes: { fragments: [1], revealIds: [second] },
		},
	])
	replaceCollaborativeContent(doc, workspacePresentationMediaType, removed)
	expect(resolvePresentationReveal(read(), first)).toEqual({
		fragment: 0,
		missing: true,
	})
	expect(presentationNoteCues(read().notes)).toEqual(['Second cue'])
})

test('a slide move merges with a concurrent insert and note edit', () => {
	const slide = (title: string) => ({
		id: crypto.randomUUID(),
		title,
		html: '',
	})
	const opening = slide('Opening')
	const ending = slide('Ending')
	const bonus = slide('Bonus')
	const type = workspacePresentationMediaType
	const first = createCollaborativeDocument(
		JSON.stringify({ version: 1, slides: [opening, ending] }),
		type,
	)
	const second = new Y.Doc()
	try {
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		patchCollaborativePresentationSlide(first, {
			kind: 'move',
			id: ending.id,
			after_id: null,
		})
		patchCollaborativePresentationSlide(second, {
			kind: 'insert',
			slide: bonus,
			after_id: opening.id,
		})
		updateCollaborativePresentationNote(second, ending.id, 0, 'Final cue')
		Y.applyUpdate(first, Y.encodeStateAsUpdate(second))
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		for (const doc of [first, second]) {
			const deck = readWorkspacePresentation(collaborativeContent(doc, type))
			expect(deck.slides.map(({ title }) => title)).toEqual([
				'Ending',
				'Opening',
				'Bonus',
			])
			expect(deck.slides[0]?.notes).toBe('Final cue')
		}
	} finally {
		first.destroy()
		second.destroy()
	}
})

test('a slide rename merges with a concurrent edit to its HTML', () => {
	const slide = {
		id: crypto.randomUUID(),
		title: 'Draft',
		html: '<p>Draft</p>',
	}
	const type = workspacePresentationMediaType
	const first = createCollaborativeDocument(
		JSON.stringify({ version: 1, slides: [slide] }),
		type,
	)
	const second = new Y.Doc()
	try {
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		patchCollaborativePresentationSlide(first, {
			kind: 'update',
			id: slide.id,
			changes: { title: 'Launch' },
		})
		patchCollaborativePresentationSlide(second, {
			kind: 'update',
			id: slide.id,
			changes: { html: '<p>Ready</p>' },
		})
		Y.applyUpdate(first, Y.encodeStateAsUpdate(second))
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		for (const doc of [first, second]) {
			const deck = readWorkspacePresentation(collaborativeContent(doc, type))
			expect(deck.slides).toEqual([
				{ ...slide, title: 'Launch', html: '<p>Ready</p>' },
			])
		}
	} finally {
		first.destroy()
		second.destroy()
	}
})

test('starter layouts keep user-entered text as text', async () => {
	const { presentationSlideFromLayout } =
		await import('./presentation-slide-layouts.ts')
	const slide = presentationSlideFromLayout({
		layout: 'two-column',
		title: 'Costs & benefits',
		body: '<img src=x>',
		secondColumn: '2 > 1',
	})
	expect(slide.title).toBe('Costs & benefits')
	expect(slide.html).toContain('<h1>Costs &amp; benefits</h1>')
	expect(slide.html).toContain(
		'<div class="columns"><div><p>&lt;img src=x&gt;</p></div><div><p>2 &gt; 1</p></div></div>',
	)
})

test('a deck background applies only to layout slides and preserves live notes', async () => {
	const { presentationSlideFromLayout, readPresentationSlideLayout } =
		await import('./presentation-slide-layouts.ts')
	const layout = { layout: 'content', title: 'Layout', body: 'Body' } as const
	const native = presentationSlideFromLayout(layout)
	const custom = {
		id: crypto.randomUUID(),
		title: 'Custom',
		html: '<main>Custom slide</main>',
	}
	const type = workspacePresentationMediaType
	const doc = createCollaborativeDocument(
		JSON.stringify({ version: 1, slides: [native, custom] }),
		type,
	)
	try {
		updateCollaborativePresentationNote(doc, native.id, 0, 'Speaker cue')
		patchCollaborativePresentationSlide(doc, {
			kind: 'set-native-background',
			background: '#f6efd6',
		})
		const deck = readWorkspacePresentation(collaborativeContent(doc, type))
		expect(readPresentationSlideLayout(deck.slides[0]!.html)).toMatchObject({
			...layout,
			background: '#f6efd6',
		})
		expect(deck.slides[0]?.notes).toBe('Speaker cue')
		expect(deck.slides[1]).toMatchObject(custom)
	} finally {
		doc.destroy()
	}
})
