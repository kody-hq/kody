import { expect, test } from 'vitest'
import { build } from 'esbuild'
import { resolve } from 'node:path'

// Exercise the production Redact aliases and release asset base in isolation.
// The node-unit project uses React by default.
async function renderActualIntro(publicBase: string) {
	const root = resolve(import.meta.dirname, '../../../..')
	const result = await build({
		stdin: {
			resolveDir: root,
			contents: `
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { WalkthroughHostIntro } from './packages/worker/start/pages/walkthrough-host-intro.tsx'
import { pickWalkthroughHosts } from './packages/worker/universal/walkthrough-hosts.ts'
const hosts = pickWalkthroughHosts(() => 0)
export const selected = ['coding', 'invoke', 'notify'].map(slot => hosts[slot])
export const rendered = ['sentence', 'picker'].map(variant => renderToString(
 createElement(WalkthroughHostIntro, { hosts, variant, onHostsChange() {} })
))
`,
		},
		banner: {
			js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(resolve(root, 'package.json'))});`,
		},
		bundle: true,
		write: false,
		platform: 'node',
		format: 'esm',
		define: { 'import.meta.env.BASE_URL': JSON.stringify(publicBase) },
		jsx: 'automatic',
		alias: {
			'#universal': resolve(root, 'packages/worker/universal'),
			react: '@tanstack/redact',
			'react-dom/server': '@tanstack/redact/server',
		},
	})
	const url = `data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.text).toString('base64')}`
	return (await import(/* @vite-ignore */ url)) as {
		rendered: Array<string>
		selected: Array<{ id: string; label: string; icon: string }>
	}
}

test('production Redact SSR keeps selects native and loads marks from the release assets', async () => {
	const base = `/__start/${'d'.repeat(40)}/`
	const { rendered, selected } = await renderActualIntro(base)
	for (const html of rendered) {
		const selects = [
			...html.matchAll(/<select\b[^>]*>[\s\S]*?<\/select>/g),
		].map((match) => match[0])
		expect(selects).toHaveLength(3)
		for (const [index, select] of selects.entries()) {
			// Older Safari parses only native option content inside a select.
			// Extra button/span/style nodes are discarded before hydration.
			expect(select).not.toMatch(/<(?:button|span|style|img)\b/i)
			const children = select.replace(/^<select\b[^>]*>|<\/select>$/g, '')
			expect(children).toMatch(/^(?:<option\b[^>]*>[^<]*<\/option>)+$/)
			expect(select).not.toContain('--chip-icon:')
			expect(select).toContain(selected[index]!.label)
			const selectedOption = [...select.matchAll(/<option\b[^>]*>/g)].find(
				(match) => match[0].includes(`value="${selected[index]!.id}"`),
			)?.[0]
			expect(selectedOption).toMatch(/\bselected(?:=|\s|>)/)
		}
		const marks = html.match(/<span\b[^>]*walkthrough-host-mark[^>]*>/g) ?? []
		expect(marks).toHaveLength(3)
		for (const [index, mark] of marks.entries()) {
			expect(mark).toContain('--mask-image:var(--chip-icon)')
			expect(mark).toContain(`${base}images/icons/${selected[index]!.icon}.svg`)
		}
	}
})
