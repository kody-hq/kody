import { expect, test } from 'vitest'
import { chatTranscriptType } from '#universal/chat-protocol.ts'
import { parseChatNoticeQueueMessage } from './notifications.ts'

const queued = {
	kind: 'chat-notice',
	userId: 'internal-org',
	roomId: crypto.randomUUID(),
	topic: 'chat.mention',
	sequence: 1,
	actorId: 'public-participant',
	resourceEventDepth: 1,
	emittedAt: new Date().toISOString(),
}

const bot = { actorId: 'a'.repeat(32), userId: 'alice' }
const exact = { ...queued, recipientActors: [bot] }

test('malformed or over-depth queued notices fail closed, including mentions without a bounded audience', () => {
	expect(parseChatNoticeQueueMessage(queued)).toBeNull()
	for (const recipientUserIds of [
		[],
		[' '],
		Array<string>(101).fill('alice'),
	]) {
		expect(
			parseChatNoticeQueueMessage({ ...queued, recipientUserIds }),
		).toBeNull()
	}
	const valid = {
		...queued,
		recipientUserIds: Array<string>(100).fill('alice'),
	}
	expect(parseChatNoticeQueueMessage(valid)).toEqual(valid)
	expect(parseChatNoticeQueueMessage(exact)).toEqual(exact)
	for (const invalid of [
		{ recipientActors: [] },
		{ recipientActors: [{ actorId: bot.actorId }] },
		{ recipientActors: [{ userId: bot.userId }] },
		{ recipientActors: [{ ...bot, actorId: 'invalid' }] },
		{ recipientActors: Array(9).fill(bot) },
		{ recipientUserIds: valid.recipientUserIds },
		{ topic: 'chat.message' },
	])
		expect(parseChatNoticeQueueMessage({ ...exact, ...invalid })).toBeNull()
	for (const invalid of [
		{ resourceEventDepth: 4 },
		{ topic: 'chat.message' },
		{ topic: 'chat.unknown' },
		{ sequence: 0 },
		{ roomId: 'invalid' },
	])
		expect(parseChatNoticeQueueMessage({ ...valid, ...invalid })).toBeNull()
})

test('only transcript notices carry a callout marker and spoken mentions name exact bots', () => {
	const part = {
		stream_id: crypto.randomUUID(),
		part_index: 0,
		media_type: chatTranscriptType,
		final: false,
		interrupted: false,
	}
	const marked = {
		...queued,
		topic: 'chat.transcript',
		media: { ...part, has_callout: true },
	}
	expect(parseChatNoticeQueueMessage(marked)).toEqual(marked)
	const mention = { ...exact, media: part, threadId: 1 }
	expect(parseChatNoticeQueueMessage(mention)).toEqual(mention)
	for (const invalid of [
		{ ...marked, topic: 'chat.media' },
		{ ...marked, media: { ...marked.media, media_type: 'audio/webm' } },
		{ ...mention, media: marked.media },
		{ ...mention, recipientUserIds: ['alice'] },
		{ ...exact, media: part },
	])
		expect(parseChatNoticeQueueMessage(invalid)).toBeNull()
})
