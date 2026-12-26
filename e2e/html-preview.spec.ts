import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import {
	htmlPreviewCsp,
	htmlPreviewBootstrap,
	htmlPreviewPath,
	htmlPreviewPermissions,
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

for (const hasAssets of [false, true]) {
	test(`HTML preview in-page fragment links scroll without violating CSP (hasAssets=${hasAssets})`, async ({
		page,
	}) => {
		const content = `<!doctype html><html><head>
			<meta charset="utf-8">
			<base href="https://example.test/docs/" target="_blank">
			<style>
				body { margin: 0; font-family: sans-serif; }
				.spacer { height: 1400px; }
				#details:target { color: rgb(200, 10, 20); }
			</style>
		</head><body>
			<nav>
				<a href="#details"><span>Details</span></a>
				<a href="#section%20one">Encoded Space</a>
				<a href="#caf%C3%A9">Encoded Accent</a>
				<a href="#literal%20id">Literal Encoded</a>
				<a href="#legacy-anchor">Legacy Anchor</a>
				<a href="#missing-section">Missing Section</a>
				<a id="prevented" href="#details">Prevented</a>
				<a id="window-prevented" href="#details">Window Prevented</a>
				<a id="load-prevented" href="#details">Load Prevented</a>
				<svg width="240" height="40" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
					<a id="svg-href" href="#svg-target"><rect x="0" y="0" width="100" height="30" fill="blue" /></a>
					<a id="svg-xlink" xlink:href="#xlink-target"><rect x="120" y="0" width="100" height="30" fill="green" /></a>
				</svg>
				<div id="dynamic-slot"></div>
			</nav>
			<div class="spacer"></div>
			<section id="details">Details section</section>
			<div class="spacer"></div>
			<section id="section one">Section One</section>
			<div class="spacer"></div>
			<section id="café">Cafe Section</section>
			<div class="spacer"></div>
			<section id="literal%20id">Literal Encoded Section</section>
			<div class="spacer"></div>
			<input name="legacy-anchor" value="not-a-link" />
			<div class="spacer"></div>
			<a name="legacy-anchor">Legacy Anchor Target</a>
			<div class="spacer"></div>
			<section id="svg-target">SVG Target</section>
			<div class="spacer"></div>
			<section id="xlink-target">XLink Target</section>
			<div class="spacer"></div>
			<section id="dynamic-target">Dynamic Target</section>
			<a href="#">Back to Hash</a>
			<a href="#TOP">Back to Top</a>
			<div class="spacer"></div>
			<pre id="prevented-count">0</pre>
			<script>
				let preventedClicks = 0;
				document.getElementById('prevented').addEventListener('click', (event) => {
					event.preventDefault();
					preventedClicks += 1;
					document.getElementById('prevented-count').textContent = String(preventedClicks);
				});
				window.addEventListener('click', (event) => {
					if (event.target && event.target.id === 'window-prevented') {
						event.preventDefault();
						preventedClicks += 1;
						document.getElementById('prevented-count').textContent = String(preventedClicks);
					}
				});
				window.addEventListener('load', () => {
					window.addEventListener('click', (event) => {
						if (event.target && event.target.id === 'load-prevented') {
							event.preventDefault();
							preventedClicks += 1;
							document.getElementById('prevented-count').textContent = String(preventedClicks);
						}
					});
					const link = document.createElement('a');
					link.href = '#dynamic-target';
					link.textContent = 'Dynamic Jump';
					document.getElementById('dynamic-slot').appendChild(link);
				});
			</script>
		</body></html>`
		const consoleErrors: Array<string> = []
		page.on('console', (message) => {
			if (message.type() === 'error') consoleErrors.push(message.text())
		})
		const requests: Array<string> = []
		await page.route('https://preview.test/**', async (route) => {
			const path = new URL(route.request().url()).pathname
			requests.push(path)
			if (path === '/')
				return route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: `<!doctype html><meta charset="utf-8"><body style="margin:0"><iframe title="preview" sandbox="allow-scripts" src="/wrapper" style="width:640px;height:360px;border:0"></iframe><script>
						const frame = document.querySelector('iframe');
						frame.addEventListener('load', () => {
							frame.contentWindow.postMessage({type:'kody-html-preview',hasAssets:${hasAssets},content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*');
						});
					</script></body>`,
				})
			if (path === '/wrapper')
				return route.fulfill({
					contentType: 'text/html; charset=utf-8',
					headers: { 'Content-Security-Policy': htmlPreviewCsp },
					body: htmlPreviewBootstrap('https://preview.test'),
				})
			return route.fulfill({ body: 'escaped' })
		})
		await page.goto('https://preview.test/')
		const doc = page
			.frameLocator('iframe[title="preview"]')
			.frameLocator('iframe')

		await expect(doc.getByRole('link', { name: 'Dynamic Jump' })).toBeVisible()

		const topInViewport = (selector: string) =>
			doc
				.locator(selector)
				.evaluate((el) => Math.abs(el.getBoundingClientRect().top))
		const scrollY = () => doc.locator('body').evaluate(() => window.scrollY)

		// Page scripts calling preventDefault (on element or window) must prevent scrolling
		await doc.locator('#prevented').click()
		await expect(doc.locator('#prevented-count')).toHaveText('1')
		expect(await scrollY()).toBe(0)
		await doc.locator('#window-prevented').click()
		await expect(doc.locator('#prevented-count')).toHaveText('2')
		expect(await scrollY()).toBe(0)
		await doc.locator('#load-prevented').click()
		await expect(doc.locator('#prevented-count')).toHaveText('3')
		expect(await scrollY()).toBe(0)

		// Missing fragment target must not break the preview or scroll
		await doc.getByRole('link', { name: 'Missing Section' }).click()
		expect(await scrollY()).toBe(0)

		// Basic fragment link with nested child element + :target styling
		await doc.getByRole('link', { name: 'Details' }).click()
		expect(await topInViewport('#details')).toBeLessThan(10)
		await expect(doc.locator('#details')).toHaveCSS('color', 'rgb(200, 10, 20)')

		// Re-clicking same fragment after scrolling away still scrolls back
		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		expect(await scrollY()).toBe(0)
		await doc.getByRole('link', { name: 'Details' }).click()
		expect(await topInViewport('#details')).toBeLessThan(10)

		// Encoded IDs (percent-encoded space, UTF-8, and literal percent-encoded id)
		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		await doc.getByRole('link', { name: 'Encoded Space' }).click()
		expect(await topInViewport('[id="section one"]')).toBeLessThan(10)

		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		await doc.getByRole('link', { name: 'Encoded Accent' }).click()
		expect(await topInViewport('[id="café"]')).toBeLessThan(10)

		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		await doc.getByRole('link', { name: 'Literal Encoded' }).click()
		expect(await topInViewport('[id="literal%20id"]')).toBeLessThan(10)

		// a[name] target (must skip input[name="legacy-anchor"])
		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		await doc.getByRole('link', { name: 'Legacy Anchor', exact: true }).click()
		expect(await topInViewport('a[name="legacy-anchor"]')).toBeLessThan(10)

		// SVG <a href> and <a xlink:href>
		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		await doc.locator('#svg-href').click()
		expect(await topInViewport('#svg-target')).toBeLessThan(10)

		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		await doc.locator('#svg-xlink').click()
		expect(await topInViewport('#xlink-target')).toBeLessThan(10)

		// Link added dynamically after load
		await doc.locator('body').evaluate(() => window.scrollTo(0, 0))
		await doc.getByRole('link', { name: 'Dynamic Jump' }).click()
		expect(await topInViewport('#dynamic-target')).toBeLessThan(10)

		// href="#" scrolls to top
		await doc.getByRole('link', { name: 'Back to Hash' }).click()
		expect(await scrollY()).toBe(0)

		// href="#TOP" (case-insensitive) scrolls to top
		await doc.getByRole('link', { name: 'Dynamic Jump' }).click()
		expect(await scrollY()).toBeGreaterThan(1000)
		await doc.getByRole('link', { name: 'Back to Top' }).click()
		expect(await scrollY()).toBe(0)

		// Only the author's blocked <base> may log base-uri; never frame-src
		expect(
			consoleErrors.filter((error) => error.includes('frame-src')),
		).toEqual([])
		expect(requests).toEqual(['/', '/wrapper'])
	})
}

for (const hasAssets of [false, true]) {
	test(`HTML preview external links open in a new tab safely on real user clicks (hasAssets=${hasAssets})`, async ({
		context,
		page,
	}) => {
		const content = `<!doctype html><html><head><meta charset="utf-8"><base href="https://evil.example/"></head><body>
			<a id="plain" href="https://external.test/plain">Plain External</a>
			<a id="blank" href="https://external.test/blank" target="_blank">Blank External</a>
			<a id="prevented" href="https://external.test/prevented">Prevented External</a>
			<a id="javascript" href="javascript:alert(1)" target="_blank">JS Link</a>
			<a id="data" href="data:text/html,<h1>bad</h1>" target="_blank">Data Link</a>
			<a id="relative" href="subpage.html">Relative Link</a>
			<button id="forged-bad-protocol" type="button">Forged Bad Protocol</button>
			<div id="dynamic-slot"></div>
			<svg width="160" height="50" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
				<a id="svg-href" href="https://external.test/svg"><rect x="0" y="0" width="70" height="30" fill="teal" /></a>
				<a id="svg-xlink" xlink:href="https://external.test/svg-xlink"><rect x="80" y="0" width="70" height="30" fill="navy" /></a>
			</svg>
			<div id="sentinel">preview-alive</div>
			<div id="prevented-count">0</div>
			<script>
				let prevented = 0;
				document.getElementById('prevented').addEventListener('click', (event) => {
					event.preventDefault();
					prevented += 1;
					document.getElementById('prevented-count').textContent = String(prevented);
				});
				document.getElementById('forged-bad-protocol').addEventListener('click', () => {
					parent.postMessage({ type: 'kody-preview-open-link', url: 'javascript:alert(1)' }, '*');
					parent.postMessage({ type: 'kody-preview-open-link', url: 'data:text/html,bad' }, '*');
				});
				window.addEventListener('load', () => {
					const link = document.createElement('a');
					link.id = 'dynamic';
					link.href = 'https://external.test/dynamic';
					link.textContent = 'Dynamic External';
					document.getElementById('dynamic-slot').appendChild(link);
					// Programmatic click and unprompted postMessage must not open tabs
					document.getElementById('plain').click();
					parent.postMessage({ type: 'kody-preview-open-link', url: 'https://external.test/unprompted' }, '*');
				});
			</script>
		</body></html>`

		const consoleErrors: Array<string> = []
		page.on('console', (message) => {
			if (message.type() === 'error') consoleErrors.push(message.text())
		})

		const externalRequests: Array<{
			url: string
			referer: string | undefined
		}> = []
		await context.route('https://external.test/**', async (route) => {
			const request = route.request()
			externalRequests.push({
				url: request.url(),
				referer: request.headers().referer,
			})
			return route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: '<!doctype html><meta charset="utf-8"><div id="ext-ok">ok</div>',
			})
		})

		await page.route('https://preview.test/**', async (route) => {
			const path = new URL(route.request().url()).pathname
			if (path === '/')
				return route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: `<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="confirm" style="display:none"><span id="confirm-url"></span><a id="confirm-open" target="_blank" rel="noopener noreferrer">Open in new tab</a><button id="confirm-cancel" type="button">Cancel</button></div><iframe title="preview" sandbox="allow-scripts" referrerpolicy="no-referrer" src="/wrapper" style="width:640px;height:360px;border:0"></iframe><script>
						function parseExternalPreviewUrl(rawUrl) {
							const trimmed = rawUrl.trim();
							if (!trimmed || trimmed.length > 8192) return null;
							try {
								const parsed = new URL(trimmed);
								if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.href.length > 8192) return null;
								return parsed.href;
							} catch {
								return null;
							}
						}
						const frame = document.querySelector('iframe');
						const confirmBar = document.getElementById('confirm');
						const confirmUrl = document.getElementById('confirm-url');
						const confirmOpen = document.getElementById('confirm-open');
						const confirmCancel = document.getElementById('confirm-cancel');
						confirmOpen.addEventListener('click', () => { confirmBar.style.display = 'none'; });
						confirmCancel.addEventListener('click', () => { confirmBar.style.display = 'none'; });
						window.addEventListener('message', (event) => {
							if (event.source !== frame.contentWindow || event.origin !== 'null') return;
							if (event.data?.type !== 'kody-preview-open-link' || typeof event.data.url !== 'string') return;
							console.log('link request received');
							if (!navigator.userActivation?.isActive) return;
							const url = parseExternalPreviewUrl(event.data.url);
							if (!url) return;
							confirmUrl.textContent = url;
							confirmOpen.href = url;
							confirmBar.style.display = 'block';
						});
						frame.addEventListener('load', () => {
							frame.contentWindow.postMessage({type:'kody-html-preview',hasAssets:${hasAssets},content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*');
						});
					</script></body>`,
				})
			if (path === '/wrapper')
				return route.fulfill({
					contentType: 'text/html; charset=utf-8',
					headers: { 'Content-Security-Policy': htmlPreviewCsp },
					body: htmlPreviewBootstrap('https://preview.test'),
				})
			return route.fulfill({ body: 'escaped' })
		})

		const unpromptedRequest = page.waitForEvent('console', {
			predicate: (message) => message.text() === 'link request received',
		})
		await page.goto('https://preview.test/')
		// Playwright's page reads run as user gestures, which would make the
		// unprompted request look clicked. Let it arrive before the first read.
		await unpromptedRequest
		const doc = page
			.frameLocator('iframe[title="preview"]')
			.frameLocator('iframe')
		await expect(doc.locator('#dynamic')).toBeVisible()
		await page.waitForTimeout(150)

		// Programmatic click and unprompted postMessage on load must not show confirmation or open any tab
		await expect(page.locator('#confirm')).toBeHidden()
		expect(context.pages()).toHaveLength(1)
		expect(externalRequests).toEqual([])

		async function expectOpensInNewTab(selector: string, expectedUrl: string) {
			await doc.locator(selector).click()
			// Must show the address for user confirmation first, without auto-navigating
			await expect(page.locator('#confirm')).toBeVisible()
			await expect(page.locator('#confirm-url')).toHaveText(expectedUrl)
			expect(context.pages()).toHaveLength(1)
			const [popup] = await Promise.all([
				context.waitForEvent('page'),
				page.locator('#confirm-open').click(),
			])
			await popup.waitForLoadState('domcontentloaded')
			expect(popup.url()).toBe(expectedUrl)
			expect(await popup.evaluate(() => window.opener)).toBeNull()
			await expect(popup.locator('#ext-ok')).toHaveText('ok')
			await popup.close()
			await expect(page.locator('#confirm')).toBeHidden()
			await expect(doc.locator('#sentinel')).toHaveText('preview-alive')
		}

		// Plain external link (without target="_blank") opens in new tab without blanking preview
		await expectOpensInNewTab('#plain', 'https://external.test/plain')

		// External link with target="_blank" opens in new tab
		await expectOpensInNewTab('#blank', 'https://external.test/blank')

		// SVG <a href> and <a xlink:href> external links open in new tab
		await expectOpensInNewTab('#svg-href', 'https://external.test/svg')
		await expectOpensInNewTab('#svg-xlink', 'https://external.test/svg-xlink')

		// Dynamically added external link opens in new tab
		await expectOpensInNewTab('#dynamic', 'https://external.test/dynamic')

		// Page script calling preventDefault cancels opening
		await doc.locator('#prevented').click()
		await expect(doc.locator('#prevented-count')).toHaveText('1')

		// No frame-src or allow-popups errors from external link clicks
		expect(
			consoleErrors.filter(
				(error) =>
					error.includes('frame-src') || error.includes('allow-popups'),
			),
		).toEqual([])

		// Non-http(s) links and forged bad-protocol postMessages during a user click must not open tabs
		await doc.locator('#javascript').click()
		await doc.locator('#data').click()
		await doc.locator('#forged-bad-protocol').click()
		await page.waitForTimeout(150)
		expect(context.pages()).toHaveLength(1)

		// No referrer leaked to any external site
		expect(externalRequests).toEqual([
			{ url: 'https://external.test/plain', referer: undefined },
			{ url: 'https://external.test/blank', referer: undefined },
			{ url: 'https://external.test/svg', referer: undefined },
			{ url: 'https://external.test/svg-xlink', referer: undefined },
			{ url: 'https://external.test/dynamic', referer: undefined },
		])
	})
}

for (const hasAssets of [false, true]) {
	test(`HTML preview spot comments track element id, image path, scroll, resize, and reload (hasAssets=${hasAssets})`, async ({
		page,
	}) => {
		const wrapper = htmlPreviewBootstrap('https://kody.test')
		const pngBytes = Buffer.from(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
			'base64',
		)
		const content = `<!doctype html><meta charset="utf-8"><style>
			body { margin: 0; font: 14px sans-serif; }
			#review-section { margin: 20px; width: 400px; height: 120px; background: #eef; }
			#spacer { height: 260px; }
			#shot-card { margin: 20px; width: 320px; }
			#shot-card img { display: block; width: 200px; height: 100px; background: #ddd; }
		</style>
		<section id="review-section"><p>Review body</p></section>
		<div id="spacer"></div>
		<figure id="shot-card"><img id="shot-img" src="screenshots/hero.png" alt="Hero"></figure>
		<div style="height: 800px"></div>
		<script>
			// Forged unprompted spot pick on load must be ignored by trusted parent
			addEventListener('load', () => {
				parent.postMessage({ type: 'kody-preview-spot-pick', x: 0.1, y: 0.1, elementId: 'forged' }, '*');
			});
		</script>`

		await page.route('https://kody.test/**', (route) => {
			const path = new URL(route.request().url()).pathname
			if (path === '/')
				return route.fulfill({
					contentType: 'text/html; charset=utf-8',
					body: `<!doctype html><meta charset="utf-8"><body style="margin:0">
						<div id="stage" style="position:relative;width:600px;height:320px">
							<iframe title="preview" sandbox="allow-scripts" referrerpolicy="no-referrer" src="/wrapper" style="width:100%;height:100%;border:0;display:block"></iframe>
							<div id="overlay" style="position:absolute;inset:0;overflow:hidden;pointer-events:none"></div>
						</div>
						<script>
							const frame = document.querySelector('iframe');
							const overlay = document.getElementById('overlay');
							const png = new Uint8Array(${JSON.stringify(Array.from(pngBytes))});
							window.__picks = [];
							window.__contextPicks = [];
							window.__pins = [];
							window.__pinMode = false;
							window.__positions = {};
							window.__syncConfig = () => {
								frame.contentWindow.postMessage({
									type: 'kody-preview-spot-config',
									enabled: true,
									pinMode: window.__pinMode,
									pins: window.__pins,
								}, '*');
							};
							window.__setPinMode = (enabled) => {
								window.__pinMode = enabled;
								window.__syncConfig();
							};
							window.__reloadPreview = () => {
								frame.contentWindow.postMessage({
									type: 'kody-html-preview',
									hasAssets: ${hasAssets},
									content: ${JSON.stringify(content).replaceAll('<', '\\u003c')},
								}, '*');
							};
							window.addEventListener('message', (event) => {
								if (event.source !== frame.contentWindow || event.origin !== 'null') return;
								const data = event.data;
								if (data?.type === 'kody-preview-asset' && data.path === 'screenshots/hero.png') {
									const bytes = png.slice().buffer;
									frame.contentWindow.postMessage({ type: 'kody-preview-asset-response', id: data.id, ok: true, bytes, mediaType: 'image/png' }, '*', [bytes]);
									return;
								}
								if (data?.type === 'kody-preview-spot-pick') {
									if (!window.__pinMode || !navigator.userActivation?.isActive) return;
									const id = 'pin-' + (window.__picks.length + 1);
									const pick = { id, x: data.x, y: data.y, elementId: data.elementId, imagePath: data.imagePath };
									window.__picks.push(pick);
									window.__pins.push(pick);
									window.__syncConfig();
									return;
								}
								if (data?.type === 'kody-preview-spot-contextmenu') {
									if (!navigator.userActivation?.isActive) return;
									window.__contextPicks.push({ x: data.x, y: data.y, elementId: data.elementId, imagePath: data.imagePath });
									return;
								}
								if (data?.type === 'kody-preview-pin-positions' && Array.isArray(data.positions)) {
									overlay.innerHTML = '';
									window.__positions = {};
									for (const pos of data.positions) {
										window.__positions[pos.id] = pos;
										if (!pos.visible) continue;
										const el = document.createElement('button');
										el.dataset.pinId = pos.id;
										el.style.position = 'absolute';
										el.style.left = pos.left + 'px';
										el.style.top = pos.top + 'px';
										el.textContent = pos.id;
										overlay.appendChild(el);
									}
								}
							});
							frame.addEventListener('load', () => {
								window.__reloadPreview();
								window.__syncConfig();
							});
						</script>
					</body>`,
				})
			if (path === '/wrapper')
				return route.fulfill({
					contentType: 'text/html; charset=utf-8',
					headers: { 'Content-Security-Policy': htmlPreviewCsp },
					body: wrapper,
				})
			return route.abort()
		})

		await page.goto('https://kody.test/')
		const doc = page
			.frameLocator('iframe[title="preview"]')
			.frameLocator('iframe')
		await expect(doc.locator('#review-section')).toBeVisible()
		await page.waitForTimeout(150)

		type SpotPick = {
			id?: string
			x: number
			y: number
			elementId?: string
			imagePath?: string
		}
		type SpotWindow = Window & {
			__picks: Array<SpotPick>
			__contextPicks: Array<SpotPick>
			__positions: Record<
				string,
				{ id: string; left: number; top: number; visible: boolean }
			>
			__reloadPreview: () => void
			__setPinMode: (enabled: boolean) => void
		}

		// Forged unprompted spot pick on load must be ignored when pin mode is off
		expect(
			await page.evaluate(() => (window as unknown as SpotWindow).__picks),
		).toEqual([])

		// Enable pin mode and click center of #review-section
		await page.evaluate(() =>
			(window as unknown as SpotWindow).__setPinMode(true),
		)
		await doc.locator('#review-section').click({ position: { x: 100, y: 60 } })
		await expect
			.poll(() =>
				page.evaluate(() => (window as unknown as SpotWindow).__picks.length),
			)
			.toBe(1)
		const firstPick = await page.evaluate(
			() => (window as unknown as SpotWindow).__picks[0]!,
		)
		expect(firstPick.elementId).toBe('review-section')
		expect(firstPick.imagePath).toBeUndefined()
		expect(firstPick.x).toBeCloseTo(0.25, 1)
		expect(firstPick.y).toBeCloseTo(0.5, 1)

		// Scroll down to image and click a spot on the image
		await doc.locator('#shot-img').scrollIntoViewIfNeeded()
		await doc.locator('#shot-img').click({ position: { x: 100, y: 50 } })
		await expect
			.poll(() =>
				page.evaluate(() => (window as unknown as SpotWindow).__picks.length),
			)
			.toBe(2)
		const imagePick = await page.evaluate(
			() => (window as unknown as SpotWindow).__picks[1]!,
		)
		expect(imagePick.elementId).toBe('shot-img')
		expect(imagePick.imagePath).toBe('screenshots/hero.png')
		expect(imagePick.x).toBeCloseTo(0.5, 1)
		expect(imagePick.y).toBeCloseTo(0.5, 1)

		// Right-click also reports spot metadata
		await doc
			.locator('#shot-img')
			.click({ button: 'right', position: { x: 40, y: 20 } })
		await expect
			.poll(() =>
				page.evaluate(
					() => (window as unknown as SpotWindow).__contextPicks.length,
				),
			)
			.toBe(1)
		const ctxPick = await page.evaluate(
			() => (window as unknown as SpotWindow).__contextPicks[0]!,
		)
		expect(ctxPick.elementId).toBe('shot-img')
		expect(ctxPick.imagePath).toBe('screenshots/hero.png')

		// Pin position matches image center before scroll
		const imgBoxBefore = await doc.locator('#shot-img').boundingBox()
		expect(imgBoxBefore).not.toBeNull()
		await expect
			.poll(() =>
				page.evaluate(
					() => (window as unknown as SpotWindow).__positions['pin-2']?.top,
				),
			)
			.toBeCloseTo(imgBoxBefore!.y + imgBoxBefore!.height / 2, 0)

		// Pin moves accurately when scrolling the preview
		await doc.locator('body').evaluate(() => window.scrollBy(0, 60))
		const imgBoxAfterScroll = await doc.locator('#shot-img').boundingBox()
		await expect
			.poll(() =>
				page.evaluate(
					() => (window as unknown as SpotWindow).__positions['pin-2']?.top,
				),
			)
			.toBeCloseTo(imgBoxAfterScroll!.y + imgBoxAfterScroll!.height / 2, 0)

		// Pin stays aligned after resizing the preview stage
		await page.evaluate(() => {
			const stage = document.getElementById('stage')!
			stage.style.width = '480px'
			stage.style.height = '260px'
		})
		const imgBoxAfterResize = await doc.locator('#shot-img').boundingBox()
		await expect
			.poll(() =>
				page.evaluate(
					() => (window as unknown as SpotWindow).__positions['pin-2']?.left,
				),
			)
			.toBeCloseTo(imgBoxAfterResize!.x + imgBoxAfterResize!.width / 2, 0)

		// Pin reappears in the right place after reloading the preview
		await page.evaluate(() =>
			(window as unknown as SpotWindow).__reloadPreview(),
		)
		await expect(doc.locator('#review-section')).toBeVisible()
		const sectionBoxAfterReload = await doc
			.locator('#review-section')
			.boundingBox()
		await expect
			.poll(() =>
				page.evaluate(
					() => (window as unknown as SpotWindow).__positions['pin-1']?.top,
				),
			)
			.toBeCloseTo(
				sectionBoxAfterReload!.y + sectionBoxAfterReload!.height / 2,
				0,
			)
	})
}

const oneByOnePngBytes = Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jxX8AAAAASUVORK5CYII=',
	),
	(char) => char.charCodeAt(0),
)

test('HTML previews render immediately while slow images load progressively', async ({
	page,
}) => {
	const content = `<!doctype html><html><head>
		<meta charset="utf-8">
		<link rel="stylesheet" href="styles.css">
	</head><body>
		<h1 id="heading">Preview ready immediately</h1>
		<img id="fast" src="fast.png">
		<img id="slow" src="slow.png">
	</body></html>`
	let releaseSlow!: () => void
	const slowGate = new Promise<void>((resolve) => {
		releaseSlow = resolve
	})
	const requested: Array<string> = []
	await page.exposeFunction('readSlowFixtureAsset', async (path: string) => {
		requested.push(path)
		if (path === 'styles.css') {
			return {
				mediaType: 'text/css',
				bytes: Array.from('#heading{color:rgb(10,20,30)}', (c) =>
					c.charCodeAt(0),
				),
			}
		}
		if (path === 'fast.png') {
			return { mediaType: 'image/png', bytes: oneByOnePngBytes }
		}
		if (path === 'slow.png') {
			await slowGate
			return { mediaType: 'image/png', bytes: oneByOnePngBytes }
		}
		return null
	})
	const requests: Array<string> = []
	await page.route('**/*', async (route) => {
		const url = route.request().url()
		requests.push(url)
		if (url === 'https://preview.test/') {
			return route.fulfill({
				contentType: 'text/html',
				body: `<!doctype html><iframe title="preview" sandbox="allow-scripts" src="/wrapper"></iframe><script>
				const frame = document.querySelector('iframe');
				addEventListener('message', async (event) => {
					const {type, id, path} = event.data;
					if (event.source !== frame.contentWindow || event.origin !== 'null' || type !== 'kody-preview-asset') return;
					const result = await readSlowFixtureAsset(path);
					const bytes = result ? Uint8Array.from(result.bytes).buffer : undefined;
					event.source.postMessage({type:'kody-preview-asset-response', id, ok: !!result, bytes, mediaType: result?.mediaType}, '*', bytes ? [bytes] : []);
				});
				frame.addEventListener('load', () => {
					frame.contentWindow.postMessage({type:'kody-html-preview',hasAssets:true,content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*');
				});
				</script>`,
			})
		}
		if (url === 'https://preview.test/wrapper') {
			return route.fulfill({
				contentType: 'text/html',
				headers: { 'Content-Security-Policy': htmlPreviewCsp },
				body: htmlPreviewBootstrap('https://preview.test'),
			})
		}
		await route.fulfill({ body: 'unexpected network request' })
	})
	await page.goto('https://preview.test/')
	const doc = page
		.frameLocator('iframe[title="preview"]')
		.frameLocator('iframe')

	// HTML and stylesheet must render before slow.png resolves
	await expect(doc.locator('#heading')).toHaveText('Preview ready immediately')
	await expect(doc.locator('#heading')).toHaveCSS('color', 'rgb(10, 20, 30)')
	// Fast image arrives while slow image is still pending with a transparent placeholder
	await expect(doc.locator('#fast')).toHaveAttribute('src', /^blob:/)
	await expect(doc.locator('#fast')).toHaveJSProperty('naturalWidth', 1)
	await expect(doc.locator('#slow')).toHaveAttribute(
		'src',
		/^data:image\/svg\+xml,/,
	)

	// Releasing slow.png swaps it into the already-rendered document
	releaseSlow()
	await expect(doc.locator('#slow')).toHaveAttribute('src', /^blob:/)
	await expect(doc.locator('#slow')).toHaveJSProperty('naturalWidth', 1)
	expect(requests).toEqual([
		'https://preview.test/',
		'https://preview.test/wrapper',
	])
})

test('HTML previews load more than 16 images progressively under the concurrency cap', async ({
	page,
}) => {
	const count = 24
	const imgs = Array.from(
		{ length: count },
		(_, index) => `<img id="img-${index}" src="shot-${index}.png">`,
	).join('\n')
	const content = `<!doctype html><html><body><h1 id="title">Gallery</h1>${imgs}</body></html>`

	let inFlight = 0
	let maxInFlight = 0
	const queue: Array<() => void> = []
	const concurrencyCap = 16
	async function withConcurrencyCap<T>(fn: () => Promise<T>): Promise<T> {
		if (inFlight >= concurrencyCap) {
			await new Promise<void>((resolve) => queue.push(resolve))
		}
		inFlight++
		maxInFlight = Math.max(maxInFlight, inFlight)
		try {
			return await fn()
		} finally {
			inFlight--
			queue.shift()?.()
		}
	}

	await page.exposeFunction('readManyFixtureAsset', async (_path: string) => {
		return withConcurrencyCap(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15))
			return { mediaType: 'image/png', bytes: oneByOnePngBytes }
		})
	})
	await page.route('**/*', async (route) => {
		const url = route.request().url()
		if (url === 'https://preview.test/') {
			return route.fulfill({
				contentType: 'text/html',
				body: `<!doctype html><iframe title="preview" sandbox="allow-scripts" src="/wrapper"></iframe><script>
				const frame = document.querySelector('iframe');
				addEventListener('message', async (event) => {
					const {type, id, path} = event.data;
					if (event.source !== frame.contentWindow || event.origin !== 'null' || type !== 'kody-preview-asset') return;
					const result = await readManyFixtureAsset(path);
					const bytes = result ? Uint8Array.from(result.bytes).buffer : undefined;
					event.source.postMessage({type:'kody-preview-asset-response', id, ok: !!result, bytes, mediaType: result?.mediaType}, '*', bytes ? [bytes] : []);
				});
				frame.addEventListener('load', () => {
					frame.contentWindow.postMessage({type:'kody-html-preview',hasAssets:true,content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*');
				});
				</script>`,
			})
		}
		if (url === 'https://preview.test/wrapper') {
			return route.fulfill({
				contentType: 'text/html',
				headers: { 'Content-Security-Policy': htmlPreviewCsp },
				body: htmlPreviewBootstrap('https://preview.test'),
			})
		}
		await route.fulfill({ body: 'unexpected network request' })
	})
	await page.goto('https://preview.test/')
	const doc = page
		.frameLocator('iframe[title="preview"]')
		.frameLocator('iframe')

	await expect(doc.locator('#title')).toHaveText('Gallery')
	for (let index = 0; index < count; index++) {
		await expect(doc.locator(`#img-${index}`)).toHaveJSProperty(
			'naturalWidth',
			1,
		)
	}
	expect(maxInFlight).toBeLessThanOrEqual(concurrencyCap)
})

test('HTML previews respect loading="lazy" until scrolled into view', async ({
	page,
}) => {
	const content = `<!doctype html><html><body style="margin:0">
		<a id="jump" href="#bottom-section">Jump to bottom</a>
		<img id="top-lazy" loading="lazy" src="top-lazy.png" width="40" height="40">
		<div style="height: 3000px">Spacer</div>
		<section id="bottom-section">
			<img id="bottom-lazy" loading="lazy" src="bottom-lazy.png" width="40" height="40">
			<picture>
				<source srcset="bottom-source.png 1x">
				<img id="bottom-picture" loading="lazy" src="bottom-picture.png" width="40" height="40">
			</picture>
		</section>
	</body></html>`

	const requested: Array<string> = []
	await page.exposeFunction('readLazyFixtureAsset', async (path: string) => {
		requested.push(path)
		return { mediaType: 'image/png', bytes: oneByOnePngBytes }
	})
	const requests: Array<string> = []
	await page.route('**/*', async (route) => {
		const url = route.request().url()
		requests.push(url)
		if (url === 'https://preview.test/') {
			return route.fulfill({
				contentType: 'text/html',
				body: `<!doctype html><iframe title="preview" sandbox="allow-scripts" src="/wrapper" style="width:600px;height:400px;border:0"></iframe><script>
				const frame = document.querySelector('iframe');
				addEventListener('message', async (event) => {
					const {type, id, path} = event.data;
					if (event.source !== frame.contentWindow || event.origin !== 'null' || type !== 'kody-preview-asset') return;
					const result = await readLazyFixtureAsset(path);
					const bytes = result ? Uint8Array.from(result.bytes).buffer : undefined;
					event.source.postMessage({type:'kody-preview-asset-response', id, ok: !!result, bytes, mediaType: result?.mediaType}, '*', bytes ? [bytes] : []);
				});
				frame.addEventListener('load', () => {
					frame.contentWindow.postMessage({type:'kody-html-preview',hasAssets:true,content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*');
				});
				</script>`,
			})
		}
		if (url === 'https://preview.test/wrapper') {
			return route.fulfill({
				contentType: 'text/html',
				headers: { 'Content-Security-Policy': htmlPreviewCsp },
				body: htmlPreviewBootstrap('https://preview.test'),
			})
		}
		await route.fulfill({ body: 'unexpected network request' })
	})
	await page.goto('https://preview.test/')
	const doc = page
		.frameLocator('iframe[title="preview"]')
		.frameLocator('iframe')

	// Above-the-fold lazy image loads right away
	await expect(doc.locator('#top-lazy')).toHaveJSProperty('naturalWidth', 1)
	// Give any eager requests a chance to fire if broken
	await page.waitForTimeout(150)
	expect(requested).toEqual(['top-lazy.png'])

	// Clicking the in-page anchor link scrolls to #bottom-section and triggers lazy images
	await doc.locator('#jump').click()
	await expect(doc.locator('#bottom-lazy')).toHaveJSProperty('naturalWidth', 1)
	await expect(doc.locator('#bottom-picture')).toHaveJSProperty(
		'naturalWidth',
		1,
	)
	expect(requested.sort()).toEqual([
		'bottom-lazy.png',
		'bottom-picture.png',
		'bottom-source.png',
		'top-lazy.png',
	])
	expect(requests).toEqual([
		'https://preview.test/',
		'https://preview.test/wrapper',
	])
})

test('HTML previews render neutral transparent placeholders for pending lazy images, srcset, and picture without hiding failed loads', async ({
	page,
}) => {
	const content = `<!doctype html><html><body style="margin:0">
		<a id="jump" href="#gallery">Jump to gallery</a>
		<div style="height: 3000px">Spacer</div>
		<section id="gallery">
			<img id="lazy-sized" loading="lazy" src="lazy-sized.png" alt="Sized lazy screenshot" width="240" height="120" style="display:block">
			<img id="lazy-unsized" loading="lazy" src="lazy-unsized.png" alt="Unsized lazy screenshot" style="display:block">
			<img id="lazy-srcset" loading="lazy" srcset="srcset-1x.png 1x, srcset-2x.png 2x" alt="Srcset lazy screenshot" width="160" height="80" style="display:block">
			<picture>
				<source id="pic-source" srcset="pic-source.png 1x">
				<img id="lazy-picture-nosrc" loading="lazy" alt="Picture source only" width="180" height="90" style="display:block">
			</picture>
			<img id="missing-src" loading="lazy" src="missing.png" alt="Missing screenshot" width="120" height="60" style="display:block">
			<img id="missing-srcset" loading="lazy" srcset="missing-srcset.png 1x" alt="Missing srcset screenshot" width="120" height="60" style="display:block">
			<picture>
				<source id="missing-pic-source" srcset="missing-pic.png 1x">
				<img id="missing-picture" loading="lazy" alt="Missing picture screenshot" width="120" height="60" style="display:block">
			</picture>
		</section>
		<pre id="load-log"></pre>
		<script>
			const log = [];
			document.getElementById('lazy-sized').addEventListener('load', (event) => {
				log.push(event.currentTarget.getAttribute('src')?.slice(0, 5) ?? '');
				document.getElementById('load-log').textContent = JSON.stringify(log);
			}, { once: true });
		</script>
	</body></html>`

	const requested: Array<string> = []
	let releaseAssets!: () => void
	const assetGate = new Promise<void>((resolve) => {
		releaseAssets = resolve
	})
	await page.exposeFunction(
		'readPlaceholderFixtureAsset',
		async (path: string) => {
			requested.push(path)
			await assetGate
			if (path.startsWith('missing')) return null
			return { mediaType: 'image/png', bytes: oneByOnePngBytes }
		},
	)
	await page.route('**/*', async (route) => {
		const url = route.request().url()
		if (url === 'https://preview.test/') {
			return route.fulfill({
				contentType: 'text/html',
				body: `<!doctype html><iframe title="preview" sandbox="allow-scripts" src="/wrapper" style="width:600px;height:600px;border:0"></iframe><script>
				const frame = document.querySelector('iframe');
				addEventListener('message', async (event) => {
					const {type, id, path} = event.data;
					if (event.source !== frame.contentWindow || event.origin !== 'null' || type !== 'kody-preview-asset') return;
					const result = await readPlaceholderFixtureAsset(path);
					const bytes = result ? Uint8Array.from(result.bytes).buffer : undefined;
					event.source.postMessage({type:'kody-preview-asset-response', id, ok: !!result, bytes, mediaType: result?.mediaType}, '*', bytes ? [bytes] : []);
				});
				frame.addEventListener('load', () => {
					frame.contentWindow.postMessage({type:'kody-html-preview',hasAssets:true,content:${JSON.stringify(content).replaceAll('<', '\\u003c')}}, '*');
				});
				</script>`,
			})
		}
		if (url === 'https://preview.test/wrapper') {
			return route.fulfill({
				contentType: 'text/html',
				headers: { 'Content-Security-Policy': htmlPreviewCsp },
				body: htmlPreviewBootstrap('https://preview.test'),
			})
		}
		await route.fulfill({ body: 'unexpected network request' })
	})
	await page.goto('https://preview.test/')
	const doc = page
		.frameLocator('iframe[title="preview"]')
		.frameLocator('iframe')

	await expect(doc.locator('#jump')).toBeVisible()
	await page.waitForTimeout(150)
	expect(requested).toEqual([])

	const expectedImages = [
		['lazy-sized', 'Sized lazy screenshot', 240, 120],
		['lazy-unsized', 'Unsized lazy screenshot', 1, 1],
		['lazy-srcset', 'Srcset lazy screenshot', 160, 80],
		['lazy-picture-nosrc', 'Picture source only', 180, 90],
		['missing-src', 'Missing screenshot', 120, 60],
		['missing-srcset', 'Missing srcset screenshot', 120, 60],
		['missing-picture', 'Missing picture screenshot', 120, 60],
	] as const

	// Phase 1: While offscreen, every lazy image has a transparent SVG placeholder src,
	// preserves its declared dimensions, and keeps accessible alt text.
	for (const [id, alt] of expectedImages) {
		const img = doc.locator(`#${id}`)
		await expect(img).toHaveAttribute('src', /^data:image\/svg\+xml,/)
		await expect(img).toHaveAttribute('alt', alt)
		await expect(doc.getByRole('img', { name: alt, exact: true })).toHaveCount(
			1,
		)
	}
	const sizedBoxOffscreen = await doc.locator('#lazy-sized').boundingBox()
	expect(sizedBoxOffscreen).toMatchObject({ width: 240, height: 120 })

	// Phase 2: Scroll to the gallery while asset reads are still in flight.
	// Every image decodes its transparent SVG placeholder (not broken, exact size, no alt flash).
	await doc.locator('#jump').click()
	for (const [id, alt, width, height] of expectedImages) {
		const img = doc.locator(`#${id}`)
		await expect(img).toHaveAttribute('src', /^data:image\/svg\+xml,/)
		await expect(img).toHaveAttribute('alt', alt)
		await expect(img).toHaveJSProperty('complete', true)
		await expect(img).toHaveJSProperty('naturalWidth', width)
		await expect(img).toHaveJSProperty('naturalHeight', height)
	}
	const sizedBoxPending = await doc.locator('#lazy-sized').boundingBox()
	expect(sizedBoxPending).toMatchObject({ width: 240, height: 120 })
	// Transparent placeholder decode must not fire page load listeners
	await expect(doc.locator('#load-log')).toHaveText('')

	// Phase 3: Release asset reads. Valid images swap to blob URLs with no layout jump;
	// missing images genuinely fail instead of staying on the transparent placeholder.
	releaseAssets()

	// Valid images swap to blob URLs and render with no layout jump on sized elements
	await expect(doc.locator('#lazy-sized')).toHaveAttribute('src', /^blob:/)
	await expect(doc.locator('#lazy-sized')).toHaveJSProperty('naturalWidth', 1)
	await expect(doc.locator('#load-log')).toHaveText('["blob:"]')
	const sizedBoxAfter = await doc.locator('#lazy-sized').boundingBox()
	expect(sizedBoxAfter).toMatchObject({ width: 240, height: 120 })

	await expect(doc.locator('#lazy-unsized')).toHaveAttribute('src', /^blob:/)
	await expect(doc.locator('#lazy-unsized')).toHaveJSProperty('naturalWidth', 1)

	await expect(doc.locator('#lazy-srcset')).toHaveAttribute('srcset', /blob:/)
	await expect(doc.locator('#lazy-srcset')).not.toHaveAttribute('src')
	await expect(doc.locator('#lazy-srcset')).toHaveJSProperty('naturalWidth', 1)

	await expect(doc.locator('#pic-source')).toHaveAttribute('srcset', /blob:/)
	await expect(doc.locator('#lazy-picture-nosrc')).not.toHaveAttribute('src')
	await expect(doc.locator('#lazy-picture-nosrc')).toHaveJSProperty(
		'naturalWidth',
		1,
	)

	// Genuinely failed images must not stay on the transparent placeholder
	await expect(doc.locator('#missing-src')).toHaveAttribute(
		'src',
		'missing.png',
	)
	await expect(doc.locator('#missing-src')).toHaveJSProperty('complete', true)
	await expect(doc.locator('#missing-src')).toHaveJSProperty('naturalWidth', 0)

	await expect(doc.locator('#missing-srcset')).toHaveAttribute(
		'srcset',
		'missing-srcset.png 1x',
	)
	await expect(doc.locator('#missing-srcset')).not.toHaveAttribute('src')
	await expect(doc.locator('#missing-srcset')).toHaveJSProperty(
		'complete',
		true,
	)
	await expect(doc.locator('#missing-srcset')).toHaveJSProperty(
		'naturalWidth',
		0,
	)

	await expect(doc.locator('#missing-pic-source')).toHaveAttribute(
		'srcset',
		'missing-pic.png 1x',
	)
	await expect(doc.locator('#missing-picture')).not.toHaveAttribute('src')
	await expect(doc.locator('#missing-picture')).toHaveJSProperty(
		'complete',
		true,
	)
	await expect(doc.locator('#missing-picture')).toHaveJSProperty(
		'naturalWidth',
		0,
	)
})

test('HtmlPreview preserves scroll position and DOM state when external link confirmation opens, cancels, or confirms', async ({
	page,
}) => {
	const content = `<!doctype html><html><body style="margin:0"><div style="height:2400px">Top</div><a id="ext" href="https://example.com/">Example</a><div style="height:400px">Bottom</div><script>document.body.setAttribute('data-init', String(Math.random()));</script></body></html>`
	const bundled = await build({
		stdin: {
			contents: `import React from 'react';
import { createRoot } from 'react-dom/client';
import { HtmlPreview } from './packages/worker/start/pages/file-viewers/html-file-viewer.tsx';
const content = ${JSON.stringify(content)};
createRoot(document.getElementById('root')).render(
	<div style={{ height: '600px', display: 'flex', flexDirection: 'column' }}>
		<HtmlPreview content={content} orgSlug="jane" inline={false} fill={true} />
	</div>,
);`,
			resolveDir: process.cwd(),
			loader: 'tsx',
		},
		bundle: true,
		write: false,
		platform: 'browser',
		format: 'iife',
		jsx: 'automatic',
		jsxImportSource: '@emotion/react',
		alias: {
			'#universal': resolve('packages/worker/universal'),
			react: resolve('node_modules/@tanstack/redact/dist/react/index.js'),
			'react-dom/client': resolve(
				'node_modules/@tanstack/redact/dist/dom/client.js',
			),
			'react-dom': resolve('node_modules/@tanstack/redact/dist/dom/index.js'),
			'react/jsx-runtime': resolve(
				'node_modules/@tanstack/redact/dist/react/jsx-runtime.js',
			),
		},
		define: {
			'process.env.NODE_ENV': '"production"',
			'import.meta.env.BASE_URL': '"/"',
		},
		plugins: [
			{
				name: 'html-preview-stubs',
				setup(builder) {
					builder.onResolve(
						{ filter: /@tanstack\/react-router|site-link\.tsx$/ },
						(args) => ({ path: args.path, namespace: 'stub' }),
					)
					builder.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
						loader: 'tsx',
						resolveDir: process.cwd(),
						contents: args.path.includes('react-router')
							? `export function useRouter(){return{navigate:({href})=>location.href=href}}`
							: `export function SiteLink({href,children,reloadDocument,...props}){return <a href={href} {...props}>{children}</a>}`,
					}))
				},
			},
		],
	})
	const previewPath = htmlPreviewPath('jane')
	let wrapperFetches = 0
	await page.context().route('**/*', async (route) => {
		const url = route.request().url()
		if (url === 'https://preview.test/') {
			return route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: '<!doctype html><html><body style="margin:0"><div id="root"></div><script src="/app.js"></script></body></html>',
			})
		}
		if (url === 'https://preview.test/app.js') {
			return route.fulfill({
				contentType: 'application/javascript; charset=utf-8',
				body: bundled.outputFiles[0]!.text,
			})
		}
		if (url === `https://preview.test${previewPath}`) {
			wrapperFetches++
			return route.fulfill({
				contentType: 'text/html; charset=utf-8',
				headers: {
					'Content-Security-Policy': htmlPreviewCsp,
					'Permissions-Policy': htmlPreviewPermissions,
				},
				body: htmlPreviewBootstrap('https://preview.test'),
			})
		}
		if (url === 'https://example.com/') {
			return route.fulfill({
				contentType: 'text/html; charset=utf-8',
				body: '<!doctype html><pre id="info"></pre><script>document.getElementById("info").textContent = JSON.stringify({ opener: window.opener === null, referrer: document.referrer });</script>',
			})
		}
		await route.abort()
	})

	await page.goto('https://preview.test/')
	const outerFrame = page.locator('iframe[title="HTML preview"]')
	await expect(outerFrame).toHaveAttribute('sandbox', 'allow-scripts')
	await expect(outerFrame).toHaveAttribute('referrerpolicy', 'no-referrer')

	const inner = outerFrame
		.contentFrame()
		.frameLocator('iframe[title="Interactive HTML document"]')
	await expect(inner.locator('#ext')).toBeVisible()
	const initialState = await inner.locator('body').evaluate((body) => {
		body.setAttribute('data-runtime', 'alive')
		return body.getAttribute('data-init')
	})
	expect(initialState).toBeTruthy()

	await inner.locator('#ext').scrollIntoViewIfNeeded()
	const scrolledY = await inner.locator('body').evaluate(() => window.scrollY)
	expect(scrolledY).toBeGreaterThan(1000)

	// Open confirmation bar: preview must not reload or jump to top
	await inner.locator('#ext').click()
	const confirmation = page.getByRole('region', {
		name: 'External link confirmation',
	})
	await expect(confirmation).toBeVisible()
	await expect(confirmation).toContainText('https://example.com/')
	await page.waitForTimeout(200)
	expect(wrapperFetches).toBe(1)
	const afterOpen = await inner.locator('body').evaluate((body) => ({
		init: body.getAttribute('data-init'),
		runtime: body.getAttribute('data-runtime'),
		scrollY: window.scrollY,
	}))
	expect(afterOpen).toEqual({
		init: initialState,
		runtime: 'alive',
		scrollY: scrolledY,
	})

	// Cancel confirmation bar: preview must not reload or jump to top
	await confirmation.getByRole('button', { name: 'Cancel' }).click()
	await expect(confirmation).toBeHidden()
	await page.waitForTimeout(200)
	expect(wrapperFetches).toBe(1)
	const afterCancel = await inner.locator('body').evaluate((body) => ({
		init: body.getAttribute('data-init'),
		runtime: body.getAttribute('data-runtime'),
		scrollY: window.scrollY,
	}))
	expect(afterCancel).toEqual({
		init: initialState,
		runtime: 'alive',
		scrollY: scrolledY,
	})

	// Open again and confirm: popup opens safely and preview does not reload or jump to top
	await inner.locator('#ext').click()
	await expect(confirmation).toBeVisible()
	const popupPromise = page.waitForEvent('popup')
	await confirmation.getByRole('link', { name: 'Open in new tab' }).click()
	const popup = await popupPromise
	await popup.waitForLoadState('domcontentloaded')
	await expect(popup.locator('#info')).toHaveText(
		JSON.stringify({ opener: true, referrer: '' }),
	)
	await popup.close()
	await expect(confirmation).toBeHidden()
	await page.waitForTimeout(200)
	expect(wrapperFetches).toBe(1)
	const afterConfirm = await inner.locator('body').evaluate((body) => ({
		init: body.getAttribute('data-init'),
		runtime: body.getAttribute('data-runtime'),
		scrollY: window.scrollY,
	}))
	expect(afterConfirm).toEqual({
		init: initialState,
		runtime: 'alive',
		scrollY: scrolledY,
	})
})
