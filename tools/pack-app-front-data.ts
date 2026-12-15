import { pathToFileURL } from 'node:url'
import { brotliCompressSync } from 'node:zlib'
import type { Plugin } from 'esbuild'
import { disposableEmailDomainList } from '../packages/worker/src/identity/disposable-email-domains.ts'

function renderPackedData(data: unknown) {
	const packed = brotliCompressSync(JSON.stringify(data)).toString('base64')
	return `import { brotliDecompressSync } from 'node:zlib';
const data = JSON.parse(brotliDecompressSync(Uint8Array.fromBase64(${JSON.stringify(packed)})).toString('utf8'));
`
}

export function renderPackedDisposableEmailDomains() {
	return (
		renderPackedData(disposableEmailDomainList) +
		'export const disposableEmailDomainList = data;\n'
	)
}

export const packFrontPublicSuffixData: Plugin = {
	name: 'pack-front-public-suffix-data',
	setup(build) {
		build.onLoad(
			{ filter: /[/\\]tldts[/\\]dist[/\\]es6[/\\]src[/\\]data[/\\]trie\.js$/ },
			async ({ path }) => {
				const trie = (await import(pathToFileURL(path).href)) as Record<
					string,
					unknown
				>
				const data: Record<string, unknown> = {}
				const exports = Object.entries(trie).map(([name, value]) => {
					const source = `data.${name}`
					let initializer = source
					if (value instanceof Uint8Array || value instanceof Uint16Array) {
						data[name] = Array.from(value)
						const type =
							value instanceof Uint8Array ? 'Uint8Array' : 'Uint16Array'
						initializer = `${type}.from(${source})`
					} else if (typeof value === 'number' || typeof value === 'string') {
						data[name] = value
					} else {
						throw new Error(`Unsupported public suffix trie export: ${name}`)
					}
					return `export const ${name} = ${initializer};`
				})
				return { contents: renderPackedData(data) + exports.join('\n') }
			},
		)
	},
}
