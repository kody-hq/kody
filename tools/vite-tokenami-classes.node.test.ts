import { css } from '@tokenami/css'
import { build } from 'vite'
import { expect, test } from 'vitest'
import { tokenamiClasses } from './vite-tokenami-classes.ts'

async function bundle(source: string, ssr = false) {
	const entry = '/packages/worker/start/tokenami-fixture.tsx'
	const result = await build({
		configFile: false,
		logLevel: 'silent',
		plugins: [
			{
				name: 'fixture',
				resolveId: (id) => (id === entry ? id : null),
				load: (id) => (id === entry ? source : null),
			},
			tokenamiClasses(),
		],
		build: {
			ssr,
			write: false,
			minify: false,
			rolldownOptions: {
				input: entry,
				external: ['@tokenami/css', 'other'],
				preserveEntrySignatures: 'strict',
			},
		},
	})
	if (Array.isArray(result) || !('output' in result))
		throw new Error('Expected one bundle')
	return result.output[0].code
}

test.each([true, false])(
	'static classes match Tokenami without retaining JS style declarations (ssr %s)',
	async (ssr) => {
		const code = await bundle(
			`
		import { css } from '@tokenami/css'
		export const title = 'Hello 👋'
		const [icon] = css.compose({ '--opacity': 0.75 })()
		export const [link] = css.compose({ '--color': 'red', '--hover_color': 'green' })()
		export { icon }
	`,
			ssr,
		)
		const [icon] = css.compose({ '--opacity': 0.75 })()
		const [link] = css.compose({ '--color': 'red', '--hover_color': 'green' })()
		expect(code).toContain(icon)
		expect(code).toContain(link)
		expect(code).not.toContain('compose')
		expect(code).not.toContain('--hover_color')
		expect(code).not.toContain('--opacity')
	},
)

test('preserves runtime metadata, callbacks, overrides and nonliteral inputs', async () => {
	const code = await bundle(`
		import { css } from '@tokenami/css'
		export const [a, style] = css.compose({ '--top': '1px' })()
		export const [b] = css.compose({ '--bottom': window.value })()
		export const [c] = css.compose({ '--left': '3px' })({ className: 'extra' })
		export const [d] = css.compose({ includes: [window.base], '--right': '4px' })()
		export const [e] = css.compose({ variants: { active: { true: { '--display': 'grid' } } } })({ active: true })
		export function local(css) { const [f] = css.compose({ '--width': '5px' })(); return f }
	`)
	for (const key of ['top', 'bottom', 'left', 'right', 'display', 'width']) {
		expect(code).toContain('--' + key)
	}
})

test('ignores a similarly named API from another package', async () => {
	const code = await bundle(`
		import { css } from 'other'
		export const [name] = css.compose({ '--color': 'red' })()
	`)
	expect(code).toContain('css.compose')
})
