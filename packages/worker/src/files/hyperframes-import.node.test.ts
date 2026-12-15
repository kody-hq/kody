import { expect, test } from 'vitest'
import { readWorkspacePresentation } from '#universal/workspace-presentation.ts'
import { publicWorkspacePresentation } from '#universal/public-workspace-presentation.ts'
import { importHyperFramesPresentation } from './hyperframes-import.ts'

test('HyperFrames import preserves reveal and animation stops without exposing manifest notes', async () => {
	const html = `<!doctype html><div data-composition-id="intro" data-label="  Welcome &amp; intro  "></div><script type="application/hyperframes-slideshow+json">
		{"slides":[{"sceneId":"intro","fragments":[0,1.5],"animationFragments":[0,0.5,1.5],"notes":"Private intro"}],
		"slideSequences":[{"slides":[{"sceneId":"alternate","notes":"Private alternate"}]}]}
	</script><script src="https://cdn.jsdelivr.net/npm/@hyperframes/core@0.8.172/dist/hyperframe.runtime.iife.js"></script><script>window.__deckTimeline={pause(){}}</script>`
	const id = crypto.randomUUID()
	const imported = await importHyperFramesPresentation(id, html)
	expect(imported.presentation.importDiagnostics).toBeUndefined()
	const content = JSON.stringify({
		...imported.presentation,
		timelineHtml: imported.timelineHtml,
	})
	expect(await importHyperFramesPresentation(id, html)).toEqual(imported)
	const deck = readWorkspacePresentation(content)
	expect(deck.slides[0]).toMatchObject({
		title: 'Welcome & intro',
		sceneId: 'intro',
		fragments: [0, 1.5],
		notes: 'Private intro',
	})
	expect(deck.timelineHtml).toContain('"animationFragments":[0,0.5,1.5]')
	expect(publicWorkspacePresentation(content)).not.toContain('Private')
})

test('bundle imports inline supplied scripts, CSS and media without fetching', async () => {
	const { assemblePresentationBundle } =
		await import('./presentation-bundle.ts')
	const html =
		'<link rel="stylesheet" href="css/deck.css"><script src="https://cdn.example/gsap.js"></script><script src="https://cdn.jsdelivr.net/npm/@hyperframes/core@0.8.172/dist/hyperframe.runtime.iife.js"></script><img src="assets/picture.png">'
	const assets = {
		'css/deck.css': {
			encoding: 'utf8',
			content: '@font-face {font-family: Demo; src: url(../assets/demo.woff2)}',
		},
		'https://cdn.example/gsap.js': {
			encoding: 'utf8',
			content: 'window.gsap = {}',
		},
		'assets/demo.woff2': {
			encoding: 'base64',
			mediaType: 'font/woff2',
			content: 'AQID',
		},
		'assets/picture.png': {
			encoding: 'base64',
			mediaType: 'image/png',
			content: 'AQID',
		},
	} as const
	const source = assemblePresentationBundle(html, assets)
	expect(source).toContain('<script>window.gsap = {}</script>')
	expect(source).not.toContain('hyperframe.runtime.iife.js')
	expect(source).toContain('url("data:font/woff2;base64,AQID")')
	expect(source).toContain('src="data:image/png;base64,AQID"')
	expect(() => assemblePresentationBundle(html, {})).toThrow(
		'Supply the presentation asset',
	)
})

test('unsupported imports remain readable as drafts and cannot be projected to an audience', async () => {
	const html =
		'<img src="./missing.png"><script type="application/hyperframes-slideshow+json">{"slides":[{"sceneId":"missing","fragments":[0]}]}</script>'
	const { presentation } = await importHyperFramesPresentation(
		crypto.randomUUID(),
		html,
	)
	const draft = JSON.stringify(presentation)
	expect(
		readWorkspacePresentation(draft).importDiagnostics?.map(
			(item) => item.code,
		),
	).toEqual(['external-resource', 'missing-scene'])
	expect(() => publicWorkspacePresentation(draft)).toThrow('before sharing')
})

test('a repaired timeline must still declare every scene used by the deck', async () => {
	const fileId = crypto.randomUUID()
	const html = `<div data-composition-id="intro"></div>
		<div data-composition-id="closing"></div>
		<script type="application/hyperframes-slideshow+json">
			{"slides":[{"sceneId":"intro","fragments":[0]}]}
		</script>`
	const incomplete = await importHyperFramesPresentation(fileId, html, [
		'intro',
		'closing',
	])
	expect(incomplete.presentation.importDiagnostics).toEqual([
		expect.objectContaining({ code: 'missing-scene', severity: 'error' }),
	])
	const repaired = await importHyperFramesPresentation(
		fileId,
		html.replace(
			'"fragments":[0]}',
			'"fragments":[0]},{"sceneId":"closing","fragments":[1]}',
		),
		['intro', 'closing'],
	)
	expect(repaired.presentation.importDiagnostics).toBeUndefined()
})
