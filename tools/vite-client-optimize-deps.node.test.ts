import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'

const repoRoot = new URL('..', import.meta.url)

test('client optimizeDeps prebundles events so first PowerPoint export cannot reload the page', async () => {
	const config = await readFile(new URL('vite.config.ts', repoRoot), 'utf8')
	const clientOptimize =
		/exclude:\s*\['pptxgenjs'\],\s*include:\s*\[([^\]]+)\]/.exec(config)
	const listed = clientOptimize?.[1]
	expect(listed).toBeTruthy()
	if (!listed) return
	const include = listed
		.split(',')
		.map((entry) => entry.replaceAll(/[\s']/g, ''))
		.filter(Boolean)
	expect(include).toContain('events')

	const streamBrowser = await readFile(
		new URL(
			'node_modules/readable-stream/lib/internal/streams/stream-browser.js',
			repoRoot,
		),
		'utf8',
	)
	expect(streamBrowser).toContain("require('events')")
})
