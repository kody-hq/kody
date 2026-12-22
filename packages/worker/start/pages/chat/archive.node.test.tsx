import { renderToStaticMarkup } from 'react-dom/server'
import type { ComponentProps } from 'react'
import { expect, test, vi } from 'vitest'
import type { ChatRoomSummary, ChatEvent } from '#universal/kody-chat.ts'
import { findInTranscript, ArchivedConversation } from './archive.tsx'

vi.mock('../../components/site-link.tsx', () => ({
	SiteLink: ({ children, ...props }: ComponentProps<'a'>) => (
		<a {...props}>{children}</a>
	),
}))

test('transcript search is literal, Unicode aware and bounded', () => {
	expect(findInTranscript('💬 [OK] [ok]', '[ok]')).toEqual([
		{ start: 3, end: 7 },
		{ start: 8, end: 12 },
	])
	expect(findInTranscript('No patterns', '.+')).toEqual([])
	expect(findInTranscript('🪷', '')).toEqual([])
	expect(findInTranscript('x'.repeat(100_000), 'X')).toHaveLength(1001)
})

test('only authorized readers get download, source or transcript links, without fetching text on render', () => {
	const room: ChatRoomSummary = {
		id: 'room',
		orgSlug: 'test',
		href: '/',
		name: 'Two',
		kind: 'direct',
		createdAt: '',
		actions: ['read', 'read_stream', 'download'],
		canManage: false,
		canWrite: false,
	}
	const event: Extract<ChatEvent, { type: 'media' }> = {
		actor: {
			id: 'person',
			name: 'Person',
			username: 'user',
			profile: null,
			kind: 'human',
			source: 'website',
		},
		at: '',
		sequence: 7,
		type: 'media',
		trust: 'untrusted',
		title: 'Kickoff',
		index: 0,
		streamId: 'stream',
		final: true,
		attachment: {
			id: 'file',
			bytes: 1234,
			mediaType: 'text/plain',
			name: 'test.txt',
		},
		archive: {
			source: '<b>Archive</b>',
			date: '2002-02-21',
			files: [{ file_id: 'original', revision_id: 'version' }],
		},
	}
	const render = (actions: ChatRoomSummary['actions']) =>
		renderToStaticMarkup(
			<ArchivedConversation event={event} room={{ ...room, actions }} />,
		)
	const full = render(room.actions)
	expect(full).toContain('Read transcript')
	expect(full).toContain('2002-02-21')
	expect(full).toContain('&lt;b&gt;Archive&lt;/b&gt;')
	expect(full).toContain('/@test/-/files?file=original')
	expect(full).toContain('/chat-assets/test/room/file')
	expect(full).not.toContain('Transcript text')
	for (const html of [
		render(['read', 'download']),
		render(['read', 'read_stream']),
	]) {
		expect(html).toContain('Kickoff')
		expect(html).not.toContain('href=')
		expect(html).not.toContain('Read transcript')
	}
})
