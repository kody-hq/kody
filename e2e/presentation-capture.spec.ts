import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'
import { resolve } from 'node:path'
import JSZip from 'jszip'
import { capturePresentationFrame } from '../packages/worker/src/files/presentation-frame.ts'
import type { nativePresentationComposition } from '../packages/worker/universal/native-presentation-composition.ts'
import { presentationSlideFromLayout } from '../packages/worker/universal/presentation-slide-layouts.ts'

test('captures a ready custom reveal with the same isolated player as the deck', async ({
	page,
}) => {
	const slideId = randomUUID()
	const revealId = randomUUID()
	const deck = {
		version: 1,
		slides: [
			{
				id: slideId,
				title: 'Custom animation',
				fragments: [0, 1],
				revealIds: [randomUUID(), revealId],
				notes: 'Private speaker cue',
				html: `<style>body{background:#314159} h1{color:white}</style>
				<h1>Opening</h1>
				<img src="https://example.invalid/must-stay-offline.png">
				<script>
					if (parent.document.querySelector('hyperframes-slideshow')) document.body.dataset.live = 'true';
					addEventListener('kody-presentation-position', (event) => {
					document.querySelector('h1').textContent = globalThis.kodyPresentationPosition.fragment === 1 ? 'Second reveal' : 'First reveal';
					try { top.document.body.dataset.escaped = 'true'; } catch {}
				});</script>`,
			},
		],
	} satisfies Parameters<typeof nativePresentationComposition>[0]
	const data = {
		sample: {
			private: '</script><script>document.body.dataset.escaped="true"</script>',
		},
	}
	let externalRequestEscaped = false
	await page.route('https://example.invalid/**', async (route) => {
		externalRequestEscaped = true
		await route.abort()
	})
	const imageData = await capturePresentationFrame({
		deck,
		slideId,
		data,
		loadAsset: (path) => readFile('packages/worker/public' + path, 'utf8'),
		browser: {
			async quickAction(action, options) {
				expect(action).toBe('screenshot')
				expect(options.cacheTTL).toBe(0)
				if (!('html' in options))
					throw new Error('Frame capture must use an inline document.')
				expect(options.html).not.toContain('Private speaker cue')
				expect(options.allowRequestPattern).toEqual([
					'^(?:about:blank|blob:|data:)',
				])
				await page.setViewportSize(options.viewport!)
				await page.setContent(options.html)
				await expect(
					page.locator(options.waitForSelector!.selector),
				).toBeAttached()
				await expect(page.locator('body')).not.toHaveAttribute('data-escaped')
				const slide = page
					.frameLocator('iframe[title="Presentation snapshot"]')
					.frameLocator('hyperframes-player iframe')
					.frameLocator('iframe[title="Custom animation"]')
				await expect(slide.locator('body')).not.toHaveAttribute('data-live')
				await expect(slide.getByRole('heading')).toHaveText('Second reveal')
				expect(externalRequestEscaped).toBe(false)
				const image = await page.screenshot()
				expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([
					1600, 900,
				])
				return new Response(new Uint8Array(image), {
					headers: { 'Content-Type': 'image/png' },
				})
			},
		},
	})

	const bundle = await build({
		entryPoints: [
			'packages/worker/start/pages/presentation-powerpoint-export.ts',
		],
		alias: { '#universal': resolve('packages/worker/universal') },
		platform: 'browser',
		format: 'iife',
		globalName: 'powerPoint',
		bundle: true,
		write: false,
	})
	await page.goto('about:blank')
	await page.addScriptTag({ content: bundle.outputFiles[0]!.text })
	const editable = presentationSlideFromLayout({
		layout: 'title',
		title: 'Editable title',
	})
	const file = await page.evaluate(
		async ({ deck, imageData, editable }) => {
			const { powerPoint } = globalThis as typeof globalThis & {
				powerPoint: typeof import('../packages/worker/start/pages/presentation-powerpoint-export.ts')
			}
			const blob = await powerPoint.exportPresentationPowerPoint(
				{ ...deck, slides: [...deck.slides, editable] },
				'Mixed presentation',
				undefined,
				async () => imageData,
			)
			return Array.from(new Uint8Array(await blob.arrayBuffer()))
		},
		{ deck, imageData, editable },
	)
	const pptx = await JSZip.loadAsync(new Uint8Array(file))
	const customXml = await pptx.file('ppt/slides/slide1.xml')!.async('string')
	const editableXml = await pptx.file('ppt/slides/slide2.xml')!.async('string')
	expect(customXml).toContain('<p:pic>')
	expect(customXml).toContain('Custom animation')
	expect(editableXml).toContain('<a:t>Editable title</a:t>')
	expect(
		await pptx.file('ppt/notesSlides/notesSlide1.xml')!.async('string'),
	).toContain('Private speaker cue')
	expect(
		Object.keys(pptx.files).filter((path) =>
			/^ppt\/media\/.+\.png$/.test(path),
		),
	).toHaveLength(1)
})
