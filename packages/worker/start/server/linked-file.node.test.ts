import { notFound } from '@tanstack/react-router'
import { expect, test, vi } from 'vitest'
import { readLinkedFile } from './linked-file.ts'

const id = '8b0c1f7e-8f0a-4a52-9d53-0d3f6f0f3a11'
const trashedAt = '2026-12-25T00:00:00.000Z'
const fail = (message: string) => async () => {
	throw new Error(message)
}

test('a link to a file in the viewer’s Trash says so, and any other missing file looks the same', async () => {
	const list = vi.fn(async () => [{ id, trashedAt }])
	await expect(
		readLinkedFile(id, async () => 'document', list),
	).resolves.toEqual({ selected: 'document' })
	expect(list).not.toHaveBeenCalled()

	// The service reports a trashed file with either error.
	for (const message of ['File access was revoked.', 'File not found.'])
		await expect(readLinkedFile(id, fail(message), list)).resolves.toEqual({
			selected: null,
			unavailable: 'trashed',
		})

	// A deleted file, an id that never existed, a file the viewer cannot read
	// and a trashed file the viewer cannot see are indistinguishable.
	for (const files of [[], [{ id: 'another', trashedAt }], [{ id }]])
		await expect(
			readLinkedFile(id, fail('File not found.'), async () => files),
		).resolves.toEqual({ selected: null, unavailable: 'missing' })
})

test('other failures and router control flow still surface', async () => {
	await expect(
		readLinkedFile(id, fail('File access was revoked.'), async () => []),
	).rejects.toThrow('File access was revoked.')
	await expect(
		readLinkedFile(id, fail('Room timed out.'), fail('List failed.')),
	).rejects.toThrow('Room timed out.')
	const list = vi.fn(async () => [])
	await expect(
		readLinkedFile(
			id,
			async () => {
				throw notFound()
			},
			list,
		),
	).rejects.toMatchObject({ isNotFound: true })
	expect(list).not.toHaveBeenCalled()
})
