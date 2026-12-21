import { expect, test, vi } from 'vitest'
import { readBoundedBodyBytes } from './read-bounded-body.ts'

test('cancels a pre-aborted body with the same reason it rejects with', async () => {
	const reason = new Error('caller aborted')
	const cancel = vi.fn()
	const body = new ReadableStream<Uint8Array>({ cancel })

	await expect(
		readBoundedBodyBytes(new Response(body), 64, AbortSignal.abort(reason)),
	).rejects.toBe(reason)
	expect(cancel).toHaveBeenCalledExactlyOnceWith(reason)
})
