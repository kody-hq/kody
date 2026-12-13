import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import {
	kodyLogoAspectRatio,
	kodyLogoOutlinedSvgMarkup,
	kodyLogoSvgMarkup,
	kodyLogoViewBox,
	kodyWordmarkPathD,
} from './kody-logo.ts'
import {
	kodyBrandAssets,
	kodyMarkSvgMarkup,
	kodyMarkOutlinedSvgMarkup,
	kodyMarkOutlinedRingPathD,
	kodyMarkPathD,
} from './kody-mark-path.ts'

const publicDir = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'../../public',
)

function readPublic(assetPath: string) {
	return readFileSync(path.join(publicDir, assetPath))
}

test('published solid and outlined logos use the same artwork as their standalone marks', () => {
	const solid = readPublic(kodyBrandAssets.logoSvgWhite).toString('utf8')
	const outlined = readPublic(kodyBrandAssets.logoSvgOutlined).toString('utf8')
	expect(solid).toBe(kodyLogoSvgMarkup('#ffffff'))
	expect(outlined).toBe(kodyLogoOutlinedSvgMarkup('#000000'))
	expect(readPublic(kodyBrandAssets.svgWhite).toString('utf8')).toBe(
		kodyMarkSvgMarkup('#ffffff'),
	)
	const mark = readPublic(kodyBrandAssets.svgOutlined).toString('utf8')
	expect(mark).toBe(kodyMarkOutlinedSvgMarkup('#000000'))
	expect(mark.match(/<path /g)).toHaveLength(4)
	expect(mark).toContain('fill-rule="evenodd"')
	expect(mark).not.toMatch(/clipPath|stroke[=-]/)
	expect(solid).toContain(`viewBox="${kodyLogoViewBox}"`)
	expect(solid).toContain(kodyMarkPathD)
	expect(solid).toContain(kodyWordmarkPathD)
	expect(solid).not.toContain('<text')
	expect(solid.match(/fill="#ffffff"/g)).toHaveLength(2)

	expect(outlined).not.toContain('clipPath')
	expect(outlined).toContain(kodyMarkOutlinedRingPathD)
	expect(outlined).toContain(kodyWordmarkPathD)
	expect(outlined).toContain('fill-rule="evenodd"')
	expect(outlined).not.toContain('stroke=')
})

test('logo PNGs are 2048px wide at the logo aspect ratio', () => {
	for (const assetPath of [
		kodyBrandAssets.logoPngWhite,
		kodyBrandAssets.logoPngOutlined,
	]) {
		const png = readPublic(assetPath)
		const width = png.readUInt32BE(16)
		const height = png.readUInt32BE(20)
		expect(width).toBe(2048)
		expect(height).toBe(Math.round(2048 / kodyLogoAspectRatio))
	}
})
