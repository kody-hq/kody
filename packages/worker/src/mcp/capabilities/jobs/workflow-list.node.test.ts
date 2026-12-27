import { expect, test } from 'vitest'
import { z } from 'zod'
import { workflowRunListInputSchema } from './workflow-list.ts'

test('workflowRunList rejects unknown keys and suggests supported snake_case filters', () => {
	const result = workflowRunListInputSchema.safeParse({
		workflowId: 'dynwf-1',
		packageId: 'pkg-1',
		name: 'publish',
		limit: 5,
	})
	expect(result.success).toBe(false)
	if (result.success) return
	const message = z.prettifyError(result.error)
	expect(message).toContain(
		'workflowId is not a parameter; did you mean workflow_id?',
	)
	expect(message).toContain(
		'packageId is not a parameter; did you mean package_id?',
	)
	expect(message).toContain('name is not a parameter')
})
