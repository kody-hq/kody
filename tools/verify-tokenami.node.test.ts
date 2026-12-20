import { expect, test } from 'vitest'
import { verifyTokenami } from './verify-tokenami.ts'

const shared = `
@layer tkb { :root {
  --color_primary: var(--color-primary);
  --space_sm: var(--spacing-sm);
} }
@layer tk { .t29a { color: var(--color); } }
@keyframes inline-spinner-spin { to { transform: rotate(360deg); } }
`

const marketing =
	'@layer tk{.t-abc{---business-green:#165}}@layer tkc{.tx-abc{color:green}}'

test('the shared sheet can contain utility classes and the marketing sheet can contain compositions', () => {
	expect(() => verifyTokenami(shared)).not.toThrow()
	expect(() => verifyTokenami(marketing, true)).not.toThrow()
})

test('a compiler error overlay fails even when the CLI exits successfully', () => {
	expect(() =>
		verifyTokenami(
			'body:before {content:"Error generating stylesheet: bad token"}',
		),
	).toThrow('bad token')
})

test.each(['--color-primary', '--spacing-sm'])(
	'the shared theme refers to the public %s variable',
	(key) => {
		const missing = shared.replace(key, key.replace('--', '--_'))
		expect(() => verifyTokenami(missing)).toThrow(
			'Incomplete Tokenami stylesheet',
		)
	},
)

test.each(['.t52a', '.t52a:hover', '.t-abc, .t52a'])(
	'rejects a route-local utility in %s',
	(selector) => {
		const sheet = marketing.replace('.t-abc', selector)
		expect(() => verifyTokenami(sheet, true)).toThrow('Keep css() utilities')
	},
)
