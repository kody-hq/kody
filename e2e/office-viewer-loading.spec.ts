import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { buildOfficeViewerAssets } from '../tools/vite-office-viewers.ts'
import {
	officePreviewHtml,
	officePreviewPolicy,
} from '../packages/worker/universal/office-preview.ts'
let assets: Awaited<ReturnType<typeof buildOfficeViewerAssets>>
let app: string
const formats = {
	docx: [
		'launch.docx',
		'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	],
} as const

test.beforeAll(async () => {
	assets = await buildOfficeViewerAssets()
	const manifest = Object.fromEntries(
		[...assets].map(([kind, asset]) => [kind, '/' + asset.name]),
	)
	const result = await build({
		stdin: {
			contents: `import React from'react';import{createRoot}from'react-dom/client';import{FileViewer}from'./packages/worker/start/pages/file-viewers/file-viewer.tsx';const formats=${JSON.stringify(formats)};const format=new URL(location.href).searchParams.get('kind')||'image';const[name,mediaType]=formats[format];createRoot(document.getElementById('root')).render(<FileViewer orgSlug="viewer" fileId="00000000-0000-4000-8000-000000000001" revisionId="00000000-0000-4000-8000-000000000002" name={name} mediaType={mediaType}/>);`,
			resolveDir: process.cwd(),
			loader: 'tsx',
		},
		bundle: true,
		write: false,
		format: 'iife',
		platform: 'browser',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		alias: { '#universal': resolve('packages/worker/universal') },
		define: { 'process.env.NODE_ENV': '"production"' },
		plugins: [
			{
				name: 'office-manifest',
				setup(builder) {
					builder.onResolve(
						{ filter: /^virtual:kody-office-viewers$/ },
						() => ({ path: 'manifest', namespace: 'office' }),
					)
					builder.onLoad({ filter: /.*/, namespace: 'office' }, () => ({
						contents: 'export default ' + JSON.stringify(manifest),
						loader: 'js',
					}))
				},
			},
		],
	})
	app = result.outputFiles[0]!.text
})

test('an Office file keeps one loading state until the document is drawn, and nothing moves', async ({
	page,
}) => {
	const file = readFileSync(resolve('e2e/fixtures/files', formats.docx[0]))
	let release: () => void = () => {}
	const held = new Promise<void>((resolve) => (release = resolve))
	await page.route('https://viewers.test/**', async (route) => {
		const url = new URL(route.request().url())
		if (url.pathname === '/app.js')
			return route.fulfill({
				contentType: 'application/javascript',
				body: app,
			})
		const asset = [...assets.values()].find(
			(asset) => '/' + asset.name === url.pathname,
		)
		if (asset)
			return route.fulfill({
				contentType: 'application/javascript',
				body: Buffer.from(asset.script),
			})
		if (url.pathname.startsWith('/office-preview/')) {
			const script = url.searchParams.get('script')!
			return route.fulfill({
				contentType: 'text/html',
				headers: {
					'Content-Security-Policy': officePreviewPolicy(url.origin, script),
				},
				body: officePreviewHtml(url.origin, script),
			})
		}
		if (url.pathname.startsWith('/file-assets/')) {
			await held
			return route.fulfill({ contentType: formats.docx[1], body: file })
		}
		return route.fulfill({
			contentType: 'text/html',
			body: '<html><head><style>html,body,#root{margin:0;height:100%;font:14px system-ui}#root{display:flex;flex-direction:column}</style></head><body><div id="root"></div><script src="/app.js"></script></body></html>',
		})
	})
	await page.goto('https://viewers.test/?kind=docx')
	const frame = page.locator('iframe')
	const loading = page.getByRole('status', { name: 'Loading preview…' })
	// The frame is in place but hidden, so its own spinner is never a second loader.
	await expect(frame).toBeAttached()
	await expect(frame).toBeHidden()
	// This page has no app stylesheet, so the indicator has no size to see.
	await expect(loading).toBeAttached()
	const before = await frame.boundingBox()
	release()
	await expect(
		page.frameLocator('iframe').getByText('Launch review', { exact: true }),
	).toBeVisible()
	await expect(loading).toHaveCount(0)
	expect(await frame.boundingBox()).toEqual(before)
})
