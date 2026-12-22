import { expect, test } from 'vitest'
import { callsBot } from './voice-mentions.ts'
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
	])
		expect(callsBot(text, 'marley')).toBe(false)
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
	expect(botHandles([{ actor, joined: false }]).size).toBe(0)
})
