import { notFound, redirect } from '@tanstack/react-router'
import { expect, test, vi } from 'vitest'
import { PermissionDeniedError } from '#universal/permission-denied.ts'
import { readWorkspaceLibrary } from './workspace-library-data.ts'

const unavailable = async () => {
	throw new Error('Temporary outage')
}

test('a failed inventory still lets Home check the agent and offer starter prompts', async () => {
	expect(await readWorkspaceLibrary(unavailable, async () => true)).toEqual({
		items: [],
		inventoryUnavailable: true,
		hasAgent: true,
	})
})

test('an unavailable connection check is distinct from a disconnected agent', async () => {
	expect(await readWorkspaceLibrary(async () => [], unavailable)).toEqual({
		items: [],
		inventoryUnavailable: false,
		hasAgent: null,
	})
	const agent = vi.fn(async () => false)
	expect(
		(await readWorkspaceLibrary(async () => ['saved'], agent)).items,
	).toEqual(['saved'])
	expect(agent).not.toHaveBeenCalled()
})

test.each([
	new PermissionDeniedError('denied'),
	notFound(),
	redirect({ href: '/login' }),
])('access failures still leave the page', async (error) => {
	const fail = async () => {
		throw error
	}
	await expect(readWorkspaceLibrary(fail, async () => false)).rejects.toBe(
		error,
	)
	await expect(readWorkspaceLibrary(async () => [], fail)).rejects.toBe(error)
})
