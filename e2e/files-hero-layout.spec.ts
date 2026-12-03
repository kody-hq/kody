import { expect, test, waitForClientHydration } from './playwright-utils.ts'

type LayoutShift = PerformanceEntry & {
	value: number
	hadRecentInput: boolean
	sources: ReadonlyArray<{ node: Node | null }>
}

for (const width of [360, 390, 412]) {
	test.describe(`Files hero at ${width}px`, () => {
		test.use({
			viewport: { width, height: 850 },
			deviceScaleFactor: 3,
			hasTouch: true,
			isMobile: true,
			reducedMotion: 'no-preference',
		})

		test('keeps the card and everything below it still through a full loop', async ({
			page,
		}) => {
			test.setTimeout(60_000)
			await page.goto('/features/files')
			await waitForClientHydration(page)
			const card = page.locator('.fx-page')
			await page.evaluate(() => document.fonts.ready)
			await card.evaluate((node) => {
				// Keep the whole card and the start of the next section in view.
				window.scrollBy({
					top: node.getBoundingClientRect().top - 140,
					behavior: 'instant',
				})
			})

			const result = await card.evaluate(async (hero) => {
				const nextFrame = () =>
					new Promise<number>((resolve) => requestAnimationFrame(resolve))
				const doc = hero.querySelector('.fx-doc')!
				const blocks = Array.from(doc.querySelectorAll('.fx-block'))
				const story = hero.closest('.files')!.querySelector('.story-section')!
				const geometry = [hero, doc, ...blocks, story].map((node) => ({
					node,
					min: [Infinity, Infinity, Infinity, Infinity],
					max: [-Infinity, -Infinity, -Infinity, -Infinity],
				}))
				const texts = Array.from(doc.querySelectorAll('.fx-text-content'))
				const lineCounts = texts.map(() => new Set<number>())
				const scrollPositions = new Set<number>()
				const range = new Range()
				let shift = 0
				const countShifts = (entries: ReadonlyArray<PerformanceEntry>) => {
					for (const entry of entries as ReadonlyArray<LayoutShift>) {
						if (entry.hadRecentInput) continue
						if (
							entry.sources.some(({ node }) => {
								const element =
									node instanceof Element ? node : node?.parentElement
								return (
									element &&
									hero.contains(element) &&
									!element.closest('.fx-caret')
								)
							})
						) {
							shift += entry.value
						}
					}
				}
				const observer = new PerformanceObserver((list) =>
					countShifts(list.getEntries()),
				)
				observer.observe({ type: 'layout-shift' })
				const start = await nextFrame()
				let fading = doc.hasAttribute('data-fading')
				let resets = 0
				let lastReset = Infinity
				try {
					for (let now = start; now - start < 28_000; now = await nextFrame()) {
						for (const { node, min, max } of geometry) {
							const { x, y, width, height } = node.getBoundingClientRect()
							for (const [index, value] of [x, y, width, height].entries()) {
								min[index] = Math.min(min[index]!, value)
								max[index] = Math.max(max[index]!, value)
							}
						}
						for (const [index, text] of texts.entries()) {
							const lines = new Set<number>()
							const walker = document.createTreeWalker(
								text,
								NodeFilter.SHOW_TEXT,
							)
							while (walker.nextNode()) {
								const node = walker.currentNode
								if (node.parentElement?.closest('.fx-caret')) continue
								range.selectNodeContents(node)
								for (const rect of range.getClientRects()) {
									if (rect.width > 0) lines.add(rect.top)
								}
							}
							lineCounts[index]!.add(lines.size)
						}
						scrollPositions.add(window.scrollY)
						const nextFading = doc.hasAttribute('data-fading')
						if (fading && !nextFading) {
							resets++
							lastReset = now
						}
						fading = nextFading
						// Two resets bracket a full loop; sample through the fade back in.
						if (resets >= 2 && now - lastReset >= 350) break
					}
					countShifts(observer.takeRecords())
				} finally {
					observer.disconnect()
				}
				return {
					resets,
					geometry: geometry.map(({ node, min, max }) => ({
						name: node.getAttribute('data-kind') ?? node.className,
						delta: Math.max(...max.map((value, index) => value - min[index]!)),
					})),
					lineCounts: lineCounts.map((counts) => [...counts]),
					scrollPositions: [...scrollPositions],
					shift,
				}
			})

			expect(result.resets).toBeGreaterThanOrEqual(2)
			for (const { name, delta } of result.geometry) {
				expect(delta, `${name} should not move or resize`).toBeLessThanOrEqual(
					0.5,
				)
			}
			expect(result.lineCounts).toHaveLength(6)
			for (const counts of result.lineCounts) {
				expect(counts).toHaveLength(1)
				expect(counts[0]).toBeGreaterThan(0)
			}
			expect(result.scrollPositions).toHaveLength(1)
			// Chromium reports the label and its moving bar in the same entries.
			// Excluding only those decorations leaves the small sync-text shifts;
			// 0.005 allows for those, not a row changing height.
			expect(result.shift).toBeLessThan(0.005)
		})
	})
}
