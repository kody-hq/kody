import { expect, test } from 'vitest'
import {
	defaultExecutionResponseLimitBytes,
	limitExecutionContextRunResult,
	limitExecutionResultValue,
} from './execution-result-limit.ts'

test('limitExecutionContextRunResult truncates oversized object results like cloud execute', () => {
	const bigList = Array.from({ length: 40_000 }, (_, i) => ({
		id: i,
		title: `item-${i}-padding-to-exceed-one-megabyte-easily`,
	}))
	const expected = limitExecutionResultValue(
		bigList,
		defaultExecutionResponseLimitBytes,
	)
	expect(expected.truncated).toBe(true)

	const bounded = limitExecutionContextRunResult({
		isError: false,
		content: [{ type: 'text', text: JSON.stringify(bigList) }],
		structuredContent: { result: bigList, logs: ['fetched'] } as Record<
			string,
			unknown
		>,
	})

	expect(bounded.isError).toBe(false)
	expect(bounded.structuredContent?.truncated).toBe(true)
	expect(bounded.structuredContent?.returnedBytes).toBe(expected.returnedBytes)
	expect(bounded.structuredContent?.note).toBe(
		expected.truncated ? expected.note : undefined,
	)
	expect(bounded.structuredContent?.result).toEqual({
		truncated: true,
		type: 'array',
	})
	expect(bounded.structuredContent?.logs).toEqual(['fetched'])
	expect((bounded.content[0] as { text: string }).text).toContain(
		'--- TRUNCATED ---',
	)
})

test('limitExecutionContextRunResult truncates oversized strings to responseLimit', () => {
	const bigText = 'a'.repeat(1_500_000)
	const bounded = limitExecutionContextRunResult(
		{
			isError: false,
			content: [{ type: 'text', text: bigText }],
			structuredContent: { result: bigText } as Record<string, unknown>,
		},
		1024,
	)

	expect(bounded.isError).toBe(false)
	expect(bounded.structuredContent?.truncated).toBe(true)
	expect(bounded.structuredContent?.returnedBytes).toBe(1_500_000)
	expect(bounded.structuredContent?.result).toBe('a'.repeat(1024))
})

test('limitExecutionContextRunResult leaves under-limit and error results unchanged', () => {
	const ok = {
		isError: false,
		content: [{ type: 'text', text: '{"ok":true}' }],
		structuredContent: { result: { ok: true } },
	}
	expect(limitExecutionContextRunResult(ok)).toBe(ok)

	const err = {
		isError: true,
		content: [{ type: 'text', text: 'boom' }],
		structuredContent: { result: 'x'.repeat(200_000), error: 'boom' },
	}
	expect(limitExecutionContextRunResult(err)).toBe(err)
})
