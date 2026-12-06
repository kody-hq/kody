import { expect, test } from 'vitest'
import {
	assertWorkerTupleCompatibility,
	fleetCompatibility,
	fleetUploadMessage,
	readFleetUploadMessage,
} from './worker-tuple-compatibility.ts'

test('version annotation fits the upload message and round-trips the declaration', () => {
	const commit = 'a'.repeat(40)
	const annotation = fleetUploadMessage(commit)
	expect(annotation.length).toBeLessThanOrEqual(100)
	expect(readFleetUploadMessage(annotation)).toEqual({
		commit,
		...fleetCompatibility,
	})
	expect(() => readFleetUploadMessage('kody-fleet-v1:invalid')).toThrow(
		'Invalid Worker fleet compatibility annotation.',
	)
})

const staged = {
	origin: 2,
	platform: { min: 1, max: 2 },
	runtime: { min: 1, max: 3 },
}

test('accepts a range that covers both origins', () => {
	expect(() => assertWorkerTupleCompatibility(1, staged)).not.toThrow()
})

test.each(['platform', 'runtime'] as const)(
	'refuses to promote %s without support for the live origin',
	(callee) => {
		expect(() =>
			assertWorkerTupleCompatibility(1, {
				...staged,
				[callee]: { min: 2, max: 3 },
			}),
		).toThrow(`Staged ${callee} does not support the live origin`)
	},
)

test('refuses to promote a new origin outside the callee range', () => {
	expect(() =>
		assertWorkerTupleCompatibility(1, { ...staged, origin: 3 }),
	).toThrow('Staged platform does not support the staged origin')
})
