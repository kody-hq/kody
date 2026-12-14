import { expect, test } from 'vitest'
import { grantPatchSchema } from './capabilities.ts'

test('executionContextUpdate rejects the removed grant.credentials field', () => {
	const result = grantPatchSchema.safeParse({ credentials: { mode: 'none' } })
	expect(result.success).toBe(false)
	expect(result.error?.issues.map((issue) => issue.message).join('\n')).toMatch(
		/grant\.credentials was removed/,
	)
})

test('executionContextUpdate accepts egress changes and clearing the timeout override', () => {
	for (const patch of [
		{ egress: { mode: 'public' } },
		{ limits: { timeoutMs: null } },
	]) {
		expect(grantPatchSchema.parse(patch)).toEqual(patch)
	}
})
