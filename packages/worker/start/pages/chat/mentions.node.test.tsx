import { expect, test } from 'vitest'
import type { ChatParticipant } from '#universal/kody-chat.ts'
import {
	bindBotMentions,
	chatCode,
	botMentionChange,
	continueNameSearch,
	joinedBots,
	mentionEdit,
	mentionSuggestions,
	refreshSuggestions,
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
	expect(mentionEdit('Please check', '@marley', 7, 7)).toMatchObject({
		value: 'Please @marley check',
		position: 15,
	})
	expect(mentionEdit('Please check', '@marley', 6, 6)).toMatchObject({
		value: 'Please @marley check',
		position: 15,
	})
	expect(mentionEdit('Hello you!', '@marley', 6, 9)).toMatchObject({
		value: 'Hello @marley!',
		position: 13,
	})
	expect(mentionEdit('Hi @ma', '@marley', 6, 6)).toEqual({
		start: 3,
		end: 6,
		replacement: '@marley ',
		value: 'Hi @marley ',
		position: 11,
	})
	expect(mentionEdit('Pick (@ma).', '@marley', 9, 9)).toMatchObject({
		value: 'Pick (@marley).',
		position: 13,
	})
	expect(mentionEdit('hello', '@marley', 0, 0)).toMatchObject({
		value: '@marley hello',
		position: 8,
	})
})

test('an @ trigger opens a search at the caret and preserves the rest of the draft', () => {
	expect(mentionEdit('Hello there', '@', 6, 6, 'trigger')).toEqual({
		start: 6,
		end: 6,
		replacement: '@ ',
		value: 'Hello @ there',
		position: 7,
	})
	expect(mentionEdit('Ask them!', '@team/', 4, 8, 'trigger')).toEqual({
		start: 4,
		end: 8,
		replacement: '@team/',
		value: 'Ask @team/!',
		position: 10,
	})
})

test('a rename hint follows the original bot even when its old handle is taken', () => {
	const previous = { handle: 'marley', participant_id: bot.actor.id }
	const newOwner = { ...bot, actor: { ...bot.actor, id: 'id-two' } }
	const current = { ...bot, botHandle: 'marley-notes' }
	expect(botMentionChange(joinedBots([newOwner, current]), previous)).toBe(
		'@marley is now @marley-notes',
	)
	expect(botMentionChange(joinedBots([newOwner]), previous)).toBe(
		'Bot unavailable · @marley',
	)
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
	expect(bindBotMentions(next, '', draft)).toEqual([])
	expect(bindBotMentions(next, '@marley', draft)).toEqual(pinned)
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
	draft.clear()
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
	expect(bindBotMentions(next, '', draft)).toEqual([])
	expect(bindBotMentions(next, '@marley', draft)).toEqual([])
	draft.clear()
	expect(bindBotMentions(next, '@marley', draft)).toEqual([
		{ handle: 'marley', participant_id: 'id-two' },
	])
})

test('the picker suggests the room bot separately from the owner even in a crowded conversation', () => {
	const participants = Array.from({ length: 20 }, (_, i) => ({
		...bot,
		botHandle: undefined,
		actor: {
			...bot.actor,
			id: 'person-' + i,
			name: 'Alex ' + i,
			kind: 'human' as const,
			username: 'human-' + i,
		},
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
	expect(
		mentionSuggestions(data, '@', 1)?.options.map((option) => option.tag),
	).toEqual(expect.arrayContaining(['@marley', '@team/review']))
	expect(
		mentionSuggestions(data, '@ma', 3)?.options.map((option) => option.tag),
	).toEqual(['@marley'])
	expect(
		mentionSuggestions(data, '@chat-ma', 8)?.options.map(
			(option) => option.tag,
		),
	).toEqual(['@marley'])
	expect(mentionSuggestions(data, '@owner', 6)).toBeNull()
})
test('a mention can search a surname, a profile, a team slug or an exact handle without a directory lookup', () => {
	const person: ChatParticipant = {
		...bot,
		botHandle: undefined,
		actor: {
			...bot.actor,
			kind: 'human',
			id: 'jane',
			username: 'jlee',
			name: 'Jane Lévesque',
			profile: null,
		},
	}
	const second = {
		...bot,
		botHandle: 'marley-notes',
		actor: {
			...bot.actor,
			id: 'other',
			name: 'Marley Notes',
			profile: 'team-scribe',
		},
	}
	const hidden = { ...bot, botHandle: 'marley-old', stopped: true }
	const data = {
		room: {
			id: 'id',
			name: 'Test',
			href: '/chat',
			createdAt: 'today',
			kind: 'room',
			canWrite: true,
			canManage: true,
			orgSlug: 'studio',
			actions: ['mention', 'mention_team'],
		},
		participants: [second, person, bot, hidden],
		teamSlugs: ['launch-review', 'art'],
		self: person.actor,
	} satisfies Parameters<typeof mentionSuggestions>[0]
	const matches = (text: string) =>
		mentionSuggestions(
			data,
			text,
			text.length,
			new Map([['other', 0]]),
		)?.options.map((item) => item.tag)
	expect(matches('@')).toEqual([
		'@marley-notes',
		'@marley',
		'@jlee',
		'@team/launch-review',
		'@team/art',
	])
	expect(matches('@marley')).toEqual(['@marley', '@marley-notes'])
	expect(matches('See @LeVe')).toEqual(['@jlee'])
	expect(matches('@Léve')).toEqual(['@jlee'])
	expect(matches('@scribe')).toEqual(['@marley-notes'])
	expect(matches('@review')).toEqual(['@team/launch-review'])
	expect(matches('@team/art')).toEqual(['@team/art'])
	const first = mentionSuggestions(data, 'Ask @Jane', 9)
	const next = continueNameSearch(first, 'Ask @Jane Le, please', 12)
	expect(next).toMatchObject({ start: 4, end: 12, query: '@jane le' })
	expect(next?.options.map(({ tag }) => tag)).toEqual(['@jlee'])
	expect(continueNameSearch(first, 'Ask @Jane how', 13)).toBeNull()
	expect(continueNameSearch(first, 'mail@Jane Le', 12)).toBeNull()
	expect(continueNameSearch(null, 'Ask @Jane Le', 12)).toBeNull()
	const names = {
		...data,
		participants: [
			{ ...second, actor: { ...second.actor, name: 'İpek Rose Notes' } },
			{ ...person, actor: { ...person.actor, name: 'İpek Rose' } },
		],
	}
	// Lowercasing İ adds a code point. The replacement still uses the
	// original offsets, and a complete name beats a recent prefix match.
	const initial = mentionSuggestions(names, '@İpek', 5)
	const exact = continueNameSearch(initial, '@İpek Rose', 10)
	expect(exact?.options.map(({ tag }) => tag)).toEqual([
		'@jlee',
		'@marley-notes',
	])
	expect(exact?.end).toBe(10)
	const menu = mentionSuggestions(data, '@', 1)
	const changed = refreshSuggestions(menu, {
		...data,
		participants: [second, { ...bot, actor: { ...bot.actor, id: 'new' } }],
		teamSlugs: ['art'],
	})
	expect(
		changed?.options
			.filter((option) => option.unavailable)
			.map(({ tag }) => tag),
	).toEqual(['@marley', '@jlee', '@team/launch-review'])
	expect(refreshSuggestions(menu, data)?.options).toEqual(menu?.options)
	expect(matches('contact@example.com')).toBeUndefined()
	expect(mentionSuggestions(data, '[@ma](https://example.com)', 4)).toBeNull()
	expect(mentionSuggestions(data, 'https://example.com/@jlee', 25)).toBeNull()
	expect(mentionSuggestions(data, '@jlee.test', 5)).toBeNull()
})
test('replacing a partial mention preserves closing punctuation and following words', () => {
	for (const punctuation of ['!', ')', '”', '’', "'", '.']) {
		const draft = 'Hey @ma' + punctuation
		expect(mentionEdit(draft, '@marley', 7, 7)).toMatchObject({
			value: 'Hey @marley' + punctuation,
			position: 11,
		})
	}
	expect(mentionEdit('Review @ma-old now', '@marley', 10, 10)).toEqual({
		start: 7,
		end: 14,
		replacement: '@marley',
		value: 'Review @marley now',
		position: 15,
	})
})

test('code in a message is read as fenced blocks and inline spans, in order', () => {
	const text =
		'Run `npm test` first:\n```ts\nconst a = `x`\n@marley\n```\nthen `go`.'
	expect(chatCode(text).map(({ code, lang }) => ({ code, lang }))).toEqual([
		{ code: 'npm test', lang: undefined },
		{ code: 'const a = `x`\n@marley', lang: 'ts' },
		{ code: 'go', lang: undefined },
	])
	const [, block] = chatCode(text)
	// The block takes the line breaks around it.
	expect(text.slice(block!.start, block!.end)).toBe(
		'\n```ts\nconst a = `x`\n@marley\n```\n',
	)
	expect(chatCode('a lone ` tick\n```\nand an unclosed fence')).toEqual([])
	expect(chatCode('```\nplain\n```')).toMatchObject([
		{ code: 'plain', lang: '', start: 0 },
	])
})
