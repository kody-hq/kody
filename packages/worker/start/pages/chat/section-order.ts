import { useState, type DragEvent } from 'react'
import type { ChatLayout } from '#universal/chat-sections.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { colors } from '#universal/styles/tokens.ts'
import type { ChatEditor, SaveSettings } from './settings-model.ts'
import type { useRoomOrder } from './room-order.tsx'
import { useChatTask } from './shared.tsx'

/** Section moves are shared. A room crossing a section boundary needs a
 * separate confirmation because the set of people who can read it may change. */
export function useSectionOrder(
	layout: ChatLayout,
	order: ReturnType<typeof useRoomOrder>,
	save: SaveSettings,
	edit: (value: ChatEditor) => void,
	enabled: boolean,
) {
	const [dragged, setDragged] = useState<string | null>(null)
	const [over, setOver] = useState<string | null>(null)
	const task = useChatTask()
	const sections = layout.sections
	const allowed = layout.canOrganize && enabled && !task.pending
	function move(from: number, to: number) {
		if (!allowed || from < 0 || to < 0 || to >= sections.length || from === to)
			return
		const previous = sections.map((section) => section.id)
		const ids = previous.slice()
		ids.splice(to, 0, ...ids.splice(from, 1))
		void task.run(() => save({ type: 'reorder', previous, ids }))
	}
	function clear() {
		setDragged(null)
		setOver(null)
	}
	function handle(id: string) {
		if (!allowed || sections.length < 2) return {}
		return {
			draggable: true,
			onDragStart(event: DragEvent) {
				event.dataTransfer.effectAllowed = 'move'
				event.dataTransfer.setData(
					'text/plain',
					sections.find((s) => s.id === id)!.name,
				)
				setDragged(id)
			},
			onDragEnd: clear,
		}
	}
	function transfer(
		room: ChatRoomSummary,
		target: ChatRoomSummary,
		moved: () => void,
	) {
		edit({
			type: 'move',
			room,
			sectionId: layout.rooms[target.id]?.sectionId ?? null,
			moved,
		})
	}
	function dropZone(id: string | null) {
		if (!allowed) return {}
		const room = order.dragged
		const from = sections.findIndex((s) => s.id === dragged)
		const to = sections.findIndex((s) => s.id === id)
		const sectionMove = from >= 0 && to >= 0 && from !== to
		const roomMove = room && (layout.rooms[room.id]?.sectionId ?? null) !== id
		if (!sectionMove && !roomMove) return {}
		const key = id ?? 'room'
		return {
			style:
				over === key
					? sectionMove
						? {
								boxShadow:
									'inset 0 ' +
									(from < to ? '-2' : '2') +
									'px ' +
									colors.primaryText,
							}
						: { background: colors.primarySoft }
					: undefined,
			onDragOver(event: DragEvent) {
				event.preventDefault()
				setOver(key)
			},
			onDragLeave(event: DragEvent) {
				if (
					!(
						event.relatedTarget instanceof Node &&
						event.currentTarget.contains(event.relatedTarget)
					)
				)
					setOver(null)
			},
			onDrop(event: DragEvent) {
				event.preventDefault()
				if (sectionMove) move(from, to)
				else if (roomMove) edit({ type: 'move', room, sectionId: id })
				clear()
				order.clearDrag()
			},
		}
	}
	return {
		handle,
		dropZone,
		task,
		transfer: allowed ? transfer : undefined,
		move,
		rooms: sections,
	}
}
