import { test, expect } from '@playwright/test'
import {
	htmlPreviewCsp,
	htmlPreviewBootstrap,
	resolveFolderPreviewFile,
} from '../packages/worker/universal/html-preview.ts'
import { workspaceDirectoryMediaType } from '../packages/worker/universal/workspace-media-types.ts'

test('HTML scripts run in an opaque sandbox with no parent access or network navigation', async ({
	page,
}) => {
	const content = `<body><button onclick="this.textContent='clicked'">Run</button><pre id="results"></pre><script>
const results = {};
for (const [name, action] of Object.entries({parent:()=>top.document.body, cookie:()=>document.cookie, storage:()=>localStorage.length, topNavigation:()=>top.location.href='https://preview.test/escape'})) {
 try { action(); results[name]='allowed' } catch { results[name]='blocked' }
}
results.script='ran';
parent.postMessage({type:'kody-html-preview', content:'ESCAPED'}, '*');
document.querySelector('#results').textContent=JSON.stringify(results);
fetch('https://preview.test/fetch').catch(()=>{});
const img=new Image(); img.src='https://preview.test/image';
</script><a href="https://preview.test/navigation">Navigate</a></body>`
	const requests: Array<string> = []
	await page.route('https://preview.test/**', async (route) => {
		const path = new URL(route.request().url()).pathname
		requests.push(path)
		if (path === '/')
			return route.fulfill({
				contentType: 'text/html',
				body: `<body><iframe title="preview" sandbox="allow-scripts" src="/wrapper"></iframe><script>document.querySelector('iframe').addEventListener('load', () => document.querySelector('iframe').contentWindow.postMessage({type:'kody-html-preview',content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*'))</script></body>`,
			})
		if (path === '/wrapper')
			return route.fulfill({
				contentType: 'text/html',
				headers: { 'Content-Security-Policy': htmlPreviewCsp },
				body: htmlPreviewBootstrap('https://preview.test'),
			})
		return route.fulfill({ body: 'escaped' })
	})
	await page.goto('https://preview.test/')
	const document = page
		.frameLocator('iframe[title="preview"]')
		.frameLocator('iframe')
	await expect(document.locator('#results')).toHaveText(
		JSON.stringify({
			parent: 'blocked',
			cookie: 'blocked',
			storage: 'blocked',
			topNavigation: 'blocked',
			script: 'ran',
		}),
	)
	await document.getByRole('button', { name: 'Run' }).click()
	await expect(document.getByRole('button')).toHaveText('clicked')
	await document.getByRole('link', { name: 'Navigate' }).click()
	await expect(page).toHaveURL('https://preview.test/')
	expect(requests).toEqual(['/', '/wrapper'])
})

test('HTML previews load folder assets without gaining network access', async ({
	page,
}) => {
	const content = `<!doctype html><html><head>
		<link rel="stylesheet" href="sub/styles.css">
		<link rel="stylesheet" href="https://outside.test/static.css">
		<script src="app.js"></script>
	</head><body>
		<img id="shot" src="shot.jpg" srcset="shot.jpg 1x">
		<img src="https://outside.test/static.png">
		<div id="styled">Styled</div>
		<pre id="results"></pre>
		<script>
		(async () => {
			const avenues = ['../secret.txt', '%2e%2e/secret.txt', '/secret.txt', 'https://preview.test/escape'];
			const blocked = await Promise.all(avenues.map((path) => fetch(path).then((result) => !result.ok, () => true)));
			const data = await fetch('sub/data.json').then((result) => result.json());
			const xhr = await new Promise((resolve, reject) => {
				const request = new XMLHttpRequest();
				request.open('GET', 'sub/data.json');
				request.responseType = 'json';
				request.onload = () => resolve(request.response);
				request.onerror = reject;
				request.send();
			});
			let opaque = false;
			try { document.cookie } catch { opaque = true; }
			document.querySelector('#results').textContent = JSON.stringify({ blocked, data, xhr, opaque, script: window.assetScript });
		})();
		</script>
	</body></html>`
	const pixel = atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxX8AAAAASUVORK5CYII=',
	)
	const files = [
		{
			id: 'shot',
			name: 'shot.jpg',
			parentId: 'folder',
			mediaType: 'image/png',
			content: pixel,
		},
		{
			id: 'sub',
			name: 'sub',
			parentId: 'folder',
			mediaType: workspaceDirectoryMediaType,
			content: '',
		},
		{
			id: 'css',
			name: 'styles.css',
			parentId: 'sub',
			mediaType: 'text/css',
			content: '#styled{color:rgb(1,2,3);background-image:url(tile.png)}',
		},
		{
			id: 'tile',
			name: 'tile.png',
			parentId: 'sub',
			mediaType: 'image/png',
			content: pixel,
		},
		{
			id: 'js',
			name: 'app.js',
			parentId: 'folder',
			mediaType: 'text/javascript',
			content:
				'window.assetScript = true; window.__deckTimeline = { pause(time) { document.body.dataset.seeked = time } }',
		},
		{
			id: 'json',
			name: 'data.json',
			parentId: 'sub',
			mediaType: 'application/json',
			content: '{"ready":true}',
		},
		{
			id: 'secret',
			name: 'secret.txt',
			parentId: 'other-folder',
			mediaType: 'text/plain',
			content: 'unavailable',
		},
	]
	const resolved: Array<string> = []
	await page.exposeFunction('readFixtureAsset', (path: string) => {
		const target = resolveFolderPreviewFile(files, 'folder', path)
		if (!target) return null
		resolved.push(target.id)
		return {
			mediaType: target.mediaType,
			bytes: Array.from(target.content, (char) => char.charCodeAt(0)),
		}
	})
	const requests: Array<string> = []
	await page.route('**/*', async (route) => {
		const url = route.request().url()
		requests.push(url)
		if (url === 'https://preview.test/')
			return route.fulfill({
				contentType: 'text/html',
				body: `<!doctype html><iframe title="preview" sandbox="allow-scripts" src="/wrapper"></iframe><script>
				const frame = document.querySelector('iframe');
				addEventListener('message', async (event) => {
					const {type, id, path} = event.data;
					if (event.source !== frame.contentWindow || event.origin !== 'null' || type !== 'kody-preview-asset') return;
					const result = await readFixtureAsset(path);
					const bytes = result ? Uint8Array.from(result.bytes).buffer : undefined;
					event.source.postMessage({type:'kody-preview-asset-response', id, ok: !!result, bytes, mediaType: result?.mediaType}, '*', bytes ? [bytes] : []);
				});
				frame.addEventListener('load', () => {
					frame.contentWindow.postMessage({type:'kody-html-preview',hasAssets:true,timeline:true,content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*');
					frame.contentWindow.postMessage({type:'kody-timeline-seek',time:1}, '*');
				});
				</script>`,
			})
		if (url === 'https://preview.test/wrapper')
			return route.fulfill({
				contentType: 'text/html',
				headers: { 'Content-Security-Policy': htmlPreviewCsp },
				body: htmlPreviewBootstrap('https://preview.test'),
			})
		await route.fulfill({ body: 'unexpected network request' })
	})
	await page.goto('https://preview.test/')
	const document = page
		.frameLocator('iframe[title="preview"]')
		.frameLocator('iframe')
	await expect(document.locator('#results')).toHaveText(
		JSON.stringify({
			blocked: [true, true, true, true],
			data: { ready: true },
			xhr: { ready: true },
			opaque: true,
			script: true,
		}),
	)
	await expect(document.locator('#shot')).toHaveJSProperty('naturalWidth', 1)
	await expect(document.locator('body')).toHaveAttribute('data-seeked', '1')
	await expect(document.locator('#styled')).toHaveCSS('color', 'rgb(1, 2, 3)')
	await expect(document.locator('#styled')).toHaveCSS(
		'background-image',
		/blob:null\//,
	)
	expect(resolved.sort()).toEqual(['css', 'js', 'json', 'shot', 'tile'])
	expect(requests).toEqual([
		'https://preview.test/',
		'https://preview.test/wrapper',
	])
})
