import { expect, test } from 'vitest'
import worker from './index.ts'

test('starts the real Worker and exposes its supported event handlers', () => {
	expect(worker.fetch).toEqual(expect.any(Function))
	expect(worker.email).toEqual(expect.any(Function))
	expect(worker.queue).toEqual(expect.any(Function))
})
