import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import { peleAsset } from './pele-asset.ts'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { fixtureCss } from './design-token-css.ts'

let script: string
test.beforeAll(async () => {
	const result = await build({
		stdin: {
			contents: `import React,{useState} from 'react';import{createRoot}from'react-dom/client';import type{FileThread}from'./packages/worker/universal/file-collaboration.ts';import{WorkspacePageEditor}from'./packages/worker/start/pages/workspace-page-editor.tsx';function App(){const[content,setContent]=useState(JSON.stringify({version:1,blocks:[{id:'00000000-0000-4000-8000-000000000001',kind:'heading',text:'Launch checklist'},{id:'00000000-0000-4000-8000-000000000002',kind:'quote',text:'Review with Kent'},{id:'00000000-0000-4000-8000-000000000003',kind:'paragraph',text:'Notes for the team.'}]}));const[readonly,setReadonly]=useState(false);const[threads,setThreads]=useState<FileThread[]>([]);function commentOnTable(){const table=JSON.parse(content).blocks.find(block=>block.kind==='table');if(!table)return;const id='00000000-0000-4000-8000-000000000004';setThreads([{id,fileId:id,revisionId:id,anchor:{kind:'block',blockId:table.id},anchorVersion:1,createdAt:'2026-01-01T00:00:00Z',createdBy:{id,personId:id,name:'Avery',kind:'person',profileId:null,runId:null},resolvedAt:null,resolvedBy:null,version:1,outdated:false}])}return <><button onClick={()=>setReadonly(!readonly)}>Toggle readonly</button><button onClick={commentOnTable}>Add table discussion</button><WorkspacePageEditor threads={threads} content={content} onChange={readonly?undefined:setContent} files={[]} renderFile={()=>null} loadLinkTitle={async()=> "Project plan"}/><output data-testid="page-json">{content}</output></>}createRoot(document.getElementById('root')).render(<App/>);`,
			resolveDir: process.cwd(),
			loader: 'tsx',
		},
		bundle: true,
		plugins: [peleAsset],
		write: false,
		format: 'iife',
		platform: 'browser',
		jsx: 'automatic',
		alias: { '#universal': resolve('packages/worker/universal') },
		define: { 'process.env.NODE_ENV': '"production"' },
	})
	script = result.outputFiles[0]!.text
})
test.beforeEach(async ({ page }) => {
	await page.route('https://document.test/pele.js', (route) =>
		readFile(resolve('node_modules/pele/dist/pele.global.js')).then((body) =>
			route.fulfill({ contentType: 'application/javascript', body }),
		),
	)
	await page.route(/^https:\/\/document\.test\/(?!pele\.js)/, (route) =>
		route.fulfill(
			new URL(route.request().url()).pathname === '/editor.js'
				? { contentType: 'application/javascript', body: script }
				: {
						contentType: 'text/html',
						headers: {
							'content-security-policy':
								"default-src 'self'; script-src 'self' 'nonce-fixture'; frame-src 'self'; style-src 'unsafe-inline'",
						},
						body: `<!doctype html><html><head><meta property="csp-nonce" content="fixture"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${fixtureCss()}*,*::before,*::after{box-sizing:border-box}body{font:16px system-ui;margin:0;padding:0 clamp(18px,3vw,32px)}output{display:none}</style></head><body><div id="root"></div><script src="/editor.js"></script></body></html>`,
					},
		),
	)
	await page.goto('https://document.test/')
	await expect(
		page.getByRole('textbox', { name: 'Page content' }),
	).toBeVisible()
})
test('native selection, copy, cross-block deletion, and undo preserve a single document', async ({
	page,
	context,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	const original = await page.getByTestId('page-json').textContent()
	await editor.click()
	await editor.press('ControlOrMeta+a')
	const selected = await page.evaluate(() => window.getSelection()?.toString())
	expect(selected).toContain('Launch checklist')
	expect(selected).toContain('Review with Kent')
	expect(selected).toContain('Notes for the team.')
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await editor.press('ControlOrMeta+c')
	const copied = await page.evaluate(() => navigator.clipboard.readText())
	expect(copied).toContain('Launch checklist')
	expect(copied).toContain('Review with Kent')
	expect(copied).toContain('Notes for the team.')
	expect(copied).not.toContain('⠿')
	await editor.press('ArrowLeft')
	const start = await page.locator('.block-text').nth(0).boundingBox()
	const end = await page.locator('.block-text').nth(1).boundingBox()
	await page.mouse.move(start!.x + 1, start!.y + start!.height / 2)
	await page.mouse.down()
	await page.mouse.move(end!.x + end!.width - 2, end!.y + end!.height / 2, {
		steps: 12,
	})
	await page.mouse.up()
	expect(
		await page.evaluate(() => window.getSelection()?.toString()),
	).toContain('Review with Kent')
	await editor.press('Backspace')
	await expect(page.getByTestId('page-json')).not.toHaveText(original!)
	await editor.press('ControlOrMeta+z')
	await expect(page.getByTestId('page-json')).toHaveText(original!)
})
test('block controls, splitting, shortcuts, and read-only mode keep working', async ({
	page,
}) => {
	await page
		.getByRole('button', { name: 'Block 2 actions', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Turn into…', exact: true }).click()
	await page.getByRole('option', { name: /Bulleted list/ }).click()
	await expect
		.poll(
			async () =>
				JSON.parse((await page.getByTestId('page-json').textContent())!)
					.blocks[1].kind,
		)
		.toBe('bullet')
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await expect(editor).toBeFocused()
	// ProseMirror updates its selection on selectionchange. An immediate
	// Enter can otherwise split the previously focused bullet.
	await editor.getByText('Notes for the team.', { exact: true }).evaluate(
		(paragraph) =>
			new Promise<void>((resolve) => {
				document.addEventListener('selectionchange', () => resolve(), {
					once: true,
				})
				window.getSelection()!.collapse(paragraph, paragraph.childNodes.length)
			}),
	)
	await page.keyboard.press('Enter')
	await page.keyboard.press('/')
	await page.getByRole('option', { name: /Quote/ }).click()
	await expect
		.poll(
			async () =>
				JSON.parse(
					(await page.getByTestId('page-json').textContent())!,
				).blocks.at(-1).kind,
		)
		.toBe('quote')
	const blocks = JSON.parse(
		(await page.getByTestId('page-json').textContent())!,
	).blocks
	expect(new Set(blocks.map((block: { id: string }) => block.id)).size).toBe(
		blocks.length,
	)
	expect(blocks[2]).toMatchObject({
		kind: 'paragraph',
		text: 'Notes for the team.',
	})
	await page.getByRole('button', { name: 'Toggle readonly' }).click()
	await expect(editor).toHaveAttribute('contenteditable', 'false')
	await expect(
		page.getByRole('button', { name: 'Block 2 actions', exact: true }),
	).toHaveCount(0)
})

test('the page outline links to stable blocks and restores the target after reload', async ({
	page,
}) => {
	const outline = page.getByRole('navigation', { name: 'Page outline' })
	await page.getByText('Outline', { exact: true }).click()
	const link = outline.getByRole('link', { name: 'Launch checklist' })
	const hash = await link.getAttribute('href')
	expect(hash).toBe('#block-00000000-0000-4000-8000-000000000001')
	await link.click()
	await expect(page).toHaveURL(/#block-00000000-0000-4000-8000-000000000001$/)
	await page.reload()
	await expect(page.locator(':target')).toContainText('Launch checklist')
})

test('the link shortcut inserts linked text and edits an existing link at the caret', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.locator('.block-text').last().click()
	await page.keyboard.press('End')
	await page.keyboard.press('Space')
	await page.keyboard.press('ControlOrMeta+k')
	const insert = page.getByRole('dialog', { name: 'Insert link' })
	await insert.getByRole('textbox', { name: 'Link text' }).fill('Project notes')
	await insert
		.getByRole('textbox', { name: 'Link address' })
		.fill('https://example.com/notes')
	await insert.getByRole('button', { name: 'Save link' }).click()
	const link = editor.getByRole('link', { name: 'Project notes' })
	await expect(link).toHaveAttribute('href', 'https://example.com/notes')
	await link.click()
	await page.keyboard.press('ControlOrMeta+k')
	const edit = page.getByRole('dialog', { name: 'Edit link' })
	await expect(edit.getByRole('textbox', { name: 'Link address' })).toHaveValue(
		'https://example.com/notes',
	)
	await edit
		.getByRole('textbox', { name: 'Link address' })
		.fill('https://example.com/updated')
	await edit.getByRole('button', { name: 'Save link' }).click()
	await expect(link).toHaveAttribute('href', 'https://example.com/updated')
})

test('collapsing a Page section preserves its contents and Find reveals a match', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	const contents = page.getByTestId('page-json')
	const original = await contents.textContent()
	const collapse = editor.getByRole('button', {
		name: 'Collapse Launch checklist',
	})
	const notes = editor.getByText('Notes for the team.', { exact: true })
	await collapse.click()
	await expect(notes).toBeHidden()
	await expect(contents).toHaveText(original!)
	const expand = editor.getByRole('button', {
		name: 'Expand Launch checklist',
	})
	await expect(expand).toHaveAttribute('aria-expanded', 'false')
	await page.getByRole('button', { name: 'Find in page' }).click()
	await page
		.getByRole('searchbox', { name: 'Find text' })
		.fill('Notes for the team')
	await expect(notes).toBeVisible()
	await expect(collapse).toHaveAttribute('aria-expanded', 'true')
	await expect(contents).toHaveText(original!)
})

test('word count distinguishes the page from the current selection', async ({
	page,
}) => {
	await page.getByRole('button', { name: 'Word count', exact: true }).click()
	const pageCount = page.getByRole('dialog', { name: 'Page word count' })
	await expect(pageCount.getByText('9 words')).toBeVisible()
	await pageCount.getByRole('button', { name: 'Done' }).click()
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.click()
	await editor
		.getByText('Review with Kent', { exact: true })
		.evaluate((block) => {
			const range = document.createRange()
			range.selectNodeContents(block)
			const selection = window.getSelection()
			selection?.removeAllRanges()
			selection?.addRange(range)
		})
	await page.keyboard.press('ControlOrMeta+Shift+c')
	const selectionCount = page.getByRole('dialog', {
		name: 'Selection word count',
	})
	await expect(selectionCount.getByText('3 words')).toBeVisible()
	await expect(selectionCount.getByText('16 characters')).toBeVisible()
})

test('find shortcuts preserve the query and replacement across modes', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.press('ControlOrMeta+f')
	const panel = page.getByRole('region', { name: 'Find in page' })
	const query = panel.getByRole('searchbox')
	const replace = panel.getByRole('textbox', { name: 'Replace with' })
	const count = panel.getByRole('status')
	await expect(replace).toBeHidden()
	await query.fill('TE')
	await query.press('Shift+Enter')
	await expect(count).toHaveText('2 of 2')
	await query.press('Alt+c')
	await expect(
		panel.getByRole('button', { name: 'Match case' }),
	).toHaveAttribute('aria-pressed', 'true')
	await expect(count).toHaveText('No results')
	await query.press('Alt+c')
	await query.press('Alt+w')
	await expect(count).toHaveText('No results')
	await query.press('Alt+w')
	await expect(count).toHaveText('1 of 2')
	await query.press('ControlOrMeta+h')
	await replace.fill('XX')
	await page.setViewportSize({ width: 320, height: 720 })
	await expect(
		panel.getByRole('button', { name: 'Replace all' }),
	).toBeInViewport({ ratio: 1 })
	await panel.getByRole('button', { name: 'Hide replace' }).click()
	await expect(replace).toBeHidden()
	await editor.press('ControlOrMeta+h')
	await expect(query).toBeFocused()
	await expect(query).toHaveValue('TE')
	await expect(replace).toHaveValue('XX')
	await panel.getByRole('button', { name: 'Replace', exact: true }).click()
	await expect(editor).toContainText('NoXXs for the team.')
	await replace.press('ControlOrMeta+f')
	await expect(query).toBeFocused()
	await expect(replace).toBeHidden()
	await query.press('Escape')
	await expect(panel).toBeHidden()
	await page.getByRole('button', { name: 'Toggle readonly' }).click()
	await page.getByRole('button', { name: 'Find in page' }).click()
	await expect(query).toBeFocused()
	await expect(panel.getByRole('button', { name: 'Show replace' })).toHaveCount(
		0,
	)
})

test('find highlights matches and replace all is a single undo', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.click()
	await page.keyboard.press('ControlOrMeta+f')
	const find = page.getByRole('region', { name: 'Find in page' })
	const query = find.getByRole('searchbox', { name: 'Find text' })
	await query.fill('te')
	await expect(find.getByRole('status')).toHaveText('1 of 2')
	await query.press('Enter')
	await expect(find.getByRole('status')).toHaveText('2 of 2')
	await expect(editor.locator('.page-find-current')).toHaveText('te')
	const wholeWords = find.getByRole('button', { name: 'Whole words' })
	await wholeWords.click()
	await expect(wholeWords).toHaveAttribute('aria-pressed', 'true')
	await expect(find.getByRole('status')).toHaveText('No results')
	await expect(find.getByRole('button', { name: 'Next match' })).toBeDisabled()
	await query.fill('team')
	await expect(find.getByRole('status')).toHaveText('1 of 1')
	await wholeWords.click()
	await expect(wholeWords).toHaveAttribute('aria-pressed', 'false')
	const clearSearch = find.getByRole('button', { name: 'Clear search' })
	await query.focus()
	await page.keyboard.press('Tab')
	await expect(clearSearch).toBeFocused()
	await expect(clearSearch).toHaveCSS('outline-offset', '-3px')
	await clearSearch.click()
	await expect(query).toHaveValue('')
	await expect(query).toBeFocused()
	await expect(find.getByRole('status')).toHaveText('')
	await query.fill('te')
	await find.getByRole('button', { name: 'Previous match' }).click()
	await expect(find.getByRole('status')).toHaveText('2 of 2')
	await find.getByRole('button', { name: 'Show replace' }).click()
	await find.getByRole('textbox', { name: 'Replace with' }).fill('XX')
	await find.getByRole('button', { name: 'Replace all' }).click()
	await expect(editor).toContainText('NoXXs for the XXam.')
	await query.press('Escape')
	await expect(find).toBeHidden()
	await expect(editor).toBeFocused()
	await editor.press('ControlOrMeta+z')
	await expect(editor).toContainText('Notes for the team.')

	await editor.press('ControlOrMeta+f')
	await expect(query).toBeFocused()
	await page.keyboard.press('Tab')
	await page.keyboard.press('Tab')
	await expect(wholeWords).toBeFocused()
	await expect(
		page.getByText('Whole words (Alt+W)', { exact: true }),
	).toBeVisible()
	await wholeWords.press('Escape')
	await expect(find).toBeHidden()
	await expect(editor).toBeFocused()
})

test('rich paste preserves headings, list types, tasks, and code whitespace', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.click()
	await editor.press('ControlOrMeta+a')
	await editor.evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData(
			'text/html',
			[
				'<h4>Rollout</h4>',
				'<ol><li><p>First</p><ul><li><p>Nested</p></li></ul></li><li><p>Second</p></li></ol>',
				'<ul><li><p>One bullet</p></li><li><input type="checkbox" checked>Done task</li></ul>',
				'<blockquote><p>Quoted text</p></blockquote>',
				'<pre><code>if (ready) {\n  launch()\n}</code></pre>',
			].join(''),
		)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect
		.poll(async () =>
			JSON.parse(
				(await page.getByTestId('page-json').textContent())!,
			).blocks.map(({ id: _id, ...block }: { id: string }) => block),
		)
		.toEqual([
			{ kind: 'heading', text: 'Rollout' },
			{ kind: 'ordered', text: 'First' },
			{ kind: 'bullet', text: 'Nested', listDepth: 1 },
			{ kind: 'ordered', text: 'Second' },
			{ kind: 'bullet', text: 'One bullet' },
			{ kind: 'task', text: 'Done task', checked: true },
			{ kind: 'quote', text: 'Quoted text' },
			{ kind: 'code', text: 'if (ready) {\n  launch()\n}' },
		])
	const second = editor
		.locator('.workspace-block')
		.filter({ hasText: 'Second' })
	const secondId = await second.getAttribute('data-page-block-id')
	await second.locator('.block-text').click()
	await page.keyboard.press('Tab')
	await expect(second).toHaveAttribute('data-list-depth', '1')
	await page.keyboard.press('Shift+Tab')
	await expect(second).toHaveAttribute('data-list-depth', '0')
	await expect(second).toHaveAttribute('data-page-block-id', secondId!)
})

test('pasted inline formatting survives page serialization', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.click()
	await editor.press('ControlOrMeta+a')
	await editor.evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData(
			'text/html',
			'<p><strong>Bold <em>both</em></strong> and <u>underlined</u></p>',
		)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	await expect(editor.locator('strong em')).toHaveText('both')
	await expect(editor.locator('u')).toHaveText('underlined')
	await expect
		.poll(
			async () =>
				JSON.parse((await page.getByTestId('page-json').textContent())!)
					.blocks[0].marks,
		)
		.toEqual([
			{ style: 'bold', from: 0, to: 9 },
			{ style: 'italic', from: 5, to: 9 },
			{ style: 'underline', from: 14, to: 24 },
		])
	await editor.locator('u').evaluate((element) => {
		const range = document.createRange()
		range.selectNodeContents(element)
		const selection = window.getSelection()
		selection?.removeAllRanges()
		selection?.addRange(range)
	})
	await page
		.getByRole('toolbar', { name: 'Text selection' })
		.getByRole('button', { name: 'Bold', exact: true })
		.click()
	await expect(editor.locator('u')).toContainText('underlined')
	await expect(editor.locator('strong').last()).toHaveText('underlined')
})

test('pasted tables preserve their cells and accept row edits', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.click()
	await editor.press('ControlOrMeta+a')
	await editor.evaluate((element) => {
		const clipboardData = new DataTransfer()
		clipboardData.setData(
			'text/html',
			'<table><tr><th>Team</th><th>Plan</th></tr><tr><td><p>Design</p></td><td><p><b>Review</b></p></td></tr></table>',
		)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	const table = editor.getByRole('table')
	await expect(table.getByRole('columnheader', { name: 'Team' })).toBeVisible()
	await expect(
		table.getByRole('cell', { name: 'Review' }).locator('strong'),
	).toBeVisible()
	const cell = table.getByRole('cell', { name: 'Design' })
	await cell.click({ button: 'right' })
	await page
		.getByRole('menuitem', { name: 'Insert row below', exact: true })
		.click()
	await expect(table.getByRole('row')).toHaveCount(3)
	await table.getByRole('row').last().getByRole('cell').first().click()
	await page.keyboard.insertText('Engineering')
	await expect(page.getByTestId('page-json')).toContainText('Engineering')
	await page.getByRole('button', { name: 'Word count', exact: true }).click()
	await expect(
		page.getByRole('dialog', { name: 'Page word count' }).getByText('5 words'),
	).toBeVisible()
})

test('wide tables use the page width and scroll within the table on mobile', async ({
	page,
}, testInfo) => {
	await page.setViewportSize({ width: 1280, height: 800 })
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.press('ControlOrMeta+End')
	await editor.press('Enter')
	await editor.evaluate((element) => {
		const row = (tag: 'th' | 'td', values: Array<string>) =>
			`<tr>${values.map((value) => `<${tag}>${value}</${tag}>`).join('')}</tr>`
		const clipboardData = new DataTransfer()
		clipboardData.setData(
			'text/html',
			`<table>${row('th', ['Owner', 'Team', 'Status', 'Priority', 'Start', 'End', 'Source', 'Region', 'Notes', 'Next step'])}${row('td', ['Avery', 'Design', 'Ready', 'High', 'Monday', 'Friday', 'Referral', 'West', 'Reviewed', 'Schedule'])}</table>`,
		)
		element.dispatchEvent(
			new ClipboardEvent('paste', {
				clipboardData,
				bubbles: true,
				cancelable: true,
			}),
		)
	})
	const prose = editor.getByText('Notes for the team.', { exact: true })
	const table = editor.getByRole('table')
	const scroller = editor.locator('.workspace-table-scroll')
	await expect(table.getByRole('columnheader').last()).toHaveText('Next step')
	const desktopBounds = (await scroller.boundingBox())!
	const proseBounds = (await prose.boundingBox())!
	expect(proseBounds.width).toBe(840)
	expect(desktopBounds.x).toBeLessThan(proseBounds.x)
	// The table should reach both edges inside the page padding, excluding
	// the space reserved by scrollbar-gutter on platforms with classic scrollbars.
	const content = (await page.locator('#root').boundingBox())!
	expect(desktopBounds.x).toBe(content.x)
	expect(desktopBounds.width).toBe(content.width)
	expect((await table.boundingBox())!.width).toBeGreaterThan(proseBounds.width)
	await expect(table.getByRole('columnheader').last()).toBeInViewport()
	await page.screenshot({
		path: testInfo.outputPath('files-table-desktop.png'),
	})

	await page.getByRole('button', { name: 'Toggle readonly' }).click()
	await expect(editor).toHaveAttribute('contenteditable', 'false')
	expect(await scroller.boundingBox()).toEqual(desktopBounds)

	await page.getByRole('button', { name: 'Add table discussion' }).click()
	const marker = editor.getByRole('button', {
		name: 'Open discussion on this block',
	})
	await expect(marker).toBeVisible()
	await page.setViewportSize({ width: 375, height: 800 })
	const { offsetWidth, scrollWidth } = await page.evaluate(() => {
		const { offsetWidth, scrollWidth } = document.documentElement
		return { offsetWidth, scrollWidth }
	})
	expect(scrollWidth).toBe(offsetWidth)
	expect((await scroller.boundingBox())!.width).toBeLessThan(offsetWidth)
	const lastCell = table.getByRole('cell', { name: 'Schedule' })
	await expect(lastCell).not.toBeInViewport()
	await scroller.evaluate((element) => {
		element.scrollLeft = element.scrollWidth
	})
	await expect(lastCell).toBeInViewport()
	await expect(marker).toBeInViewport()
	const lastHeader = (await table
		.getByRole('columnheader')
		.last()
		.boundingBox())!
	expect(lastHeader.x + lastHeader.width).toBeLessThan(
		(await marker.boundingBox())!.x,
	)
	expect(await page.evaluate(() => window.scrollX)).toBe(0)
	await page.screenshot({
		path: testInfo.outputPath('files-table-mobile.png'),
	})
})

test('moves a selected group of blocks with their IDs and selection intact', async ({
	page,
}) => {
	const editor = page.getByRole('textbox', { name: 'Page content' })
	const saved = page.getByTestId('page-json')
	const original = (await saved.textContent())!
	const originalBlocks = JSON.parse(original).blocks
	await editor.focus()
	await editor.evaluate((element) => {
		const [, quote, paragraph] = element.querySelectorAll('.block-text')
		const range = document.createRange()
		const text = (block: Element) =>
			document.createTreeWalker(block, NodeFilter.SHOW_TEXT).nextNode()!
		range.setStart(text(quote!), 0)
		range.setEnd(text(paragraph!), 5)
		const selection = window.getSelection()!
		selection.removeAllRanges()
		selection.addRange(range)
	})
	await page.getByRole('button', { name: 'Move selected blocks up' }).click()
	const moved = JSON.stringify({
		version: 1,
		blocks: [originalBlocks[1], originalBlocks[2], originalBlocks[0]],
	})
	await expect(saved).toHaveText(moved)
	await expect
		.poll(() => page.evaluate(() => window.getSelection()?.toString()))
		.toContain('Notes')
	await editor.press('Alt+Shift+ArrowDown')
	await expect(saved).toHaveText(original)
	await editor.press('ControlOrMeta+z')
	await expect(saved).toHaveText(moved)
})

test('new page blocks keep their content when edited and viewed read-only', async ({
	page,
	context,
}) => {
	const add = async (kind: string) => {
		await page.getByRole('button', { name: 'Add block', exact: true }).click()
		await page.getByRole('option', { name: kind, exact: true }).click()
	}
	await add('Table')
	const table = page.locator('.tiptap table')
	await expect(table.getByRole('row')).toHaveCount(2)
	const header = table.getByRole('columnheader').first()
	await header.click()
	await page.keyboard.insertText('Owner')
	await expect(header).toHaveText('Owner')
	await page.keyboard.press('Shift+ArrowRight')
	await expect(table.locator('.selectedCell')).toHaveCount(2)
	await page.keyboard.press('ArrowLeft')
	await page.keyboard.press('Tab')
	await page.keyboard.insertText('Status')
	await expect(table.getByRole('columnheader').nth(1)).toHaveText('Status')
	await page.keyboard.press('Home')
	await page.keyboard.press('Backspace')
	await expect(header).toHaveText('Owner')
	await expect(table.getByRole('columnheader').nth(1)).toHaveText('Status')
	await page.getByRole('button', { name: 'Add column' }).click()
	await page.getByRole('button', { name: 'Add row' }).click()
	await expect(table.getByRole('row')).toHaveCount(3)
	await expect(table.getByRole('row').first().locator('th, td')).toHaveCount(3)
	const firstBodyCell = table.getByRole('row').nth(1).getByRole('cell').first()
	await firstBodyCell.click()
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.evaluate(() =>
		navigator.clipboard.writeText('Avery\tReady\nMilo\tDraft'),
	)
	await page.keyboard.press('ControlOrMeta+v')
	await expect(firstBodyCell).toHaveText('Avery')
	await expect(
		table.getByRole('row').last().getByRole('cell').nth(1),
	).toHaveText('Draft')

	await add('Callout')
	const callout = page.locator('[data-kind="callout"] .block-text')
	await callout.click()
	await page.keyboard.insertText('Review before sharing.')
	await expect(callout).toHaveText('Review before sharing.')
	await add('Collapsible block')
	const title = page.getByRole('textbox', { name: 'Section title' })
	const section = page.locator('.tiptap details')
	const body = section.locator('.block-text')
	await title.click()
	await expect(title).toBeFocused()
	await title.fill('More context')
	await expect(title).toHaveValue('More context')
	await expect(body).toHaveText('')
	await body.click()
	await page.keyboard.insertText('Background')
	await expect(body).toHaveText('Background')
	await expect(title).toHaveValue('More context')

	await page.getByRole('button', { name: 'Toggle readonly' }).click()
	await expect(page.getByRole('button', { name: 'Add row' })).toHaveCount(0)
	await expect(header).toHaveText('Owner')
	await expect(table.getByRole('columnheader').nth(1)).toHaveText('Status')
	await expect(callout).toBeVisible()
	const summary = section.locator('summary')
	await expect(summary).toHaveText('More context')
	if (await body.isVisible()) await summary.click()
	await expect(body).toBeHidden()
	await summary.click()
	await expect(body).toBeVisible()
})

test('numbered items, contents, link cards and diagrams update in the editor', async ({
	page,
}) => {
	let rendererRequests = 0
	page.on('request', (request) => {
		if (new URL(request.url()).pathname === '/pele.js') rendererRequests++
	})
	const add = async (kind: string) => {
		await page.getByRole('button', { name: 'Add block', exact: true }).click()
		await page.getByRole('option', { name: kind, exact: true }).click()
	}
	await add('Numbered list')
	const numbered = page.locator('[data-kind="ordered"]')
	await numbered.first().locator('.block-text').click()
	await page.keyboard.insertText('Draft')
	await page.keyboard.press('Enter')
	await page.keyboard.insertText('Review')
	await expect(numbered.locator('.block-number')).toHaveCount(2)
	await expect(numbered.locator('.block-text')).toHaveText(['Draft', 'Review'])

	await add('Table of contents')
	const contents = page.getByRole('navigation', { name: 'Table of contents' })
	const heading = page.locator('[data-kind="heading"] .block-text')
	const headingId = JSON.parse(
		(await page.getByTestId('page-json').textContent())!,
	).blocks.find((block: { kind: string }) => block.kind === 'heading').id
	await contents.getByRole('link', { name: 'Launch checklist' }).click()
	await expect(page).toHaveURL(new RegExp(`#block-${headingId}$`))
	await heading.click()
	await page.keyboard.press('End')
	await page.keyboard.insertText(' draft')
	await expect(
		contents.getByRole('link', { name: 'Launch checklist draft' }),
	).toBeVisible()

	await add('Link card')
	const url = page.locator('[aria-label="Link URL"]')
	await url.click()
	await page.keyboard.insertText('https://example.com/plan')
	await page.getByRole('button', { name: 'Fetch page title' }).click()
	await expect(page.getByRole('textbox', { name: 'Link title' })).toHaveValue(
		'Project plan',
	)
	await page.getByRole('button', { name: 'Done', exact: true }).click()
	const link = page.getByRole('link', { name: /Project plan/ })
	await expect(link).toHaveAttribute('href', 'https://example.com/plan')
	await expect(link).toContainText('Project plan')
	await expect(link).toContainText('example.com')

	await add('Mermaid diagram')
	await expect(page.getByTitle('Mermaid diagram')).toHaveCount(0)
	expect(rendererRequests).toBe(0)
	const source = page.locator('[aria-label="Mermaid source"]')
	await source.click()
	await page.keyboard.insertText('flowchart LR')
	await page.keyboard.press('Enter')
	await page.keyboard.insertText('A[Draft] --> B[Publish]')
	const frame = page.frameLocator('iframe[title="Mermaid diagram"]')
	await expect(frame.locator('svg')).toBeVisible()
	await expect(frame.locator('svg').getByText('Publish')).toBeVisible()
	expect(rendererRequests).toBe(1)
	await page.getByRole('button', { name: 'Toggle readonly' }).click()
	await expect(source).toBeHidden()
	await expect(frame.locator('svg')).toBeVisible()
	await expect(link).toBeVisible()
	const renamed = contents.getByRole('link', { name: 'Launch checklist draft' })
	await expect(renamed).toHaveAttribute('href', '#block-' + headingId)
	await renamed.click()
	await expect(page.locator(':target')).toContainText('Launch checklist draft')
})
