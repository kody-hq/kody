import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { build } from 'esbuild'
import { peleAsset } from './pele-asset.ts'
import { resolve } from 'node:path'

let script: string
test.beforeAll(async () => {
	const result = await build({
		stdin: {
			loader: 'tsx',
			resolveDir: process.cwd(),
			contents: `
import React,{useState,useRef}from'react';import{createRoot}from'react-dom/client';
import{Awareness}from'y-protocols/awareness';import{FileComments}from'./packages/worker/start/pages/file-comments.tsx';import{WorkspacePageEditor}from'./packages/worker/start/pages/workspace-page-editor.tsx';import{createCollaborativeDocument}from'./packages/worker/universal/collaborative-document.ts';
const self={id:'jane',personId:'jane',name:'jane',kind:'person',profileId:null,runId:null},kent={...self,id:'kent',personId:'kent',name:'kent'};
const blocks=['Confirm the launch date with Kent.','Review the invitation before sending.'].map((text,i)=>({id:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),kind:'paragraph',text}));const content=JSON.stringify({version:1,blocks});const doc=createCollaborativeDocument(content,'application/vnd.kody.page+json');const room={doc,awareness:new Awareness(doc),subscribeToAgentEdits:()=>()=>{},getSnapshot:()=>({snapshot:{actor:self,revisionId:'revision'}})};
const initialThreads=blocks.map((block,i)=>({id:'thread-'+i,fileId:'file',anchor:{kind:'block',blockId:block.id,quote:block.text},anchorVersion:1,revisionId:'revision',createdAt:'2026-11-06T00:00:00Z',createdBy:kent,resolvedAt:i?'2026-11-06T01:00:00Z':null,resolvedBy:i?self:null,version:0,outdated:false}));
const initialComments=initialThreads.map((thread,i)=>({id:'comment-'+i,threadId:thread.id,body:i?'Invitation reviewed.':'Please check the date, @jane.',author:i?self:kent,createdAt:thread.createdAt,editedAt:null,deletedAt:null,version:0}));
function App(){const [people,setPeople]=useState([self,kent]);window.updateCandidates=(keys)=>setPeople(keys.map(index=>[self,kent][index]));const root=useRef(null),fail=useRef(false),queue=useRef(false);const[threads,setThreads]=useState(initialThreads),[comments,setComments]=useState(initialComments),[open,setOpen]=useState(false),[active,setActive]=useState(null),[composing,setComposing]=useState(false),[anchor,setAnchor]=useState({kind:'file'}),[error,setError]=useState(''),[notifications,setNotifications]=useState([{id:'notice',threadId:'thread-0',read:false}]);
function select(thread){setActive(thread.id);setAnchor(thread.anchor);setComposing(false);setOpen(true);setNotifications([])}
function start(value){setAnchor(value);setActive(null);setComposing(true);setOpen(true)}
function close(){setOpen(false);setActive(null);setComposing(false);requestAnimationFrame(()=>root.current?.querySelector('[aria-label="Page content"]')?.focus({preventScroll:true}))}
async function run(command){setError('');await new Promise(resolve=>setTimeout(resolve,30));if(fail.current){fail.current=false;setError('Connection lost. Try again.');return false}if(queue.current){queue.current=false;return true}const now=new Date().toISOString();if(command.kind==='create'){setThreads(all=>[...all,{...initialThreads[0],id:command.threadId,anchor:command.anchor,createdBy:self,createdAt:now}]);setComments(all=>[...all,{...initialComments[0],id:command.commentId,threadId:command.threadId,body:command.body,author:self,createdAt:now}])}else if(command.kind==='reply'){setComments(all=>[...all,{...initialComments[0],id:command.commentId,threadId:command.threadId,body:command.body,author:self,createdAt:now}])}else if(command.kind==='resolve'){setThreads(all=>all.map(thread=>thread.id===command.threadId?{...thread,version:thread.version+1,resolvedAt:command.resolved?now:null,resolvedBy:command.resolved?self:null}:thread))}else if(command.kind==='edit'){setComments(all=>all.map(comment=>comment.id===command.commentId?{...comment,version:comment.version+1,body:command.body,editedAt:now}:comment))}else if(command.kind==='remove'){setComments(all=>all.map(comment=>comment.id===command.commentId?{...comment,body:'',deletedAt:now,version:comment.version+1}:comment))}return true}
return <><header><output aria-label="Comment anchor">{anchor.kind}</output><button onClick={()=>setOpen(true)}>Comments</button><button onClick={()=>{fail.current=true}}>Fail next save</button><button onClick={()=>{queue.current=true}}>Queue next save</button></header><main style={{display:'grid',gridTemplateColumns:open?'minmax(0,1fr) 300px':'minmax(0,1fr)',gap:24,padding:32}}><div ref={root}><h1>Launch</h1><WorkspacePageEditor content={content} onChange={()=>{}} collaboration={room} files={[]} renderFile={()=>null} threads={threads} activeThreadId={open?active:null} draftAnchor={composing?anchor:undefined} onSelectThread={select} onComment={start}/></div>{open&&<FileComments threads={threads} comments={comments} actor={self} actors={people} canComment={true} manage={true} notifications={notifications} activeId={active} composing={composing} anchor={anchor} draftScope="test.comment-draft" onSelect={select} onCreated={(id,value)=>{setActive(id);setAnchor(value);setComposing(false)}} onBack={()=>{setActive(null);setComposing(false)}} onClose={close} onNew={()=>start({kind:'file'})} run={run} commandError={error} documentRoot={root} moreThreads={false} moreComments={false} loadThreads={async()=>{}} loadComments={async()=>{}}/>}</main></>};createRoot(document.getElementById('root')).render(<App/>);
`,
		},
		bundle: true,
		plugins: [peleAsset],
		write: false,
		platform: 'browser',
		format: 'iife',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		alias: { '#universal': resolve('packages/worker/universal') },
		define: { 'process.env.NODE_ENV': '"production"' },
	})
	script = result.outputFiles[0]!.text
})
test.beforeEach(({ page }) => serveFixture(page))
async function serveFixture(page: Page) {
	await page.route('https://comments.test/**', (route) =>
		route.fulfill(
			new URL(route.request().url()).pathname === '/app.js'
				? { contentType: 'application/javascript', body: script }
				: {
						contentType: 'text/html',
						body: `<!doctype html><html lang="en"><head><title>Comment interaction fixture</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--color-primary:#178b4a;--color-primary-text:#126835;--color-surface:#fff;--color-background:#fff;--color-text:#202124;--color-text-muted:#62676e;--color-border:#ddd;--color-danger:#b22;--font-family:system-ui;--font-family-mono:monospace;--font-size-xs:12px;--font-size-sm:14px}body{font:14px system-ui;margin:0}button,textarea,select{font:inherit}@media(max-width:760px){main{grid-template-columns:minmax(0,1fr)!important}}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
					},
		),
	)
}

test('selection creates a real Yjs text anchor, focuses the composer, and preserves document focus when reopening a thread', async ({
	page,
}) => {
	const errors: Array<string> = []
	page.on('pageerror', (error) => errors.push(error.message))
	await page.goto('https://comments.test/')
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.focus()
	await editor.press('ControlOrMeta+Home')
	await editor.press('Shift+End')
	await expect(
		page.getByRole('button', { name: 'Comment on selection', exact: true }),
	).toBeVisible()
	await page
		.getByRole('button', { name: 'Comment on selection', exact: true })
		.click()
	const composer = page.getByRole('textbox', {
		name: 'New comment',
		exact: true,
	})
	await expect(composer).toBeFocused()
	await composer.fill('@')
	const options = page.getByRole('option')
	await expect(options).toHaveCount(2)
	await expect(composer).not.toHaveAttribute('role', 'combobox')
	await expect(composer).not.toHaveAttribute('aria-expanded', 'true')
	await composer.press('ArrowDown')
	await expect(composer).toBeFocused()
	await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
	await expect(composer).toHaveAttribute(
		'aria-activedescendant',
		(await options.nth(1).getAttribute('id'))!,
	)
	await page.evaluate(() => Reflect.get(window, 'updateCandidates')([1, 0]))
	await expect(options.first()).toHaveAttribute('aria-selected', 'true')
	await page.evaluate(() => Reflect.get(window, 'updateCandidates')([0]))
	await expect(options).toHaveCount(1)
	await expect(options.first()).toHaveAttribute('aria-selected', 'true')
	await expect(composer).toHaveAttribute(
		'aria-activedescendant',
		(await options.first().getAttribute('id'))!,
	)
	await composer.press('Tab')
	await expect(page.getByRole('listbox')).toHaveCount(0)
	await expect(composer).not.toHaveAttribute('aria-activedescendant', /.+/)
	await expect(
		page.getByRole('button', { name: 'Mention someone' }),
	).toBeFocused()
	await page.keyboard.press('Shift+Tab')
	await expect(composer).toBeFocused()
	await expect(page.locator('[data-comment-draft]').first()).toBeVisible()
	await expect(page.getByLabel('Comment anchor')).toHaveText('text')
	await composer.fill('The date is confirmed.')
	await composer.press('ControlOrMeta+Enter')
	await expect(
		page.getByText('The date is confirmed.', { exact: true }),
	).toBeVisible()
	await expect(
		page.getByRole('textbox', { name: 'Reply to discussion' }),
	).toBeFocused()
	await page
		.getByRole('button', { name: 'Close comments', exact: true })
		.click()
	await expect(editor).toBeFocused()
	await page
		.locator('[data-page-block-id]')
		.first()
		.locator('.block-text')
		.click()
	await expect(
		page.getByRole('complementary', { name: 'File comments' }),
	).toBeVisible()
	await expect(editor).toBeFocused()
	expect(errors).toEqual([])
})

test('a text comment highlight stays on its words while typing earlier in the page', async ({
	page,
}) => {
	await page.goto('https://comments.test/')
	const editor = page.getByRole('textbox', { name: 'Page content' })
	await editor.focus()
	await editor.press('Home')
	for (let step = 0; step < 8; step++) await editor.press('ArrowRight')
	for (let step = 0; step < 3; step++) await editor.press('Shift+ArrowRight')
	await page
		.getByRole('button', { name: 'Comment on selection', exact: true })
		.click()
	const composer = page.getByRole('textbox', {
		name: 'New comment',
		exact: true,
	})
	await composer.fill('Which launch?')
	await composer.press('ControlOrMeta+Enter')
	await expect(
		page.getByRole('textbox', { name: 'Reply to discussion' }),
	).toBeFocused()
	const highlight = editor.locator('span[data-comment-thread]')
	await expect(highlight).toHaveText('the')
	await page
		.getByRole('button', { name: 'Close comments', exact: true })
		.click()
	await expect(editor).toBeFocused()
	await editor.press('Home')
	await editor.pressSequentially('Hi ')
	await expect(editor).toContainText('Hi Confirm the launch date')
	await expect(highlight).toHaveText('the')
})

test('mentions, retry drafts, reply, resolve, undo, and filters work with the keyboard', async ({
	page,
}) => {
	await page.goto('https://comments.test/')
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	await page.getByRole('combobox', { name: 'Filter discussions' }).click()
	await page.getByRole('option', { name: 'Unread', exact: true }).click()
	await page
		.getByRole('button', {
			name: 'Open discussion by kent, unread',
			exact: true,
		})
		.click()
	const reply = page.getByRole('textbox', { name: 'Reply to discussion' })
	await reply.fill('@')
	await reply.press('ArrowUp')
	await expect(page.getByRole('option').last()).toHaveAttribute(
		'aria-selected',
		'true',
	)
	await reply.press('Escape')
	await expect(page.getByRole('listbox')).toHaveCount(0)
	await expect(reply).toBeFocused()
	await expect(reply).toHaveValue('@')
	await reply.fill('@ke')
	await expect(
		page.getByRole('option', { name: '@kent', exact: true }),
	).toBeVisible()
	await reply.press('Enter')
	await expect(reply).toHaveValue('@kent ')
	await reply.press('End')
	await reply.pressSequentially('Thanks, confirmed.')
	await page.getByRole('button', { name: 'Fail next save' }).click()
	await page.getByRole('button', { name: 'Send reply', exact: true }).click()
	await expect(page.getByRole('alert')).toContainText('Connection lost')
	await expect(reply).toHaveValue('@kent Thanks, confirmed.')
	await reply.press('ControlOrMeta+Enter')
	await expect(reply).toHaveValue('')
	await expect(reply).toBeFocused()
	await expect(
		page.getByRole('article', { name: 'Comment by jane' }),
	).toContainText('Thanks, confirmed.')
	await page
		.getByRole('button', { name: 'Resolve discussion', exact: true })
		.focus()
	await page
		.getByRole('button', { name: 'Resolve discussion', exact: true })
		.click()
	await expect(
		page.getByRole('status').filter({ hasText: 'Discussion resolved' }),
	).toBeVisible()
	await page.getByRole('button', { name: 'Undo', exact: true }).click()
	await expect(
		page.getByRole('button', { name: 'Resolve discussion', exact: true }),
	).toBeVisible()
	await reply.focus()
	await reply.press('Escape')
	await expect(
		page.getByRole('complementary', { name: 'File comments' }),
	).toHaveCount(0)
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	await page.getByRole('combobox', { name: 'Filter discussions' }).click()
	await page.getByRole('option', { name: 'Resolved', exact: true }).click()
	await expect(
		page.getByText('Invitation reviewed.', { exact: true }),
	).toBeVisible()
})

test('Escape while editing a comment ends the edit and keeps the panel open', async ({
	page,
}) => {
	await page.goto('https://comments.test/')
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	await page.getByRole('combobox', { name: 'Filter discussions' }).click()
	await page.getByRole('option', { name: 'Resolved', exact: true }).click()
	await page
		.getByRole('button', { name: 'Open discussion by kent', exact: true })
		.click()
	const actions = page.getByRole('button', {
		name: 'Actions for comment by jane',
		exact: true,
	})
	const editItem = page.getByRole('menuitem', { name: 'Edit', exact: true })
	const edit = page.getByRole('textbox', { name: 'Edit comment', exact: true })
	await actions.click()
	await editItem.click()
	await edit.fill('Half an edit, @')
	// The first Escape closes the mention list, the second ends the edit.
	await expect(page.getByRole('listbox')).toBeVisible()
	await edit.press('Escape')
	await expect(page.getByRole('listbox')).toHaveCount(0)
	await expect(edit).toBeFocused()
	await edit.press('Escape')
	await expect(edit).toHaveCount(0)
	await expect(
		page.getByRole('complementary', { name: 'File comments' }),
	).toBeVisible()
	await expect(
		page.getByText('Invitation reviewed.', { exact: true }),
	).toBeVisible()
	// Unlike Cancel, Escape keeps what was typed.
	await actions.click()
	await editItem.click()
	await expect(edit).toHaveValue('Half an edit, @')
	await page.getByRole('button', { name: 'Cancel', exact: true }).click()
})

test('failed edits stay editable and explicit cancel discards the edit draft', async ({
	page,
}) => {
	await page.goto('https://comments.test/')
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	await page.getByRole('combobox', { name: 'Filter discussions' }).click()
	await page.getByRole('option', { name: 'Resolved', exact: true }).click()
	await page
		.getByRole('button', { name: 'Open discussion by kent', exact: true })
		.click()
	await page
		.getByRole('button', { name: 'Actions for comment by jane', exact: true })
		.focus()
	await page
		.getByRole('button', { name: 'Actions for comment by jane', exact: true })
		.click()
	await page
		.getByRole('menuitem', { name: 'Edit', exact: true })
		.press('Escape')
	await expect(
		page.getByRole('button', {
			name: 'Actions for comment by jane',
			exact: true,
		}),
	).toBeFocused()
	await expect(
		page.getByRole('complementary', { name: 'File comments' }),
	).toBeVisible()
	await page
		.getByRole('button', { name: 'Actions for comment by jane', exact: true })
		.click()
	await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
	const edit = page.getByRole('textbox', { name: 'Edit comment', exact: true })
	await edit.fill('@')
	await page.getByRole('option').last().click()
	await expect(edit).toHaveValue('@kent ')
	await expect(edit).toBeFocused()
	await expect(page.getByRole('listbox')).toHaveCount(0)
	await edit.fill('Revised invitation review.')
	await page.getByRole('button', { name: 'Fail next save' }).click()
	await page.getByRole('button', { name: 'Save comment', exact: true }).click()
	await expect(page.getByRole('alert')).toContainText('Connection lost')
	await expect(edit).toHaveValue('Revised invitation review.')
	await page.getByRole('button', { name: 'Cancel', exact: true }).click()
	const actions = page.getByRole('button', {
		name: 'Actions for comment by jane',
		exact: true,
	})
	await expect(actions).toBeFocused()
	await actions.click()
	await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
	await expect(edit).toHaveValue('Invitation reviewed.')
	await edit.fill('Final invitation review.')
	await edit.press('ControlOrMeta+Enter')
	await expect(
		page.getByText('Final invitation review.', { exact: true }),
	).toBeVisible()
	await expect(actions).toBeFocused()
	await actions.press('Escape')
	await expect(
		page.getByRole('complementary', { name: 'File comments' }),
	).toHaveCount(0)
})

test('mobile comments stay inside the viewport and expose accessible controls', async ({
	page,
}) => {
	await page.setViewportSize({ width: 430, height: 780 })
	await page.goto('https://comments.test/')
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	await page
		.getByRole('button', {
			name: 'Open discussion by kent, unread',
			exact: true,
		})
		.click()
	const panel = page.getByRole('complementary', { name: 'File comments' })
	await expect
		.poll(async () => {
			const rect = await panel.boundingBox()
			return rect
				? Math.max(
						-rect.x,
						rect.x + rect.width - 430,
						rect.y + rect.height - 780,
					)
				: Infinity
		})
		.toBeLessThanOrEqual(1)
	await expect(
		page.getByRole('button', { name: 'Send reply', exact: true }),
	).toBeVisible()
	const audit = await new AxeBuilder({ page })
		.include('[aria-label="File comments"]')
		.analyze()
	expect(
		audit.violations.filter(
			(item) => item.impact === 'critical' || item.impact === 'serious',
		),
	).toEqual([])
})

test('a long link in one comment does not push discussion rows out of the panel', async ({
	page,
}) => {
	await page.goto('https://comments.test/')
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	await page.getByRole('button', { name: 'Add a comment' }).click()
	const link = `https://example.com/${'launchreviewnotes'.repeat(12)}`
	await page
		.getByRole('textbox', { name: 'New comment', exact: true })
		.fill(link)
	await page.getByRole('button', { name: 'Post comment', exact: true }).click()
	await expect(
		page.getByRole('textbox', { name: 'Reply to discussion' }),
	).toBeFocused()
	await page.getByRole('button', { name: 'All discussions' }).click()
	const panel = page.getByRole('complementary', { name: 'File comments' })
	const rows = panel.getByRole('button', { name: /^Open discussion by/ })
	await expect(rows).toHaveCount(2)
	const edge = await panel.evaluate(
		(element) => element.getBoundingClientRect().right,
	)
	for (const row of await rows.all()) {
		expect(
			await row.evaluate((element) => element.getBoundingClientRect().right),
		).toBeLessThanOrEqual(edge)
		await expect(row.locator('time')).toBeInViewport()
	}
})

test('the block picker searches descriptions and inserts the highlighted block with Enter', async ({
	page,
}) => {
	await page.goto('https://comments.test/')
	const addBlock = page.getByRole('button', { name: 'Add block', exact: true })
	await addBlock.click()
	const search = page.getByRole('combobox', { name: 'Search blocks and files' })
	await expect(search).toBeFocused()
	await search.press('Escape')
	await expect(addBlock).toBeFocused()
	await addBlock.press('Enter')
	await expect(search).toBeFocused()
	await search.fill('preserve code')
	await expect(page.getByRole('option')).toHaveCount(1)
	await search.press('Enter')
	await expect(search).toHaveCount(0)
	await expect(
		page.locator('[aria-label="Page content"] [data-kind="code"]'),
	).toHaveCount(1)
})

test('a thread on a touch screen lines up, hides the keyboard hint, and does not read an email address as a mention', async ({
	browser,
	page: desktop,
}) => {
	const hint = /^(⌘|Ctrl).*(Enter|↵)$/
	const open = async (page: Page) => {
		await page.goto('https://comments.test/')
		await page.getByRole('button', { name: 'Comments', exact: true }).click()
		await page
			.getByRole('button', {
				name: 'Open discussion by kent, unread',
				exact: true,
			})
			.click()
	}
	await open(desktop)
	await expect(desktop.getByText(hint)).toBeVisible()
	const context = await browser.newContext({
		viewport: { width: 390, height: 780 },
		hasTouch: true,
		isMobile: true,
	})
	const page = await context.newPage()
	await serveFixture(page)
	await open(page)
	const reply = page.getByRole('textbox', {
		name: 'Reply to discussion',
		exact: true,
	})
	await reply.fill('Write to kent@example.com, or ask @kent.')
	await page.getByRole('button', { name: 'Send reply', exact: true }).click()
	const sent = page.getByRole('article', { name: 'Comment by jane' })
	await expect(sent.getByText('@kent', { exact: true })).toBeVisible()
	await expect(sent.getByText('@example', { exact: true })).toHaveCount(0)
	await expect(page.getByText(hint)).toBeHidden()
	const first = page.getByRole('article', { name: 'Comment by kent' })
	const middle = async (target: ReturnType<Page['locator']>) => {
		const box = (await target.boundingBox())!
		return box.y + box.height / 2
	}
	expect(
		Math.abs(
			(await middle(first.locator('strong'))) -
				(await middle(first.locator('span[title="kent"]'))),
		),
	).toBeLessThanOrEqual(2)
	await context.close()
})

test('the resolved notice waits for a real resolve and then goes away by itself', async ({
	page,
}) => {
	await page.clock.install()
	await page.goto('https://comments.test/')
	await page.getByRole('button', { name: 'Comments', exact: true }).click()
	const thread = page.getByRole('button', {
		name: 'Open discussion by kent, unread',
		exact: true,
	})
	const resolve = page.getByRole('button', {
		name: 'Resolve discussion',
		exact: true,
	})
	const notice = page
		.getByRole('status')
		.filter({ hasText: 'Discussion resolved' })
	// Offline the change is accepted into a queue and nothing is resolved yet.
	await thread.click()
	await page.getByRole('button', { name: 'Queue next save' }).click()
	await resolve.click()
	await expect(resolve).toHaveCount(0)
	await expect(
		thread.or(
			page.getByRole('button', {
				name: 'Open discussion by kent',
				exact: true,
			}),
		),
	).toBeVisible()
	await expect(notice).toHaveCount(0)
	await page.getByRole('button', { name: /^Open discussion by kent/ }).click()
	await resolve.click()
	await expect(notice).toBeVisible()
	await expect(notice.getByRole('button', { name: 'Undo' })).toBeVisible()
	await page.mouse.move(0, 0)
	await page.clock.fastForward(9000)
	await expect(notice).toHaveCount(0)
})
