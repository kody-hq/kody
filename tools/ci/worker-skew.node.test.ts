import { expect, test } from 'vitest'
import { skewBindings } from './worker-skew.ts'

test('uses the originating bundle configuration for cross-worker references', () => {
	expect(
		skewBindings(
			{
				services: [
					{
						binding: 'RUNTIME_WORKER',
						service: 'kody-runtime',
						entrypoint: 'RuntimeWorkerService',
					},
					{ binding: 'JOBS', service: 'kody-jobs' },
				],
				durable_objects: {
					bindings: [
						{
							name: 'FILE_ROOM',
							class_name: 'FileRoom',
							script_name: 'kody-platform',
						},
					],
				},
			},
			'origin',
		),
	).toMatchObject({
		serviceBindings: {
			RUNTIME_WORKER: {
				name: 'kody-runtime',
				entrypoint: 'RuntimeWorkerService',
			},
		},
		durableObjects: {
			FILE_ROOM: { className: 'FileRoom', scriptName: 'kody-platform' },
		},
	})
	expect(
		skewBindings(
			{ services: [{ binding: 'JOBS', service: 'kody-jobs' }] },
			'origin',
		).serviceBindings,
	).toEqual({})
})
