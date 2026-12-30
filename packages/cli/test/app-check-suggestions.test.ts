import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { analyzeSource } from '../src/app-check/source-analysis.js'
import { newSuggestions } from '../src/app-check/suggestions.js'
import { observeVariants } from '../src/app-check/browser-analysis.js'

test('retry keys and repeated reads require an actual repeated operation', () => {
	const report = newSuggestions()
	analyzeSource(
		ts,
		'app.ts',
		`
 const read=()=>fetch('/status')
 setInterval(()=>read(),1000)
 function poll(){storage.get('state');const timer=setTimeout(poll,500)}
 const repeat=()=>{fetch('/count');const timer=setTimeout(repeat,500)}
 const tick=()=>setTimeout(tick,Number(localStorage.getItem('interval'))||1000)
 const loop=()=>{return setTimeout(loop,Number(localStorage.getItem('interval'))||1000)}
 function anotherComponent(){const read=()=>Date.now();setInterval(read, 1000)}
 function refresh(): Promise<Response>
 function refresh(){return fetch('/status')}
 setInterval(refresh, 1000)
 setInterval(()=>{const inner=()=>fetch('/status',{['method']:'GET'}); inner()},1000)
 const opts={refetchInterval: 300}
 retry(()=>fetch('/orders',{headers:{'Idempotency-Key':crypto.randomUUID()}}))
 for(let attempt=0;attempt<3;attempt++)submit({idempotencyKey:crypto.randomUUID()})
 `,
		report,
	)
	assert.deepEqual(
		report.suggestions.map((item) => item.check),
		[
			'browser-polling',
			'browser-polling',
			'browser-polling',
			'browser-polling',
			'browser-polling',
			'browser-polling',
			'browser-polling',
			'browser-polling',
			'retry-key',
			'retry-key',
		],
	)
	assert.ok(report.suggestions.every((item) => item.guidance.includes('.md#')))
	const good = newSuggestions()
	analyzeSource(
		ts,
		'app.ts',
		`
 const idempotencyKey=crypto.randomUUID()
 retry(()=>submit({idempotencyKey}))
 for(const order of orders)submit({idempotencyKey:crypto.randomUUID()})
 setInterval(()=>fetch('/heartbeat',{method:'POST'}),500)
 setInterval(()=>updateClock(),1000)
 setInterval(fetch('/only-once'),1000)
 retry(submit({idempotencyKey:crypto.randomUUID()}))
 setTimeout(()=>fetch('/status'),1000)
 const read=()=>fetch('/status')
 function clock(){const read=()=>Date.now();setInterval(read, 1000)}
 function display(read){setInterval(read, 1000)}
 setInterval(()=>fetch('/write',{['method']:'POST'}),1000)
 setInterval(()=>fetch('/unknown',{[key]:'POST'}),1000)
 setInterval(()=>{const read=()=>fetch('/unused'); Date.now()},1000)
 setInterval(()=>{function read(){fetch('/unused')} Date.now()},1000)
 setInterval(()=>fetch(new Request('/write',{method:'POST'})),1000)
 function shadow(fetch){setInterval(()=>fetch('/local'),1000)}
 function poll(){const poll=()=>fetch('/once');setTimeout(poll,500)}
 const options={refetchInterval:false}
 `,
		good,
	)
	assert.deepEqual(good.suggestions, [])
})

test('isolated browser pass measures collapsed media, overflow and a flash without clicking production controls', async (t) => {
	let clicks = 0
	const server = createServer((req, res) => {
		if (req.url === '/click') clicks++
		if (req.url === '/photo') {
			res.setHeader('Content-Type', 'image/svg+xml')
			res.end(
				'<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"/>',
			)
			return
		}
		res.setHeader('Content-Type', 'text/html')
		res.end(`<!doctype html><meta name="viewport" content="width=device-width">
 <style>img{display:block}.spinner{width:20px;height:20px;background:red}</style>
 <details ontoggle="fetch('/click')"><summary>More</summary>Text</details>
 <img id="bad" src="/photo"><img width="60" height="60" src="/photo">
 <div style="overflow:auto"><div style="width:1500px">Scrollable</div></div>
 <div id="wide" style="width:600px">Wide</div><div class="spinner"></div>
 <script>setTimeout(()=>document.querySelector('.spinner').remove(),180)</script>`)
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	t.after(() => server.close())
	const address = server.address()
	assert.ok(address && typeof address === 'object')
	const browser = await chromium.launch()
	t.after(() => browser.close())
	const report = newSuggestions()
	await observeVariants(
		browser,
		{
			mobile: { viewport: { width: 390, height: 800 } },
			desktop: { viewport: { width: 1280, height: 800 } },
		},
		'http://127.0.0.1:' + address.port,
		process.cwd(),
		false,
		report,
	)
	assert.equal(clicks, 0)
	assert.deepEqual(
		report.suggestions
			.filter((s) => s.check === 'unreserved-media')
			.map((s) => s.selector),
		['#bad'],
	)
	assert.equal(
		report.suggestions.find((s) => s.check === 'mobile-overflow')?.selector,
		'#wide',
	)
	assert.ok(report.suggestions.some((s) => s.check === 'loading-flash'))
	assert.ok(report.suggestions.some((s) => s.check === 'theme-support'))
})
