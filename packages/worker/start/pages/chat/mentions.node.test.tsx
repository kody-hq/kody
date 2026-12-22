import { expect, test } from 'vitest'
import type { ChatParticipant } from '#universal/kody-chat.ts'
import {
	bindBotMentions,
	joinedBots,
	mentionEdit,
	mentionSuggestions,
} from './mentions.tsx'

const bot: ChatParticipant = {
	actor: {
		id: 'id-one',
		kind: 'agent',
		source: 'api-token',
		username: 'owner',
		name: 'Marley',
		profile: 'chat-marley',
	},
	botHandle: 'marley',
	stopped: false,
	online: true,
	canControl: true,
}

test('tapping a name inserts at the selection with a clean word boundary and no duplicate @', () => {
	expect(mentionEdit('Please check', '@marley', 7, 7)).toEqual({
		value: 'Please @marley check',
		position: 15,
	})
	expect(mentionEdit('Please check', '@marley', 6, 6)).toEqual({
		value: 'Please @marley check',
		position: 15,
	})
	expect(mentionEdit('Hello you!', '@marley', 6, 9)).toEqual({
		value: 'Hello @marley!',
		position: 13,
	})
	expect(mentionEdit('Hi @ma', '@marley', 6, 6)).toEqual({
		value: 'Hi @marley ',
		position: 11,
	})
	expect(mentionEdit('Pick (@ma).', '@marley', 9, 9)).toEqual({
		value: 'Pick (@marley).',
		position: 13,
	})
	expect(mentionEdit('hello', '@marley', 0, 0)).toEqual({
		value: '@marley hello',
		position: 8,
	})
})

test('bot mentions stay bound during a rename or collision until explicitly changed', () => {
	const first = joinedBots([bot])
	const next = joinedBots([{ ...bot, actor: { ...bot.actor, id: 'id-two' } }])
	const text =
		'@MARLEY, @marley, @team/marley requested a reply to a@marley.test'
	const draft = new Map<string, string | null>()
	const pinned = bindBotMentions(first, text, draft)
	expect(pinned).toEqual([{ handle: 'marley', participant_id: 'id-one' }])
	expect(bindBotMentions(next, text + '!', draft)).toEqual(pinned)
	expect(bindBotMentions(next, '@marleyrecap', draft)).toEqual([])
	expect(bindBotMentions(next, '@marley recap', draft)).toEqual(pinned)
	expect(
		bindBotMentions(next, text, draft, { tag: '@marley', botId: 'id-two' }),
	).toEqual([{ handle: 'marley', participant_id: 'id-two' }])
	expect(
		bindBotMentions(
			next,
			'see @team/marley or https://example.test/@marley',
			draft,
		),
	).toEqual([])
	expect(joinedBots([{ ...bot, stopped: true }]).size).toBe(0)
	bindBotMentions(first, '', draft)
	expect(bindBotMentions(new Map(), '@marley,', draft)).toEqual([])
	expect(bindBotMentions(next, '@marley, can you help?', draft)).toEqual([])
	expect(
		bindBotMentions(next, '@marley, can you help?', draft, {
			tag: '@marley',
			botId: 'id-two',
		}),
	).toEqual([{ handle: 'marley', participant_id: 'id-two' }])
	expect(
		bindBotMentions(next, '@marley', draft, { tag: '@marley', botId: null }),
	).toEqual([])
	expect(bindBotMentions(next, '@marley recap', draft)).toEqual([])
	bindBotMentions(next, '', draft)
	expect(bindBotMentions(next, '@marley', draft)).toEqual([
		{ handle: 'marley', participant_id: 'id-two' },
	])
})

test('the picker suggests the room bot separately from the owner even in a crowded conversation', () => {
	const participants = Array.from({ length: 20 }, (_, i) => ({
		...bot,
		botHandle: undefined,
		actor: { ...bot.actor, kind: 'human' as const, username: 'human-' + i },
	}))
	const data: Parameters<typeof mentionSuggestions>[0] = {
		room: {
			id: 'id',
			name: 'Test',
			href: '/chat',
			createdAt: 'today',
			kind: 'room',
			canWrite: true,
			canManage: true,
			orgSlug: 'org',
			actions: ['mention', 'mention_team'],
		},
		participants: [...participants, bot],
		teamSlugs: ['review'],
	}
	expect(mentionSuggestions(data, '@', 1)?.options).toEqual(
		expect.arrayContaining(['@marley', '@team/review']),
	)
	expect(mentionSuggestions(data, '@ma', 3)?.options).toEqual(['@marley'])
	expect(mentionSuggestions(data, '@chat-ma', 8)?.options).toEqual(['@marley'])
	expect(mentionSuggestions(data, '@owner', 6)).toBeNull()
})
