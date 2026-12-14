import { expect, test } from 'vitest'
import {
	errorCauseChainIncludes,
	formatErrorCauseChain,
	getErrorMessage,
} from './error-message.ts'

test('getErrorMessage preserves messages from plain binding errors', () => {
	expect(
		getErrorMessage({
			name: 'ArtifactsError',
			code: 'INTERNAL_ERROR',
			message: 'An unexpected internal error occurred.',
		}),
	).toBe('An unexpected internal error occurred.')
})

test('cause chains are traversed without looping on cycles', () => {
	const root = new Error('root cause')
	const wrapped = new Error('wrapper', { cause: root })
	expect(formatErrorCauseChain(wrapped)).toMatch(/wrapper.*root cause/)
	expect(
		errorCauseChainIncludes(wrapped, (message) => message === 'root cause'),
	).toBe(true)

	const cyclic = new Error('cyclic')
	cyclic.cause = cyclic
	expect(formatErrorCauseChain(cyclic)).toBe('cyclic')
})

test('getErrorMessage never returns a blank message', () => {
	const esbuildShaped = Object.assign(new Error(''), {
		errors: [{ text: 'Unexpected "\\x00"' }, { text: '' }],
	})
	expect(getErrorMessage(esbuildShaped)).toBe('Unexpected "\\x00"')
	expect(
		getErrorMessage(new Error('  ', { cause: new Error('inner failure') })),
	).toBe('inner failure')
	expect(getErrorMessage(new TypeError(''))).toContain('TypeError')
	const cyclic = new Error('')
	cyclic.cause = cyclic
	for (const error of ['  ', { message: '' }, cyclic]) {
		expect(getErrorMessage(error).trim()).not.toBe('')
	}
	expect(formatErrorCauseChain(new Error('', { cause: new Error('x') }))).toBe(
		'x',
	)
})

test('getErrorMessage escapes NUL characters that truncate transports', () => {
	expect(getErrorMessage(new Error('Unexpected "\0" here'))).toBe(
		'Unexpected "\\0" here',
	)
})
