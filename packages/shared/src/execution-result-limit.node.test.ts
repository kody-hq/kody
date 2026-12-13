import { expect, test } from 'vitest'
import {
	defaultExecutionResponseLimitBytes,
	limitExecutionContextRunResult,
	limitExecutionResultValue,
} from './execution-result-limit.ts'

test('JSON display uses pretty text only when its UTF-8 bytes fit', () => {
	const value = { label: 'é' }
	const compactText = JSON.stringify(value)
	const prettyText = JSON.stringify(value, null, 2)
	const compactBytes = new TextEncoder().encode(compactText).byteLength
	const prettyBytes = new TextEncoder().encode(prettyText).byteLength

	expect(limitExecutionResultValue(value, prettyBytes)).toEqual({
		value,
		displayText: prettyText,
		returnedBytes: compactBytes,
		truncated: false,
	})
	expect(limitExecutionResultValue(value, prettyBytes - 1)).toEqual({
		value,
		displayText: compactText,
		returnedBytes: compactBytes,
		truncated: false,
	})
	expect(limitExecutionResultValue(value, compactBytes - 1)).toMatchObject({
		value: { truncated: true, type: 'object' },
		returnedBytes: compactBytes,
		truncated: true,
	})
})

test('execution-context JSON compaction changes only the generated display block', () => {
	const value = { rows: [{ id: 'one', label: 'é' }] }
	const compactText = JSON.stringify(value)
	const prettyText = JSON.stringify(value, null, 2)
	const returnedBytes = new TextEncoder().encode(compactText).byteLength
	const displayBlock = { type: 'text', text: prettyText }
	const otherBlock = { type: 'text', text: 'another block' }
	const result = {
		isError: false,
		content: [displayBlock, otherBlock],
		structuredContent: { result: value, returnedBytes, logs: ['fetched'] },
	}

	const bounded = limitExecutionContextRunResult(result, returnedBytes)
	expect(bounded.content).toEqual([
		{ ...displayBlock, text: compactText },
		otherBlock,
	])
	expect(bounded.structuredContent).toBe(result.structuredContent)
	expect(result.content[0]).toEqual(displayBlock)

	const custom = {
		...result,
		content: [{ type: 'text', text: `Custom output: ${prettyText}` }],
	}
	expect(limitExecutionContextRunResult(custom, returnedBytes)).toBe(custom)
})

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
