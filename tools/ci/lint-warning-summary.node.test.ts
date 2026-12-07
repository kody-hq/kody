import { expect, test } from 'vitest'
import { lintWarningSummary } from './lint-warning-summary.ts'

test('lint warnings are counted per rule, most frequent first', () => {
	const summary = lintWarningSummary(
		[
			'src/a.ts:1:2: Cannot access refs during render [Warning/react(refs)]',
			'src/b.ts:3:4: Identifier `x` is imported but never used. [Warning/eslint(no-unused-vars)]',
			'src/c.ts:5:6: Identifier `y` is imported but never used. [Warning/eslint(no-unused-vars)]',
			'',
			'3 problems',
		].join('\n'),
	)
	expect(summary).toContain('### oxlint: 3 findings')
	expect(summary.indexOf('no-unused-vars')).toBeLessThan(
		summary.indexOf('react(refs)'),
	)
	expect(summary).toContain(
		'| Warning `eslint(no-unused-vars)` | 2 | `src/b.ts:3:4` |',
	)
	expect(summary).toContain('| Warning `react(refs)` | 1 | `src/a.ts:1:2` |')
})

test('diagnostics without a rule code are counted', () => {
	const summary = lintWarningSummary(
		'src/a.ts:1:2: Unexpected token [Error]\n1 problem\n',
	)
	expect(summary).toContain('### oxlint: 1 finding')
	expect(summary).toContain('| Error (no rule) | 1 | `src/a.ts:1:2` |')
})

test('a clean lint run says so', () => {
	expect(lintWarningSummary('0 problems\n')).toContain('No lint findings.')
})
