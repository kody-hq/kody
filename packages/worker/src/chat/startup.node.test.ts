import { expect, test, vi } from 'vitest'

test('room and subscription startup defer the Chat capability schemas and emoji segmenter', async () => {
	vi.resetModules()
	vi.doMock('#universal/kody-chat.ts', () => {
		throw new Error(
			'Only a Chat capability or page should load the full schemas.',
		)
	})
	const segmenter = vi.spyOn(Intl, 'Segmenter')
	try {
		const [{ ChatRoom }, { subscribeMcpEvent }] = await Promise.all([
			import('./room.ts'),
			import('#mcp/events/subscribe.ts'),
		])
		expect(ChatRoom).toBeTypeOf('function')
		expect(subscribeMcpEvent).toBeTypeOf('function')
		expect(segmenter).not.toHaveBeenCalled()
	} finally {
		segmenter.mockRestore()
		vi.doUnmock('#universal/kody-chat.ts')
	}
})
