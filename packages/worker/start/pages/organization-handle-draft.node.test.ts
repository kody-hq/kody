import { expect, test } from 'vitest'
import { organizationHandleFeedback } from './organization-handle-draft.ts'

test('editing a rejected organization handle removes its taken error even when retyped', () => {
	const submitted = { slug: 'taken-name' }
	const failure = {
		variables: { handle: submitted },
		error: new Error('That handle is taken.'),
	}
	expect(organizationHandleFeedback(submitted, failure).error).toBe(
		'That handle is taken.',
	)
	const next = { slug: 'new-name' }
	expect(organizationHandleFeedback(next, failure).error).toBeUndefined()
	const retyped = { slug: 'taken-name' }
	expect(organizationHandleFeedback(retyped, failure).error).toBeUndefined()
})

test('a late restore offer belongs only to the submitted organization handle', async () => {
	const submitted = { slug: 'old-team' }
	const pending = Promise.resolve({
		variables: { handle: submitted },
		data: {
			ok: false as const,
			error: 'Restore your previous organization.',
			restorableSlug: 'old-team',
		},
		error: null,
	})
	const edited = { slug: 'new-team' }
	const result = await pending
	expect(organizationHandleFeedback(submitted, result).restorableSlug).toBe(
		'old-team',
	)
	const feedback = organizationHandleFeedback(edited, result)
	expect(feedback.restorableSlug).toBeUndefined()
	expect(feedback.error).toBeUndefined()
})

test('initial URL feedback yields to a new submission for that handle', () => {
	const initial = {
		slug: 'old-team',
		error: 'Previous conflict',
		restorableSlug: 'old-team',
	}
	const feedback = organizationHandleFeedback(initial, { error: null })
	expect(feedback.error).toBe('Previous conflict')
	expect(feedback.restorableSlug).toBe('old-team')
	const retry = organizationHandleFeedback(initial, {
		variables: { handle: initial },
		error: new Error('Unable to create the organization.'),
	})
	expect(retry.error).toBe('Unable to create the organization.')
	expect(retry.restorableSlug).toBeNull()
})
