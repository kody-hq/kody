import { expect, test } from 'vitest'
import { listVersionChoices } from './file-version-labels.ts'

const year = new Date().getFullYear()
const at = (time: string) => new Date(`${year}-03-04T${time}`).toISOString()
const version = (id: string, time: string) => ({
	id,
	createdAt: at(time),
	author: 'Jane',
})

test('every version has its own label, newest first', () => {
	const choices = listVersionChoices(
		[
			version('a', '09:00:00'),
			version('b', '09:05:10'),
			version('c', '09:05:40'),
			version('d', '09:07:30.100'),
			version('e', '09:07:30.900'),
		],
		null,
	)
	expect(choices.map(({ id }) => id)).toEqual(['e', 'd', 'c', 'b', 'a'])
	const labels = choices.map(({ label }) => label)
	expect(new Set(labels).size).toBe(5)
	// Only versions that share a minute show seconds, and only versions that
	// share a second are numbered, in the order they were saved.
	expect(labels[4]).not.toMatch(/:00:00/)
	expect(labels[3]).toMatch(/:05:10/)
	expect(labels[1]).toMatch(/:07:30.* \(1\) · Jane$/)
	expect(labels[0]).toMatch(/:07:30.* \(2\) · Jane$/)
	expect(labels[3]).not.toContain('(')
})

test('the head is not listed again when "Current version" shows it', () => {
	const revisions = [version('a', '09:00:00'), version('b', '10:00:00')]
	expect(listVersionChoices(revisions, 'b').map(({ id }) => id)).toEqual(['a'])
	expect(listVersionChoices(revisions, null).map(({ id }) => id)).toEqual([
		'b',
		'a',
	])
})

test('hiding the head keeps the numbering of the versions beside it', () => {
	const choices = listVersionChoices(
		[version('a', '09:07:30.100'), version('b', '09:07:30.900')],
		'b',
	)
	expect(choices).toHaveLength(1)
	expect(choices[0]!.label).toContain('(1)')
})
