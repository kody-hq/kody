import { QueryClient } from '@tanstack/react-query'
import { expect, onTestFinished, test, vi } from 'vitest'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import {
	mergeRoomOrder,
	readRoomOrder,
	readWorkspaceBadges,
	saveRoomOrder,
} from './chat-order.ts'
import { orderedRooms, workspaceBadgeRooms } from '#universal/chat-order.ts'

const start = Date.parse('2026-07-04T12:45:00.000Z')

function room(id: string, seconds: number): ChatRoomSummary {
	return {
		id,
		name: id,
		kind: 'room',
		orgSlug: 'studio',
		createdAt: new Date(start + seconds * 1000).toISOString(),
		href: '/@studio/-/chat?room=' + id,
		actions: ['read'],
		canManage: false,
		canWrite: false,
	}
}

test('room order ignores missing rooms and appends unseen rooms oldest first', () => {
	const list = ['d', 'c', 'b', 'a'].map((id, index) => room(id, -index))
	const ids = (saved: Array<string>) =>
		orderedRooms(list, saved).map((item) => item.id)
	expect(ids([])).toEqual(['a', 'b', 'c', 'd'])
	expect(ids(['b', 'deleted', 'a'])).toEqual(['b', 'a', 'c', 'd'])
})

test('badge requests follow displayed rooms without counting unavailable IDs', () => {
	const rooms = Array.from({ length: 34 }, (_, i) => room(String(i), -i))
	const targets = workspaceBadgeRooms(rooms, ['missing', '0'])
	expect(targets).toHaveLength(32)
	expect(targets.slice(0, 3).map((room) => room.id)).toEqual(['0', '33', '32'])
	expect(rooms[0]?.id).toBe('0')
})

test('hidden rooms keep their slots when other rooms move', () => {
	expect(mergeRoomOrder(['a', 'hidden', 'b'], ['b', 'a', 'c'])).toEqual([
		'b',
		'hidden',
		'a',
		'c',
	])
})

test('a new leading section gets the correct manual badge window on the same refresh', async () => {
	const rooms = Array.from({ length: 70 }, (_, i) => room(String(i), i))
	const sections = ['alpha', 'beta'].map((id) => ({
		id,
		name: id,
		invitePreset: 'read' as const,
		revision: 1,
	}))
	const layout = {
		canOrganize: true,
		sections,
		rooms: Object.fromEntries(
			rooms.map((room, index) => [
				room.id,
				{
					sectionId: index < 35 ? 'alpha' : 'beta',
					synced: true,
					topic: '',
					revision: 1,
				},
			]),
		),
	}
	const fresh = { ...layout, sections: sections.toReversed() }
	const cache = {
		client: new QueryClient(),
		queryKey: ['page', 'actor', 'listChat', { orgSlug: 'studio' }],
	}
	cache.client.setQueryData(cache.queryKey, { rooms, layout })
	const saved = rooms.map((room) => room.id).toReversed()
	vi.stubGlobal('window', {})
	vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(saved) })
	onTestFinished(() => {
		cache.client.clear()
		vi.unstubAllGlobals()
	})
	const requests: Array<Array<string>> = []
	const read = async (order: Array<string>, current = fresh) => {
		requests.push(order)
		const targets = new Set(workspaceBadgeRooms(rooms, order, current))
		return {
			layout: current,
			rooms: rooms.map((room) => ({
				...room,
				unreadCount: targets.has(room) ? 1 : undefined,
			})),
		}
	}
	const result = await readWorkspaceBadges(cache, 'studio', read)
	expect(requests).toHaveLength(2)
	expect(requests[0]?.[0]).toBe('34')
	expect(requests[1]).toEqual(saved.slice(0, 32))
	expect(result.rooms.at(-1)?.unreadCount).toBe(1)
	cache.client.setQueryData(cache.queryKey, result)
	requests.length = 0
	await readWorkspaceBadges(cache, 'studio', read)
	expect(requests).toHaveLength(1)

	// Two admins reorder the sections during the same refresh.
	requests.length = 0
	const movedAgain = await readWorkspaceBadges(cache, 'studio', (order) =>
		read(order, requests.length === 0 ? layout : fresh),
	)
	expect(requests.map((ids) => ids[0])).toEqual(['69', '34', '69'])
	expect(movedAgain.rooms.at(-1)?.unreadCount).toBe(1)

	// A constantly changing directory must still finish and return the latest view.
	requests.length = 0
	const changing = await readWorkspaceBadges(cache, 'studio', (order) => {
		expect(requests.length).toBeLessThan(3)
		return read(order, requests.length % 2 === 0 ? layout : fresh)
	})
	expect(changing.layout).toBe(layout)
	expect(requests).toHaveLength(3)
})

test('fallback selection can read the latest move when storage refuses writes', () => {
	vi.stubGlobal('window', {})
	vi.stubGlobal('localStorage', {
		getItem: () => JSON.stringify(['old', 'new']),
		setItem: () => {
			throw new Error('quota')
		},
	})
	onTestFinished(() => {
		vi.unstubAllGlobals()
	})
	saveRoomOrder('quota-test', ['new', 'old'])
	expect(readRoomOrder('quota-test')).toEqual(['new', 'old'])
})

test('section order comes first, then manual room order, then new rooms at the bottom of each section', () => {
	const rooms = Array.from({ length: 36 }, (_, i) => room(String(i), i))
	const layout = {
		canOrganize: true,
		sections: ['alpha', 'beta'].map((id) => ({
			id,
			name: id,
			invitePreset: 'read' as const,
			revision: 1,
		})),
		rooms: Object.fromEntries(
			rooms.slice(1).map((room) => [
				room.id,
				{
					sectionId: Number(room.id) % 2 ? 'alpha' : 'beta',
					topic: '',
					synced: true,
					revision: 1,
				},
			]),
		),
	}
	const saved = ['2', '4', '3', 'missing', '1']
	const displayed = orderedRooms(rooms, saved, layout)
	expect(displayed.slice(0, 6).map((room) => room.id)).toEqual([
		'0',
		'3',
		'1',
		'5',
		'7',
		'9',
	])
	expect(displayed.slice(18, 22).map((room) => room.id)).toEqual([
		'35',
		'2',
		'4',
		'6',
	])
	expect(workspaceBadgeRooms(rooms, saved, layout)).toEqual(
		displayed.slice(0, 32),
	)
	const reordered = { ...layout, sections: layout.sections.toReversed() }
	expect(
		orderedRooms(rooms, saved, reordered)
			.slice(0, 5)
			.map((room) => room.id),
	).toEqual(['0', '2', '4', '6', '8'])
})
