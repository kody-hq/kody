import { expect, test } from 'vitest'
import {
	tinyPngBytes,
	tinyWebpBytes,
} from '#worker/test-support/images-binding.ts'
import {
	buildPackageReadmeAssetHeaders,
	sniffPackageReadmeImageContentType,
} from './package-readme-asset.ts'
import { packageReadmeImageMaxBytes } from '#universal/package-readme-images.ts'

const tinyGifBytes = Uint8Array.from([
	0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
])
const tinyJpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
const svgBytes = new TextEncoder().encode(
	'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
)

test('accepts non-rendering Inkscape RDF metadata in a README image', () => {
	const bytes = new TextEncoder().encode(
		'<svg xmlns="http://www.w3.org/2000/svg" xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:cc="http://creativecommons.org/ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><rdf:RDF><cc:Work rdf:about=""><dc:title>Diagram</dc:title></cc:Work></rdf:RDF></metadata><path d="M0 0h1"/></svg>',
	)
	expect(sniffPackageReadmeImageContentType(bytes, 'diagram.svg')).toBe(
		'image/svg+xml',
	)
})

test('rejects README SVGs over the parser complexity budget', () => {
	const bytes = new TextEncoder().encode(
		`<svg xmlns="http://www.w3.org/2000/svg">${'<path/>'.repeat(2048)}</svg>`,
	)
	expect(sniffPackageReadmeImageContentType(bytes, 'diagram.svg')).toBeNull()
})

test.each([
	'<foreignObject><input xmlns="http://www.w3.org/1999/xhtml"/></foreignObject>',
	'<a href="https://example.test/"><text>Link</text></a>',
	'<path onload="run()"/>',
	'<x:script xmlns:x="http://www.w3.org/2000/svg"/>',
	'<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/>',
	'<metadata><input xmlns="http://www.w3.org/1999/xhtml"/></metadata>',
	'<metadata><foreignObject/></metadata>',
	'<metadata><script/></metadata>',
	'<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" onload="run()"/></metadata>',
	'<metadata><path id="renderable" d="M0 0h1"/></metadata><use href="#renderable"/>',
])('rejects active SVG markup: %s', (markup) => {
	expect(
		sniffPackageReadmeImageContentType(
			new TextEncoder().encode(
				`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`,
			),
			'image.svg',
		),
	).toBeNull()
})

test('accepts an Inkscape named view without allowing renderable children', () => {
	const encode = (children: string) =>
		new TextEncoder().encode(
			`<svg xmlns="http://www.w3.org/2000/svg" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"><sodipodi:namedview inkscape:zoom="1">${children}</sodipodi:namedview><path d="M0 0h1"/></svg>`,
		)
	expect(
		sniffPackageReadmeImageContentType(
			encode('<inkscape:page/>'),
			'diagram.svg',
		),
	).toBe('image/svg+xml')
	expect(
		sniffPackageReadmeImageContentType(encode('<script/>'), 'diagram.svg'),
	).toBeNull()
})

test('package README image sniffing requires matching magic bytes and size', () => {
	expect(
		sniffPackageReadmeImageContentType(tinyPngBytes, 'docs/poster.png'),
	).toBe('image/png')
	expect(sniffPackageReadmeImageContentType(tinyJpegBytes, 'shot.jpg')).toBe(
		'image/jpeg',
	)
	expect(sniffPackageReadmeImageContentType(tinyWebpBytes, 'icon.webp')).toBe(
		'image/webp',
	)
	expect(sniffPackageReadmeImageContentType(tinyGifBytes, 'spin.gif')).toBe(
		'image/gif',
	)
	expect(sniffPackageReadmeImageContentType(svgBytes, 'diagram.svg')).toBe(
		'image/svg+xml',
	)
	expect(
		sniffPackageReadmeImageContentType(tinyPngBytes, 'docs/poster.jpg'),
	).toBe(null)
	expect(
		sniffPackageReadmeImageContentType(
			new TextEncoder().encode('console.log(1)'),
			'docs/poster.png',
		),
	).toBe(null)
	expect(
		sniffPackageReadmeImageContentType(
			new TextEncoder().encode('<svg><script>alert(1)</script></svg>'),
			'evil.svg',
		),
	).toBe(null)
	expect(
		sniffPackageReadmeImageContentType(new Uint8Array(0), 'empty.png'),
	).toBe(null)
	expect(
		sniffPackageReadmeImageContentType(
			new Uint8Array(packageReadmeImageMaxBytes + 1),
			'huge.png',
		),
	).toBe(null)

	const headers = buildPackageReadmeAssetHeaders({
		contentType: 'image/svg+xml',
		byteLength: svgBytes.byteLength,
		etag: '"abc:diagram.svg:1"',
		cacheControl: 'public, max-age=3600',
	})
	expect(headers['Content-Security-Policy']).toBe("default-src 'none'; sandbox")
	expect(headers['Cross-Origin-Resource-Policy']).toBe('same-origin')
	expect(headers['X-Content-Type-Options']).toBe('nosniff')
})
