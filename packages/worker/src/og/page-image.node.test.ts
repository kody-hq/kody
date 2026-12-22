import { assert, expect, test } from 'vitest'
import { getPublicOgPage, publicOgPages } from '#universal/og-pages.ts'
import { getOgPalette } from '#worker/og/palette.ts'
import {
	ogTitleChildren,
	renderPageOgImage,
	TITLE_MAX_LENGTH,
} from './page-image.ts'

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47] as const

function expectPngBytes(png: Uint8Array) {
	expect(png.byteLength).toBeGreaterThan(10_000)
	for (const [index, byte] of PNG_MAGIC.entries()) {
		expect(png[index]).toBe(byte)
	}
}

const render = (
	options: Partial<Parameters<typeof renderPageOgImage>[0]> = {},
) => renderPageOgImage({ page: publicOgPages.home, ...options })
const samePng = (a: Uint8Array, b: Uint8Array) =>
	Buffer.from(a).equals(Buffer.from(b))

test('existing Business shares use the audience page’s card', async () => {
	const page = getPublicOgPage('for-business')
	assert(page)
	expect(page.path).toBe('/for/business')
	expect(getPublicOgPage('business')).toEqual(page)
	expectPngBytes(await render({ page }))
})

test('renderPageOgImage renders each theme differently', async () => {
	const light = await render({ theme: 'light' })
	const dark = await render({ theme: 'dark' })
	expectPngBytes(light)
	expectPngBytes(dark)

	// Valid PNG bytes alone would pass even if `theme` were ignored entirely,
	// which is the regression worth catching: the palette, the pattern tint, and
	// the halo all switch on it, so the two encodings cannot coincide.
	expect(samePng(light, dark)).toBe(false)
})

function collectTitleText(node: unknown): string {
	if (typeof node === 'string') return node
	if (Array.isArray(node)) return node.map(collectTitleText).join('')
	if (node && typeof node === 'object' && 'props' in node) {
		const props = node.props
		if (props && typeof props === 'object' && 'children' in props) {
			return collectTitleText(props.children)
		}
	}
	return ''
}

test('emphasized H1 runs preserve spaces at word boundaries', () => {
	const accent = getOgPalette('dark').primaryText
	const titleChildren = (text: string) =>
		ogTitleChildren({ text, maxLength: TITLE_MAX_LENGTH, accent }).children
	const cases = [
		['Don\u2019t **start over**', 'Don\u2019t\u00A0start over'],
		[
			'**Switch** agents. **Keep** the work.',
			'Switch\u00A0agents.\u00A0Keep\u00A0the work.',
		],
		['**Switch **agents', 'Switch\u00A0agents'],
	]
	expect(cases.map(([text]) => collectTitleText(titleChildren(text!)))).toEqual(
		cases.map(([, expected]) => expected),
	)
})
