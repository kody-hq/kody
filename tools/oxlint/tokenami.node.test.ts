import { RuleTester } from 'oxlint/plugins-dev'
import { expect, test } from 'vitest'
import plugin from './local-plugin.js'

const filename = '/repo/packages/worker/start/components/example.tsx'

function testRule(
	name: keyof typeof plugin.rules,
	cases: RuleTester.TestCases,
) {
	const rule = plugin.rules[name] as Parameters<RuleTester['run']>[1]
	function check(code: string, sample: RuleTester.TestCases) {
		const verdict = sample.valid.length ? 'accepts' : 'rejects'
		test(`${name} ${verdict} ${code}`, () => {
			expect(() => new RuleTester().run(name, rule, sample)).not.toThrow()
		})
	}
	for (const input of cases.valid) {
		const sample = typeof input === 'string' ? { filename, code: input } : input
		check(sample.code, { valid: [sample], invalid: [] })
	}
	for (const sample of cases.invalid) {
		check(sample.code, { valid: [], invalid: [{ filename, ...sample }] })
	}
}

testRule('prefer-spacing-tokens', {
	valid: [
		"const x = <div {...css({ '--padding': spacing.md, '--mobile_gap': 4 })} />",
		"const x = { '--margin-inline': -3, '--row-gap': 'var(--space_sm)', '--padding': '1px 2px' } as const",
		"const x = css.compose({ '--gap': 3, variants: { size: { sm: { '--padding': spacing.xs } } } })",
		"shift({ padding: 8 }); useVirtualizer({ gap: 12 }); const data = { gap: 16, '---item_gap': '8px' }",
		{
			filename: '/repo/packages/worker/start/example.test.tsx',
			code: "const x = { '--gap': '10px' }",
		},
	],
	invalid: [
		{
			code: "const x = <div {...css({ '--padding': '12px' })} />",
			errors: [
				{
					messageId: 'useToken',
					data: { property: '--padding', value: '12px' },
				},
			],
		},
		{
			code: "const x = { '--mobile_hover_margin-inline-start': '-.5rem' } as const",
			errors: [{ messageId: 'useToken' }],
		},
		{
			code: "const x = <div style={{ '--{& > [data_row]}_column-gap': '1em' }} />",
			errors: [{ messageId: 'useToken' }],
		},
		{
			code: "const x = css.compose({ '--gap': '4px', variants: { size: { sm: { '--padding-block': `${spacing.sm} 6px` } } } })",
			errors: [{ messageId: 'useToken' }, { messageId: 'useToken' }],
		},
		{
			filename: '/repo/packages/worker/client/example.tsx',
			code: "const x = css({ '--row-gap': compact ? spacing.xs : '8px' })",
			errors: [{ messageId: 'useToken' }],
		},
		{
			code: 'const x = <div style={{ paddingTop: 8 }} />',
			errors: [{ messageId: 'useToken' }],
		},
	],
})

testRule('no-raw-button-style', {
	valid: [
		"const x = { '--cursor': 'pointer', '--{&::after}_border-radius': radius.full } as const",
		"const x = { '--cursor': 'pointer', '--border-radius': radius.sm } as const",
		"const x = css({ '--cursor': 'pointer' }, { '--cursor': 'auto', '--border-radius': radius.full })",
	],
	invalid: [
		{
			code: "const x = { '--cursor': 'pointer', '--border-radius': radius.full } as const",
			errors: [{ messageId: 'pillRadius' }],
		},
		{
			code: "const x = css.compose({ variants: { size: { sm: { '--mobile_border-radius': '999px', '--mobile_cursor': 'pointer' } } } })",
			errors: [{ messageId: 'pillRadius' }],
		},
		{
			code: "const x = css.compose({ '--cursor': 'pointer', variants: { shape: { full: { '--border-radius': radius.full } } } })",
			errors: [{ messageId: 'pillRadius' }],
		},
		{
			code: "const x = css({ '--border-radius': 'var(--radius_full)' }, { '--cursor': 'pointer' })",
			errors: [{ messageId: 'pillRadius' }],
		},
		{
			code: "const box = { '--border-radius': radius.full } as const; const base = css(box);\nconst x = css.compose({ includes: [base], '--cursor': 'pointer' })",
			errors: [{ messageId: 'pillRadius', line: 2 }],
		},
	],
})

testRule('no-raw-button-style', {
	valid: [
		'const x = <Button {...css(getButtonCss())} />',
		'const shared = getButtonCss(); function render(shared) { return <a {...css(shared)} /> }',
		"const x = <a onClick={() => getButtonCss()} {...css({ '--color': colors.text })} />",
		{
			filename: '/repo/packages/worker/start/components/button.tsx',
			code: 'const x = <button {...css(getButtonCss())} />',
		},
	],
	invalid: [
		{
			code: 'const x = <button {...css(getButtonCss(), style)} />',
			errors: [{ messageId: 'useButton' }],
		},
		{
			code: "const x = <SiteLink style={{ ...getButtonCss(), '--color': colors.text }} />",
			errors: [{ messageId: 'useButton' }],
		},
		{
			code: 'const x = <a style={css(base, getButtonCss()).style} />',
			errors: [{ messageId: 'useButton' }],
		},
		{
			code: 'const x = <a {...css(base, active && getButtonCss())} />',
			errors: [{ messageId: 'useButton' }],
		},
		{
			code: 'const shared = getButtonCss(); const x = <a {...css(shared)} />',
			errors: [{ messageId: 'useButton' }],
		},
	],
})

testRule('no-rounded-accent-edge', {
	valid: [
		"const x = { '--border-radius': '0 8px 8px 0', '--border-left': '3px solid red' }",
		"const x = { '--border-radius': radius.md, '--{& > a}_border-bottom': '4px solid' }",
		"const x = { '--border-radius': radius.md, '--border-left-width': '3px', '--mobile_border-left-color': colors.text }",
		"const x = css(cardCss, { '--border-radius': 0, '--border-left': '3px solid red' })",
		"const base = { '--border-radius': radius.md }; function render(base) { return css(base, { '--border-left': '3px solid' }) }",
		"const x = css.compose({ includes: [css(cardCss)], '--border-radius': 0, '--border-left': '3px solid red' })",
		{
			filename: '/repo/packages/worker/universal/styles/style-primitives.ts',
			code: "const x = { '--border-radius': radius.md, '--border-right': '3px solid red' }",
		},
	],
	invalid: [
		{
			code: "const x = { '--border-radius': radius.md, '--border-left': '3px solid red' } as const",
			errors: [{ messageId: 'useAccentEdge' }],
		},
		{
			code: "const x = css({ '--mobile_border-start-start-radius': radius.md, '--mobile_border-inline-start-width': '2px', '--mobile_border-inline-start-color': colors.text })",
			errors: [{ messageId: 'useAccentEdge' }],
		},
		{
			code: "const base = { '--border-radius': radius.md } as const; const x = { ...base, '--border-inline-end': `3px solid ${colors.text}` }",
			errors: [{ messageId: 'useAccentEdge' }],
		},
		{
			code: "const x = css(getCardCss(), { '--border-block-start': 'thick solid red' } as const)",
			errors: [{ messageId: 'useAccentEdge' }],
		},
		{
			code: "const x = css.compose({ '--border-radius': radius.md, variants: { tone: { warning: { '--border-left': '3px solid red' } } } })",
			errors: [{ messageId: 'useAccentEdge' }],
		},
		{
			code: "const base = css(getCardCss()); const x = css.compose({ includes: [base], variants: { tone: { warning: { '--border-left': '3px solid red' } } } })",
			errors: [{ messageId: 'useAccentEdge' }],
		},
	],
})

testRule('static-tokenami-base', {
	valid: [
		"css.compose({ '--opacity': 0.5, '--margin': -1, '--color': 'var(--color_text)', '--before_content': `none` } as const)",
		'css.compose({ includes: [card, css(base)], variants: { size: { lg: largeStyle } } })',
		'css.compose({ includes, variants })',
		"css({ '--width': width }, override)",
		'other.compose({ ...base })',
	],
	invalid: [
		{ code: 'css.compose(styles)', errors: [{ messageId: 'staticBase' }] },
		{
			code: "css.compose({ ...base, '--display': 'flex' })",
			errors: [{ messageId: 'staticBase' }],
		},
		{
			code: "css.compose({ '--color': colors.text })",
			errors: [{ messageId: 'staticBase' }],
		},
		{
			code: "css.compose({ '--width': `${size}px` })",
			errors: [{ messageId: 'staticBase' }],
		},
		{
			code: "css.compose({ ['--gap']: 2 })",
			errors: [{ messageId: 'staticBase' }],
		},
	],
})
