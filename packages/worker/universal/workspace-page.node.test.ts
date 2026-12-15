import { expect, test } from 'vitest'
import { importMarkdownPage } from './page-markdown-import.ts'
import {
	patchWorkspacePage,
	readWorkspacePage,
	workspacePageFileReferences,
	workspacePageMarkdown,
	workspacePagePrintDocument,
	writeWorkspacePage,
} from './workspace-page.ts'
const a = '00000000-0000-4000-8000-000000000001'
const b = '00000000-0000-4000-8000-000000000002'
const c = '00000000-0000-4000-8000-000000000003'

test('nested list depth survives Markdown round trips and prints as nested lists', () => {
	const content = importMarkdownPage(
		'1. Parent\n    - Child\n        - [ ] Grandchild\n2. Sibling',
	)
	const items = readWorkspacePage(content)?.blocks.map(
		({ id: _id, ...block }) => block,
	)
	expect(items).toEqual([
		{ kind: 'ordered', text: 'Parent' },
		{ kind: 'bullet', text: 'Child', listDepth: 1 },
		{ kind: 'task', text: 'Grandchild', checked: false, listDepth: 2 },
		{ kind: 'ordered', text: 'Sibling' },
	])
	const markdown = workspacePageMarkdown('Checklist', content, [])
	const reimported = readWorkspacePage(
		importMarkdownPage(markdown),
	)?.blocks.slice(1)
	expect(reimported?.map(({ id: _id, ...block }) => block)).toEqual(items)
	const print = workspacePagePrintDocument('Checklist', content, [])
	expect(print).toMatch(
		/<ol><li[^>]+>Parent<ul><li[^>]+>Child<ul class="task-list">/,
	)
})

test('block batches preserve ids and unrelated blocks, and reject broken anchors atomically', () => {
	const content = writeWorkspacePage([
		{ id: a, kind: 'paragraph', text: 'Keep this' },
		{ id: b, kind: 'task', text: 'Do this' },
	])
	const updated = patchWorkspacePage(content, [
		{
			kind: 'replace',
			block: { id: b, kind: 'task', text: 'Done', checked: true },
		},
		{
			kind: 'insert',
			after_id: b,
			block: { id: c, kind: 'heading', text: 'Next' },
		},
		{ kind: 'move', block_id: c, after_id: null },
	])
	expect(readWorkspacePage(updated)?.blocks).toEqual([
		{ id: c, kind: 'heading', text: 'Next' },
		{ id: a, kind: 'paragraph', text: 'Keep this' },
		{ id: b, kind: 'task', text: 'Done', checked: true },
	])
	expect(() =>
		patchWorkspacePage(content, [
			{ kind: 'remove', block_id: b },
			{ kind: 'move', block_id: a, after_id: c },
		]),
	).toThrow('operations[1]: No block has after_id')
	expect(readWorkspacePage(content)?.blocks).toHaveLength(2)
	expect(() =>
		patchWorkspacePage(content, [
			{
				kind: 'insert',
				after_id: null,
				block: { id: a, kind: 'paragraph', text: 'Duplicate' },
			},
		]),
	).toThrow('already exists')
	expect(() =>
		patchWorkspacePage(content, [{ kind: 'move', block_id: a, after_id: a }]),
	).toThrow('operations[0]: Set after_id to a different block')
})

test('Markdown exports preserve tasks, multiline quotes, literal markup, code fences and attachment links', () => {
	const content = writeWorkspacePage([
		{ id: a, kind: 'task', text: 'Ship *literal* text', checked: true },
		{ id: b, kind: 'quote', text: 'First\nSecond' },
		{ id: c, kind: 'code', text: '```js\nconst value = 1\n```' },
		{ id: '00000000-0000-4000-8000-000000000004', kind: 'file', fileId: a },
	])
	const exported = workspacePageMarkdown('Launch', content, [
		{ id: a, name: 'Report.csv', href: 'https://example.test/files?id=' + a },
	])
	expect(exported).toContain('- [x] Ship \\*literal\\* text')
	expect(exported).toContain('> First\n> Second')
	expect(exported).toContain('````\n```js\nconst value = 1\n```\n````')
	expect(exported).toContain(
		'[Report.csv](<https://example.test/files?id=' + a + '>)',
	)
})

test('Markdown export preserves overlapping styles and escapes formatted table cells', () => {
	const content = writeWorkspacePage([
		{
			id: a,
			kind: 'paragraph',
			text: 'Bold both',
			marks: [
				{ style: 'bold', from: 0, to: 9 },
				{ style: 'italic', from: 5, to: 9 },
			],
		},
		{
			id: b,
			kind: 'table',
			rows: [
				[
					{
						colspan: 2,
						header: true,
						paragraphs: [
							{
								text: '<script>',
								marks: [{ style: 'code', from: 0, to: 8 }],
							},
						],
					},
				],
			],
		},
	])
	const markdown = workspacePageMarkdown('Page', content, [])
	expect(markdown).toContain('**Bold *both***')
	expect(markdown).toContain(
		'<th colspan="2"><p><code>&lt;script&gt;</code></p></th>',
	)
	expect(markdown).not.toContain('<script>')
})

test('simple Page tables export as Markdown tables with formatting', () => {
	const content = writeWorkspacePage([
		{
			id: a,
			kind: 'table',
			rows: [
				[{ header: true, paragraphs: [{ text: 'Status' }] }],
				[
					{
						paragraphs: [
							{ text: 'Ready', marks: [{ style: 'bold', from: 0, to: 5 }] },
						],
					},
				],
			],
		},
	])
	expect(workspacePageMarkdown('Page', content, [])).toContain(
		'| Status |\n| --- |\n| **Ready** |',
	)
})

test('Page print uses stable heading links and safe, formatted document content', () => {
	const content = writeWorkspacePage([
		{ id: a, kind: 'toc' },
		{ id: b, kind: 'heading', text: 'Plan <script>' },
		{
			id: c,
			kind: 'task',
			text: 'Ready',
			checked: true,
			marks: [{ style: 'bold', from: 0, to: 5 }],
		},
		{ id: '00000000-0000-4000-8000-000000000004', kind: 'file', fileId: a },
	])
	const document = workspacePagePrintDocument('Launch <plan>', content, [
		{ id: a, name: 'Attachment', href: 'javascript:alert(1)' },
	])
	expect(document).toContain('<h1>Launch &lt;plan&gt;</h1>')
	expect(document).toContain('href="#block-' + b + '"')
	expect(document).toContain(
		'<h2 id="block-' + b + '">Plan &lt;script&gt;</h2>',
	)
	expect(document).toContain('☑</span> <strong>Ready</strong>')
	expect(document).not.toContain('javascript:')
})

test('Page links survive Markdown and print export, and unsafe URLs are rejected', () => {
	const href = 'https://example.com/plan?section=one&source=page'
	const content = writeWorkspacePage([
		{
			id: a,
			kind: 'paragraph',
			text: 'Launch plan',
			marks: [
				{ style: 'bold', from: 0, to: 6 },
				{ style: 'link', href, from: 0, to: 11 },
			],
		},
	])
	expect(workspacePageMarkdown('Page', content, [])).toContain(
		'[**Launch** plan](<' + href + '>)',
	)
	expect(workspacePagePrintDocument('Page', content, [])).toContain(
		'href="https://example.com/plan?section=one&amp;source=page"',
	)
	expect(
		readWorkspacePage(content.replace(href, 'javascript:alert(1)')),
	).toBeNull()
	expect(
		readWorkspacePage(content.replace(href, '//example.com/plan')),
	).toBeNull()
})

test.each(['heading', 'paragraph', 'bullet'] as const)(
	'links to a %s carry a stable target into Markdown and print exports',
	(kind) => {
		const href = '#block-' + b
		const content = writeWorkspacePage([
			{
				id: a,
				kind: 'paragraph',
				text: 'Jump',
				marks: [{ style: 'link', href, from: 0, to: 4 }],
			},
			{ id: b, kind, text: 'Review' },
		])
		expect(workspacePageMarkdown('Page', content, [])).toContain(
			'[Jump](<' + href + '>)',
		)
		expect(workspacePageMarkdown('Page', content, [])).toContain(
			'<a id="block-' + b + '"></a>',
		)
		expect(workspacePagePrintDocument('Page', content, [])).toContain(
			'<a href="' + href + '">Jump</a>',
		)
		expect(readWorkspacePage(content.replace(href, '#unexpected'))).toBeNull()
	},
)

test('callouts keep their distinct style in Markdown and print', () => {
	const content = writeWorkspacePage([
		{
			id: a,
			kind: 'callout',
			text: 'Review before publishing.\nAsk the owner.',
		},
	])
	expect(workspacePageMarkdown('Launch', content, [])).toContain(
		'> [!NOTE]\n> Review before publishing.\n> Ask the owner.',
	)
	expect(workspacePagePrintDocument('Launch', content, [])).toContain(
		'class="callout">Review before publishing.<br>Ask the owner.</aside>',
	)
})

test('Markdown exports stable heading links, numbered runs, link cards and Mermaid source', () => {
	const content = writeWorkspacePage([
		{ id: a, kind: 'contents' },
		{ id: b, kind: 'heading', text: 'Launch plan' },
		{ id: c, kind: 'numbered', text: 'Draft' },
		{ id: crypto.randomUUID(), kind: 'numbered', text: 'Publish' },
		{
			id: crypto.randomUUID(),
			kind: 'link',
			title: 'Project plan',
			text: 'https://example.com/plan',
		},
		{ id: crypto.randomUUID(), kind: 'numbered', text: 'Review' },
		{ id: crypto.randomUUID(), kind: 'mermaid', text: 'flowchart LR\nA --> B' },
	])
	const markdown = workspacePageMarkdown('Launch', content, [])
	expect(markdown).toContain(`[Launch plan](#block-${b})`)
	expect(markdown).toContain(`<a id="block-${b}"></a>`)
	expect(markdown).toContain('1. Draft\n2. Publish')
	expect(markdown).toContain(
		'[Project plan](<https://example.com/plan>)\n\n1. Review',
	)
	expect(markdown).toContain('```mermaid\nflowchart LR\nA --> B\n```')
})

test('heading and paragraph workspace Page links are indexed by origin and file id', () => {
	const target = '00000000-0000-4000-8000-000000000010'
	const href = 'http://127.0.0.1:3847/@launch/-/files?file=' + target
	const heading = {
		id: a,
		kind: 'heading' as const,
		text: 'Review steps for the copy',
		marks: [{ style: 'link' as const, href, from: 0, to: 25 }],
	}
	expect(workspacePageFileReferences([heading])).toEqual([
		{ fileId: target, path: 'http://127.0.0.1:3847/@launch/-/files' },
	])
	expect(
		workspacePageFileReferences([
			{
				id: b,
				kind: 'paragraph',
				text: 'Target',
				marks: [
					{
						style: 'link',
						href: 'https://kody.codes/@launch/-/files?file=' + target,
						from: 0,
						to: 6,
					},
				],
			},
		]),
	).toEqual([{ fileId: target, path: 'https://kody.codes/@launch/-/files' }])
})
