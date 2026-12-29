import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import { resolve } from 'node:path'
let script: string

test.beforeAll(async () => {
	const result = await build({
		stdin: {
			contents: `import React,{useState}from'react';import{createRoot}from'react-dom/client';import{WorkspaceUploads,useWorkspaceUploads}from'./packages/worker/start/components/workspace-uploads.tsx';function App(){const{enqueue}=useWorkspaceUploads();const[view,setView]=useState(false);return <><input aria-label="Choose files" type="file" multiple onChange={e=>enqueue([...e.target.files],{actorKey:'jane',org:'jane',parentId:'11111111-1111-4111-8111-111111111111',destination:'Assets'})}/><button onClick={()=>setView(!view)}>Navigate</button>{view?'Another page':'Workspace'}</>}createRoot(document.getElementById('root')).render(<WorkspaceUploads><App/></WorkspaceUploads>);`,
			resolveDir: process.cwd(),
			loader: 'tsx',
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		alias: { '#universal': resolve('packages/worker/universal') },
		define: { 'process.env.NODE_ENV': '"production"' },
		plugins: [
			{
				name: 'upload-fixtures',
				setup(builder) {
					builder.onResolve(
						{
							filter:
								/^(?:@tanstack\/react-router|@tanstack\/react-query|#start\/server\/(?:files|file-uploads)|\.\.\/pages\/lazy-file-storage-settings\.tsx)$/,
						},
						(args) => ({ path: args.path, namespace: 'stub' }),
					)
					builder.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
						loader: 'js',
						contents: args.path.includes('react-router')
							? `export function useRouter(){return{invalidate:async()=>{}}}export function useRouterState(){}export function createLink(component){return component}`
							: args.path.includes('react-query')
								? `export function useQueryClient(){return{cancelQueries:async()=>{},invalidateQueries:async()=>{}}}`
								: args.path.includes('file-storage-settings')
									? 'export function FileStorageSettings(){return null}'
									: args.path.includes('file-uploads')
										? `export async function changeFileUpload({data}){return data.action==='begin'?{state:'upload',parts:[]}:{state:'committed',file:{}}}`
										: `export async function saveFile({data,signal,fetch}){return (await fetch('/api/upload',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal})).json()}`,
					}))
				},
			},
		],
	})
	script = result.outputFiles[0]!.text
})
test.beforeEach(async ({ page }) => {
	await page.route('https://uploads.test/**', (route) =>
		route.fulfill(
			new URL(route.request().url()).pathname === '/app.js'
				? { contentType: 'application/javascript', body: script }
				: {
						contentType: 'text/html',
						body: '<!doctype html><html><body><div id="root"></div><script src="/app.js"></script></body></html>',
					},
		),
	)
})
test('batch queue survives navigation, minimizes, retries with stable IDs, and reports failures', async ({
	page,
}) => {
	const requests: Array<{
		orgSlug: string
		input: {
			name: string
			parent_id: string
			file_id: string
			write_id: string
			encoding: string
			content: string
		}
	}> = []
	let failures = 0
	await page.route('https://uploads.test/api/upload', async (route) => {
		const data = route.request().postDataJSON()
		requests.push(data)
		if (data.input.name === 'retry.csv' && failures++ === 0)
			await route.fulfill({ json: { ok: false, message: 'Connection lost' } })
		else await route.fulfill({ json: { ok: true } })
	})
	await page.goto('https://uploads.test/')
	await page.getByLabel('Choose files').setInputFiles([
		{ name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('first') },
		{
			name: 'retry.csv',
			mimeType: 'text/csv',
			buffer: Buffer.from('a,b\n1,2'),
		},
	])
	await expect(
		page.getByText('Connection lost', { exact: false }),
	).toBeVisible()
	await page.getByRole('button', { name: 'Navigate', exact: true }).click()
	await expect(page.getByText('Another page')).toBeVisible()
	await page.getByRole('button', { name: 'Minimize uploads' }).click()
	await expect(
		page.getByRole('button', { name: 'Retry', exact: true }),
	).not.toBeVisible()
	await page.getByRole('button', { name: 'Show uploads', exact: true }).click()
	await page.getByRole('button', { name: 'Retry', exact: true }).click()
	await expect(
		page.getByRole('link', { name: 'Open', exact: true }),
	).toHaveCount(2)
	expect(requests).toHaveLength(3)
	expect(
		requests.every(
			(item) =>
				item.orgSlug === 'jane' &&
				item.input.parent_id === '11111111-1111-4111-8111-111111111111',
		),
	).toBe(true)
	const retries = requests.filter((item) => item.input.name === 'retry.csv')
	expect(retries[0]!.input.file_id).toBe(retries[1]!.input.file_id)
	expect(retries[0]!.input.write_id).toBe(retries[1]!.input.write_id)
	expect(
		requests.find((item) => item.input.name === 'one.txt')!.input.content,
	).toBe('first')
	await page.getByRole('button', { name: 'Clear', exact: true }).click()
	await expect(
		page.getByRole('region', { name: 'Uploads', exact: true }),
	).not.toBeVisible()
})
test('queue limits concurrency and canceling a queued file avoids sending it', async ({
	page,
}) => {
	const sent: Array<string> = []
	let release: () => void = () => {}
	const hold = new Promise<void>((resolve) => (release = resolve))
	await page.route('https://uploads.test/api/upload', async (route) => {
		sent.push(route.request().postDataJSON().input.name)
		await hold
		await route.fulfill({ json: { ok: true } })
	})
	await page.goto('https://uploads.test/')
	await page.getByLabel('Choose files').setInputFiles(
		['a', 'b', 'c'].map((name) => ({
			name: `${name}.txt`,
			mimeType: 'text/plain',
			buffer: Buffer.from(name),
		})),
	)
	await expect.poll(() => sent.length).toBe(2)
	await page.getByRole('button', { name: 'Cancel c.txt' }).click()
	release()
	await expect(
		page.getByRole('link', { name: 'Open', exact: true }),
	).toHaveCount(2)
	expect(sent).not.toContain('c.txt')
})
test('large text uploads as the original bytes while small text stays editable', async ({
	page,
}) => {
	const sent: Array<string> = []
	await page.route('https://uploads.test/api/upload', async (route) => {
		sent.push(route.request().postDataJSON().input.name)
		await route.fulfill({ json: { ok: true } })
	})
	const parts: Array<number> = []
	await page.route('https://uploads.test/file-uploads/**', async (route) => {
		parts.push(route.request().postDataBuffer()!.length)
		await route.fulfill({ status: 204 })
	})
	await page.goto('https://uploads.test/')
	await page.getByLabel('Choose files').setInputFiles([
		{
			name: 'big.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('x'.repeat(70_000)),
		},
		{ name: 'small.txt', mimeType: 'text/plain', buffer: Buffer.from('ok') },
	])
	await expect(
		page.getByRole('link', { name: 'Open', exact: true }),
	).toHaveCount(2)
	expect(sent).toEqual(['small.txt'])
	expect(parts).toEqual([70_000])
	await expect(
		page.getByRole('button', { name: 'Retry', exact: true }),
	).toHaveCount(0)
})

test('a failed upload says why in plain words and can be cleared', async ({
	page,
}) => {
	await page.route('https://uploads.test/api/upload', (route) =>
		route.request().postDataJSON().input.name === 'offline.txt'
			? route.abort('internetdisconnected')
			: route.fulfill({
					json: {
						ok: false,
						message:
							'This workspace has reached its included file storage limit.',
					},
				}),
	)
	await page.goto('https://uploads.test/')
	await page.getByLabel('Choose files').setInputFiles([
		{ name: 'offline.txt', mimeType: 'text/plain', buffer: Buffer.from('a') },
		{ name: 'full.txt', mimeType: 'text/plain', buffer: Buffer.from('b') },
	])
	const uploads = page.getByRole('region', { name: 'Uploads', exact: true })
	await expect(uploads.getByText('2 uploads failed')).toBeVisible()
	await expect(uploads).toContainText(
		'Could not upload. Check your connection and try again.',
	)
	await expect(uploads).not.toContainText('Failed to fetch')
	await expect(uploads).toContainText(
		'There isn’t enough space to save this file.',
	)
	await expect(uploads).toContainText('Ask a workspace owner for more space.')
	await expect(uploads.getByRole('button', { name: 'Retry' })).toHaveCount(2)
	await uploads.getByRole('button', { name: 'Clear', exact: true }).click()
	await expect(uploads).not.toBeVisible()
})

test('the cancel control is large enough to tap', async ({ page }) => {
	let release: () => void = () => {}
	const hold = new Promise<void>((resolve) => (release = resolve))
	await page.route('https://uploads.test/api/upload', async (route) => {
		await hold
		await route.fulfill({ json: { ok: true } })
	})
	await page.goto('https://uploads.test/')
	await page
		.getByLabel('Choose files')
		.setInputFiles([
			{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') },
		])
	const box = await page
		.getByRole('button', { name: 'Cancel a.txt' })
		.boundingBox()
	expect(box!.width).toBeGreaterThanOrEqual(32)
	expect(box!.height).toBeGreaterThanOrEqual(32)
	release()
})
