import { expect, test } from 'vitest'
import { callsBot, spokenRequests } from './voice-mentions.ts'
import { botHandles, displayActor } from './agent-names.ts'
import type { ChatActor } from '#universal/kody-chat.ts'

test('callouts accept direct questions and requests even with inconsistent punctuation', () => {
	for (const text of [
		'Marley, will you write that up?',
		'Hey Marley can you recap this',
		'Yes. Hey, MARLEY, take a look.',
		'Okay Marley what did we decide?',
		'@Marley: recap the last three minutes.',
	])
		expect(callsBot(text, 'marley')).toBe(true)
	expect(callsBot('Hey, Studio Helper, what is next?', 'studio-helper')).toBe(
		true,
	)
	for (const text of [
		'We already told Marley, thanks.',
		'Marley is writing that up.',
		'The speaker was Marley.',
		'Marley’s notes are helpful.',
		'“Hey Marley, can you read this?”',
		'She said “Stop. Marley, can you do this?”',
		'He quoted "Look. Hey Marley, count the votes."',
		'She wrote: Marley, come here.',
		'Marleybird, come here.',
		'Hey, Marley.',
		'Marley went to the meeting.',
		'Marley, Priya and I already reviewed the plan.',
		'Marley, Priya, and Alex were there.',
	])
		expect(callsBot(text, 'marley')).toBe(false)
})

test('caption boundaries preserve requests and quotations without combining speakers or replaying previous requests', () => {
	const cue = (text: string, start_ms = 0, channel = 0) => ({
		start_ms,
		end_ms: start_ms + 500,
		text,
		speaker: { kind: 'channel' as const, channel },
	})
	const name = cue('Hey Marley, ')
	const rest = cue('can you recap?', 500)
	const quote = cue('She suggested “Hey Marley, ')
	expect(spokenRequests([name, rest])('marley')).toBe(true)
	expect(spokenRequests([rest], name)('marley')).toBe(true)
	expect(spokenRequests([cue('can you recap?', 500, 1)], name)('marley')).toBe(
		false,
	)
	expect(spokenRequests([cue('can you recap?', 5000)], name)('marley')).toBe(
		false,
	)
	expect(spokenRequests([quote, cue('can you recap?”')])('marley')).toBe(false)
	expect(
		spokenRequests(
			[cue('Hey Marley, can you recap?”')],
			cue('She said “'),
		)('marley'),
	).toBe(false)
	expect(
		spokenRequests(
			[cue('All done.')],
			cue('Hey Marley, can you recap?'),
		)('marley'),
	).toBe(false)
})

test('account handles come first and bot aliases stay distinct across display name collisions', () => {
	const actor: ChatActor = {
		id: 'a'.repeat(32),
		name: 'chat-marley',
		username: 'owner',
		profile: 'chat-marley',
		source: 'api-token',
		kind: 'agent',
	}
	expect(displayActor(actor)).toEqual({ ...actor, name: 'Marley' })
	expect(displayActor({ ...actor, roomName: 'My helper' })).toEqual({
		...actor,
		name: 'My helper',
	})
	const bots = ['a', 'b', 'c'].map((c) => ({
		actor: displayActor({ ...actor, id: c.repeat(32) }),
		joined: true,
	}))
	const handles = botHandles(bots)
	expect(handles.get(actor.id)).toBe('marley')
	expect(new Set(handles.values()).size).toBe(3)
	const human = {
		...actor,
		id: 'd'.repeat(32),
		kind: 'human' as const,
		name: 'marley',
		username: 'marley',
	}
	expect([
		...botHandles([...bots, { actor: human, joined: true }]).values(),
	]).not.toContain('marley')
	expect([
		...botHandles([...bots, { actor: human, joined: false }]).values(),
	]).not.toContain('marley')
	expect(botHandles([{ actor, joined: false }]).size).toBe(0)
})
