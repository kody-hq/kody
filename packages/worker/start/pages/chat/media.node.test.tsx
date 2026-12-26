import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import type { ChatEvent, ChatRoomSummary } from '#universal/kody-chat.ts'
import { reconcileGallery } from './media-gallery.tsx'
import { Recording } from '../chat-recordings.tsx'

vi.mock('#start/server/chat', () => ({
	chatAction: vi.fn(),
	readChat: vi.fn(),
	readChatStreamPart: vi.fn(),
}))

test('a live player has no seek or download actions until the recording is complete and readable', () => {
	const room: ChatRoomSummary = {
		id: 'room',
		orgSlug: 'studio',
		href: '/',
		name: 'Studio',
		kind: 'room',
		createdAt: '',
		actions: ['read', 'read_stream', 'download'],
		canManage: false,
		canWrite: false,
	}
	const event: Extract<ChatEvent, { type: 'media' }> = {
		type: 'media',
		actor: {
			id: 'person',
			name: 'Mira',
			username: 'mira',
			profile: null,
			kind: 'human',
			source: 'website',
		},
		at: '',
		sequence: 1,
		trust: 'untrusted',
		index: 0,
		streamId: 'source',
		final: false,
		mediaType: 'audio/webm',
		attachment: null,
	}
	const transcript = {
		...event,
		streamId: 'transcript',
		mediaType: 'application/vnd.kody.transcript+json',
		sourceStreamId: event.streamId,
		cues: [
			{
				start_ms: 5000,
				end_ms: 7500,
				speaker: { kind: 'unknown' as const },
				text: 'Second take.',
			},
		],
	}
	function render(final: boolean, actions = room.actions) {
		return renderToStaticMarkup(
			<Recording
				room={{ ...room, actions }}
				event={{ ...event, final }}
				transcript={transcript}
			/>,
		)
	}
	const live = render(false)
	const recorded = render(true)
	for (const html of [live, recorded]) {
		expect(html).toMatch(/<audio[^>]*preload="none"/)
		expect(html).not.toMatch(/<audio[^>]*\scontrols\b/)
		expect(html).toContain('aria-label="Play"')
		expect(html).toContain('aria-label="Mute"')
		expect(html).toContain('Second take.')
	}
	expect(live).not.toMatch(
		/Audio progress|Download recording|Play recording from/,
	)
	expect(recorded).toContain('Audio progress')
	expect(recorded).toContain('Download recording')
	expect(recorded).toContain('Play recording from 0:05')
	const captionsOnly = render(true, ['read', 'read_stream'])
	expect(captionsOnly).toContain('Second take.')
	expect(captionsOnly).not.toMatch(
		/chat-assets|Play recording from|Audio player/,
	)
	expect(render(true, ['read', 'download'])).not.toMatch(
		/chat-assets|Second take|Audio player/,
	)
})

test('a live gallery ignores arrivals, prunes deleted neighbors and closes on removal of the displayed file', () => {
	const file = (id: string) => ({
		id,
		name: id,
		mediaType: 'image/png',
		bytes: 10,
	})
	const first = file('first')
	const current = file('current')
	const next = file('next')
	const arrived = file('arrived')
	const items = [first, current, next].map((file) => ({ file, src: file.id }))
	const selection = { items, index: 1 }
	expect(reconcileGallery(selection, [first, current, next, arrived])).toBe(
		selection,
	)
	expect(reconcileGallery(selection, [current, next, arrived])).toEqual({
		items: items.slice(1),
		index: 0,
	})
	expect(reconcileGallery(selection, [first, next])).toBeNull()
})
