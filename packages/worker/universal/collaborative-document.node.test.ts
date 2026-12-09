import { it, expect } from 'vitest'
import * as Y from 'yjs'
import {
	applyCollaborativePageSuggestion,
	createCollaborativeDocument,
	createPageSuggestionAnchor,
	collaborativeContent,
	initializePageBlockRanks,
	moveRankedPageBlocks,
	replaceCollaborativeContent,
} from './collaborative-document.ts'
import {
	workspacePageMediaType as mediaType,
	writeWorkspacePage,
	readWorkspacePage,
} from './workspace-page.ts'
const a = '00000000-0000-4000-8000-000000000001',
	b = '00000000-0000-4000-8000-000000000002'
const content = writeWorkspacePage([
	{ id: a, kind: 'paragraph', text: 'Hello team\nSecond line' },
	{ id: b, kind: 'paragraph', text: 'Ship Friday' },
])
function copy(doc: Y.Doc) {
	const other = new Y.Doc()
	Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
	return other
}
it('shared workspace document: round trips page blocks, line breaks, checklists and embeds', () => {
	const doc = createCollaborativeDocument(content, mediaType)
	expect(collaborativeContent(doc, mediaType)).toBe(content)
	replaceCollaborativeContent(
		doc,
		mediaType,
		writeWorkspacePage([
			{ id: a, kind: 'task', checked: true, text: 'Reviewed\nDone' },
			{ id: b, kind: 'file', fileId: a },
		]),
	)
	expect(
		readWorkspacePage(collaborativeContent(doc, mediaType))?.blocks,
	).toEqual([
		{ id: a, kind: 'task', checked: true, text: 'Reviewed\nDone' },
		{ id: b, kind: 'file', fileId: a },
	])
	doc.destroy()
})
it('shared workspace document: preserves rich page blocks through shared updates', () => {
	const doc = createCollaborativeDocument(content, mediaType)
	const blocks = [
		{
			id: a,
			kind: 'table' as const,
			rows: [
				['Name', 'Notes'],
				['Milo', 'One\nTwo'],
			],
		},
		{
			id: b,
			kind: 'collapse' as const,
			title: 'Details',
			text: 'Section body',
		},
		{
			id: crypto.randomUUID(),
			kind: 'callout' as const,
			text: 'Keep this\nvisible',
		},
		{ id: crypto.randomUUID(), kind: 'contents' as const },
		{ id: crypto.randomUUID(), kind: 'numbered' as const, text: 'First' },
		{
			id: crypto.randomUUID(),
			kind: 'link' as const,
			title: 'Example',
			text: 'https://example.com/',
		},
		{
			id: crypto.randomUUID(),
			kind: 'mermaid' as const,
			text: 'flowchart LR\nA --> B',
		},
	]
	replaceCollaborativeContent(doc, mediaType, writeWorkspacePage(blocks))
	const replica = copy(doc)
	expect(
		readWorkspacePage(collaborativeContent(replica, mediaType))?.blocks,
	).toEqual(readWorkspacePage(writeWorkspacePage(blocks))?.blocks)
	doc.destroy()
	replica.destroy()
})
it('shared workspace document: converges simultaneous human and agent edits without replacing unrelated blocks', () => {
	const base = createCollaborativeDocument(content, mediaType),
		human = copy(base),
		agent = copy(base)
	replaceCollaborativeContent(
		human,
		mediaType,
		writeWorkspacePage([
			{ id: a, kind: 'paragraph', text: 'Hello everyone\nSecond line' },
			{ id: b, kind: 'paragraph', text: 'Ship Friday' },
		]),
	)
	replaceCollaborativeContent(
		agent,
		mediaType,
		writeWorkspacePage([
			{ id: a, kind: 'paragraph', text: 'Hello team\nSecond line' },
			{ id: b, kind: 'paragraph', text: 'Ship Monday' },
		]),
	)
	Y.applyUpdate(human, Y.encodeStateAsUpdate(agent))
	Y.applyUpdate(agent, Y.encodeStateAsUpdate(human))
	const value = collaborativeContent(human, mediaType)
	expect(collaborativeContent(agent, mediaType)).toBe(value)
	expect(
		readWorkspacePage(value)?.blocks.map((b) => ('text' in b ? b.text : '')),
	).toEqual(['Hello everyone\nSecond line', 'Ship Monday'])
	;[base, human, agent].forEach((d) => d.destroy())
})
it('shared workspace document: keeps relative comment anchors attached when an agent inserts text before them', () => {
	const doc = createCollaborativeDocument('Hello team', 'text/plain'),
		text = doc.getText('content')
	const anchor = Y.createRelativePositionFromTypeIndex(text, 6)
	replaceCollaborativeContent(doc, 'text/plain', 'Hello great team')
	expect(Y.createAbsolutePositionFromRelativePosition(anchor, doc)?.index).toBe(
		12,
	)
	doc.destroy()
})
it('shared workspace document: rejects malformed page structure rather than persisting arbitrary CRDT nodes', () => {
	const doc = createCollaborativeDocument(content, mediaType)
	doc.getXmlFragment('default').insert(0, [new Y.XmlElement('script')])
	expect(() => collaborativeContent(doc, mediaType)).toThrow()
	doc.destroy()
})

it('page formatting survives a collaborative checkpoint and a separate block edit', () => {
	const formatted = {
		id: crypto.randomUUID(),
		kind: 'paragraph' as const,
		text: 'Bold and plain',
		marks: [{ style: 'bold' as const, from: 0, to: 4 }],
	}
	const plain = {
		id: crypto.randomUUID(),
		kind: 'paragraph' as const,
		text: 'Notes',
	}
	const doc = createCollaborativeDocument(
		writeWorkspacePage([formatted, plain]),
		mediaType,
	)
	try {
		expect(collaborativeContent(doc, mediaType)).toBe(
			writeWorkspacePage([formatted, plain]),
		)
		const expected = writeWorkspacePage([
			formatted,
			{ ...plain, text: 'Updated notes' },
		])
		replaceCollaborativeContent(doc, mediaType, expected)
		expect(collaborativeContent(doc, mediaType)).toBe(expected)
	} finally {
		doc.destroy()
	}
})

it('preserves local and external Page links when another collaborator edits their target', () => {
	const links = {
		id: a,
		kind: 'paragraph' as const,
		text: 'Jump and read',
		marks: [
			{ style: 'bold' as const, from: 0, to: 2 },
			{ style: 'link' as const, href: '#block-' + b, from: 0, to: 4 },
			{
				style: 'link' as const,
				href: 'https://example.com/notes',
				from: 9,
				to: 13,
			},
		],
	}
	const heading = { id: b, kind: 'heading' as const, text: 'Review' }
	const original = createCollaborativeDocument(
		writeWorkspacePage([links, heading]),
		mediaType,
	)
	const remote = copy(original)
	try {
		expect(
			readWorkspacePage(collaborativeContent(remote, mediaType))?.blocks,
		).toEqual([links, heading])
		const edited = { ...heading, text: 'Review launch' }
		replaceCollaborativeContent(
			remote,
			mediaType,
			writeWorkspacePage([links, edited]),
		)
		Y.applyUpdate(original, Y.encodeStateAsUpdate(remote))
		expect(
			readWorkspacePage(collaborativeContent(original, mediaType))?.blocks,
		).toEqual([links, edited])
	} finally {
		original.destroy()
		remote.destroy()
	}
})

it('keeps the table-of-contents placeholder through a collaborative checkpoint', () => {
	const value = writeWorkspacePage([
		{ id: a, kind: 'toc' },
		{ id: b, kind: 'heading', text: 'Launch plan' },
	])
	const doc = createCollaborativeDocument(value, mediaType)
	try {
		expect(collaborativeContent(doc, mediaType)).toBe(value)
	} finally {
		doc.destroy()
	}
})

it('checkpoints Page tables with merged cells and formatted cell text', () => {
	const value = writeWorkspacePage([
		{
			id: a,
			kind: 'table',
			rows: [
				[{ header: true, colspan: 2, paragraphs: [{ text: 'Plan' }] }],
				[
					{ paragraphs: [{ text: 'Team' }, { text: 'Design' }] },
					{
						paragraphs: [
							{ text: 'Review', marks: [{ style: 'bold', from: 0, to: 6 }] },
						],
					},
				],
			],
		},
	])
	const doc = createCollaborativeDocument(value, mediaType)
	try {
		expect(readWorkspacePage(collaborativeContent(doc, mediaType))).toEqual(
			readWorkspacePage(value),
		)
	} finally {
		doc.destroy()
	}
})

it('applies a suggested edit after text is inserted before the selection', async () => {
	const { createPageSuggestionAnchor, applyCollaborativePageSuggestion } =
		await import('./collaborative-document.ts')
	const paragraph = { id: a, kind: 'paragraph' as const, text: 'Ship Friday' }
	const doc = createCollaborativeDocument(
		writeWorkspacePage([paragraph]),
		mediaType,
	)
	try {
		const anchor = createPageSuggestionAnchor(doc, {
			blockId: a,
			from: 5,
			to: 11,
			revisionId: b,
		})
		expect(anchor.quote).toBe('Friday')
		replaceCollaborativeContent(
			doc,
			mediaType,
			writeWorkspacePage([{ ...paragraph, text: 'Please Ship Friday' }]),
		)
		applyCollaborativePageSuggestion(doc, anchor, 'Monday')
		expect(
			readWorkspacePage(collaborativeContent(doc, mediaType))?.blocks,
		).toEqual([{ ...paragraph, text: 'Please Ship Monday' }])
	} finally {
		doc.destroy()
	}
})

it('keeps concurrent text intact when a suggestion targets changed text', async () => {
	const { createPageSuggestionAnchor, applyCollaborativePageSuggestion } =
		await import('./collaborative-document.ts')
	const paragraph = { id: a, kind: 'paragraph' as const, text: 'Ship Friday' }
	const doc = createCollaborativeDocument(
		writeWorkspacePage([paragraph]),
		mediaType,
	)
	try {
		const anchor = createPageSuggestionAnchor(doc, {
			blockId: a,
			from: 5,
			to: 11,
			revisionId: b,
		})
		const updated = writeWorkspacePage([
			{ ...paragraph, text: 'Ship Saturday' },
		])
		replaceCollaborativeContent(doc, mediaType, updated)
		expect(() =>
			applyCollaborativePageSuggestion(doc, anchor, 'Monday'),
		).toThrow('suggested text changed')
		expect(collaborativeContent(doc, mediaType)).toBe(updated)
	} finally {
		doc.destroy()
	}
})

it('preserves block identity and formatting when applying a multiline suggestion', async () => {
	const { createPageSuggestionAnchor, applyCollaborativePageSuggestion } =
		await import('./collaborative-document.ts')
	const doc = createCollaborativeDocument(
		writeWorkspacePage([
			{
				id: a,
				kind: 'paragraph',
				text: 'Friday only',
				marks: [{ style: 'bold', from: 0, to: 6 }],
			},
		]),
		mediaType,
	)
	try {
		const anchor = createPageSuggestionAnchor(doc, {
			blockId: a,
			from: 0,
			to: 6,
			revisionId: b,
		})
		applyCollaborativePageSuggestion(doc, anchor, 'Monday\nTuesday')
		expect(
			readWorkspacePage(collaborativeContent(doc, mediaType))?.blocks,
		).toEqual([
			{
				id: a,
				kind: 'paragraph',
				text: 'Monday\nTuesday only',
				marks: [
					{ style: 'bold', from: 0, to: 6 },
					{ style: 'bold', from: 7, to: 14 },
				],
			},
		])
	} finally {
		doc.destroy()
	}
})

it('serializes block ranks without moving the XML text or changing anchors', () => {
	const owner = createCollaborativeDocument(content, mediaType)
	const fragment = owner.getXmlFragment('default')
	const originalTextBlock = fragment.get(1)
	initializePageBlockRanks(owner)
	expect(fragment.get(1)).toBe(originalTextBlock)
	expect(collaborativeContent(owner, mediaType)).toBe(content)
	const guest = copy(owner)
	try {
		const [first, second] = readWorkspacePage(content)!.blocks
		const anchor = createPageSuggestionAnchor(owner, {
			blockId: b,
			from: 5,
			to: 11,
			revisionId: a,
		})
		const state = Y.encodeStateVector(owner)
		moveRankedPageBlocks(owner, [b], a)
		const edited = {
			id: second!.id,
			kind: 'paragraph' as const,
			text: 'Ship Friday morning',
		}
		replaceCollaborativeContent(
			guest,
			mediaType,
			writeWorkspacePage([first!, edited]),
		)
		Y.applyUpdate(owner, Y.encodeStateAsUpdate(guest, state))
		Y.applyUpdate(guest, Y.encodeStateAsUpdate(owner, state))
		expect(
			readWorkspacePage(collaborativeContent(owner, mediaType))?.blocks,
		).toEqual([edited, first!])
		expect(collaborativeContent(guest, mediaType)).toBe(
			collaborativeContent(owner, mediaType),
		)
		applyCollaborativePageSuggestion(owner, anchor, 'Monday')
		expect(
			readWorkspacePage(collaborativeContent(owner, mediaType))?.blocks,
		).toEqual([{ ...edited, text: 'Ship Monday morning' }, first!])
		const inserted = {
			id: '00000000-0000-4000-8000-000000000003',
			kind: 'paragraph' as const,
			text: 'New block between the ranked blocks',
		}
		replaceCollaborativeContent(
			owner,
			mediaType,
			writeWorkspacePage([
				{ ...edited, text: 'Ship Monday morning' },
				inserted,
				first!,
			]),
		)
		initializePageBlockRanks(owner)
		const ranks = owner.getMap<number>('page-block-ranks')
		expect(ranks.get(inserted.id)).toBeGreaterThan(ranks.get(b)!)
		expect(ranks.get(inserted.id)).toBeLessThan(ranks.get(a)!)
		const movedAnchor = createPageSuggestionAnchor(owner, {
			blockId: b,
			from: 5,
			to: 11,
			revisionId: a,
		})
		expect(movedAnchor.quote).toBe('Monday')
		applyCollaborativePageSuggestion(owner, movedAnchor, 'Tuesday')
		expect(
			readWorkspacePage(collaborativeContent(owner, mediaType))?.blocks,
		).toEqual([{ ...edited, text: 'Ship Tuesday morning' }, inserted, first!])
	} finally {
		owner.destroy()
		guest.destroy()
	}
})

it('keeps both concurrent moves into the same gap', () => {
	const blocks = [1, 2, 3, 4].map((number) => ({
		id: '00000000-0000-4000-8000-00000000000' + number,
		kind: 'paragraph' as const,
		text: 'Block ' + number,
	}))
	const owner = createCollaborativeDocument(
		writeWorkspacePage(blocks),
		mediaType,
	)
	initializePageBlockRanks(owner)
	const guest = copy(owner)
	try {
		const state = Y.encodeStateVector(owner)
		moveRankedPageBlocks(owner, [blocks[0]!.id], blocks[2]!.id)
		moveRankedPageBlocks(guest, [blocks[3]!.id], blocks[2]!.id)
		Y.applyUpdate(owner, Y.encodeStateAsUpdate(guest, state))
		Y.applyUpdate(guest, Y.encodeStateAsUpdate(owner, state))
		expect(collaborativeContent(guest, mediaType)).toBe(
			collaborativeContent(owner, mediaType),
		)
		expect(
			readWorkspacePage(collaborativeContent(owner, mediaType))?.blocks,
		).toEqual([blocks[1], blocks[0], blocks[3], blocks[2]])
	} finally {
		owner.destroy()
		guest.destroy()
	}
})

it('orders tied block ranks consistently around an unranked block', () => {
	const [first, second] = readWorkspacePage(content)!.blocks
	const inserted = {
		id: '00000000-0000-4000-8000-000000000003',
		kind: 'paragraph' as const,
		text: 'Inserted offline',
	}
	const owner = createCollaborativeDocument(
		writeWorkspacePage([second!, inserted, first!]),
		mediaType,
	)
	const guest = copy(owner)
	try {
		const state = Y.encodeStateVector(owner)
		owner.getMap<number>('page-block-ranks').set(b, 1)
		guest.getMap<number>('page-block-ranks').set(a, 1)
		Y.applyUpdate(owner, Y.encodeStateAsUpdate(guest, state))
		Y.applyUpdate(guest, Y.encodeStateAsUpdate(owner, state))
		expect(collaborativeContent(guest, mediaType)).toBe(
			collaborativeContent(owner, mediaType),
		)
		expect(
			readWorkspacePage(collaborativeContent(owner, mediaType))?.blocks,
		).toEqual([first, inserted, second])
	} finally {
		owner.destroy()
		guest.destroy()
	}
})

it('applies an agent block reorder without losing a concurrent edit', () => {
	const owner = createCollaborativeDocument(content, mediaType)
	const guest = copy(owner)
	try {
		const [first, second] = readWorkspacePage(content)!.blocks
		const edited = {
			...second!,
			kind: 'paragraph' as const,
			text: 'Ship Friday morning',
		}
		replaceCollaborativeContent(
			guest,
			mediaType,
			writeWorkspacePage([first!, edited]),
		)
		replaceCollaborativeContent(
			owner,
			mediaType,
			writeWorkspacePage([second!, first!]),
		)
		Y.applyUpdate(owner, Y.encodeStateAsUpdate(guest))
		expect(
			readWorkspacePage(collaborativeContent(owner, mediaType))?.blocks,
		).toEqual([edited, first])
	} finally {
		owner.destroy()
		guest.destroy()
	}
})

it('retains a block and its offline edits when an agent removes its neighbor', () => {
	const agent = createCollaborativeDocument(content, mediaType)
	const human = copy(agent)
	try {
		const [first, second] = readWorkspacePage(content)!.blocks
		const state = Y.encodeStateVector(agent)
		const anchor = createPageSuggestionAnchor(agent, {
			blockId: second!.id,
			from: 5,
			to: 8,
			revisionId: a,
		})
		replaceCollaborativeContent(
			human,
			mediaType,
			writeWorkspacePage([
				first!,
				{ id: second!.id, kind: 'paragraph', text: 'Ship Friday morning' },
			]),
		)
		replaceCollaborativeContent(
			agent,
			mediaType,
			writeWorkspacePage([
				{ id: second!.id, kind: 'paragraph', text: 'Please ship Friday' },
			]),
		)
		Y.applyUpdate(agent, Y.encodeStateAsUpdate(human, state))
		Y.applyUpdate(human, Y.encodeStateAsUpdate(agent, state))
		expect(collaborativeContent(human, mediaType)).toBe(
			collaborativeContent(agent, mediaType),
		)
		expect(
			readWorkspacePage(collaborativeContent(agent, mediaType))?.blocks,
		).toEqual([
			{ id: second!.id, kind: 'paragraph', text: 'Please ship Friday morning' },
		])
		applyCollaborativePageSuggestion(agent, anchor, 'Mon')
		expect(
			readWorkspacePage(collaborativeContent(agent, mediaType))?.blocks,
		).toEqual([
			{ id: second!.id, kind: 'paragraph', text: 'Please ship Monday morning' },
		])
	} finally {
		agent.destroy()
		human.destroy()
	}
})

it('merges a list indent and a concurrent edit without replacing the item', () => {
	const parent = { id: a, kind: 'bullet' as const, text: 'Parent' }
	const item = { id: b, kind: 'bullet' as const, text: 'Draft' }
	const first = createCollaborativeDocument(
		writeWorkspacePage([parent, item]),
		mediaType,
	)
	const second = copy(first)
	try {
		replaceCollaborativeContent(
			first,
			mediaType,
			writeWorkspacePage([parent, { ...item, listDepth: 1 }]),
		)
		replaceCollaborativeContent(
			second,
			mediaType,
			writeWorkspacePage([parent, { ...item, text: 'Finish draft' }]),
		)
		Y.applyUpdate(first, Y.encodeStateAsUpdate(second))
		Y.applyUpdate(second, Y.encodeStateAsUpdate(first))
		const merged = writeWorkspacePage([
			parent,
			{ ...item, listDepth: 1, text: 'Finish draft' },
		])
		expect(collaborativeContent(first, mediaType)).toBe(merged)
		expect(collaborativeContent(second, mediaType)).toBe(merged)
	} finally {
		first.destroy()
		second.destroy()
	}
})
