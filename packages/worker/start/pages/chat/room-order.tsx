/** @jsxImportSource @emotion/react */
import { useState, type DragEvent } from 'react'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { colors } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline } from '../../components/layout.tsx'
import { useHydrated } from '../../components/use-hydrated.ts'

export function roomOrderKey(actor: string | null, workspace?: string) {
	return actor ? 'kody.chat.order.' + JSON.stringify([actor, workspace]) : null
}

export function readRoomOrder(key: string | null) {
	try {
		const ids: unknown = key && JSON.parse(localStorage.getItem(key) ?? '[]')
		if (Array.isArray(ids) && ids.every((id) => typeof id === 'string'))
			return ids as Array<string>
	} catch {
		// Storage may be blocked or contain a malformed preference.
	}
	return []
}

export function orderedRooms<T extends ChatRoomSummary>(
	rooms: Array<T>,
	ids: Array<string>,
) {
	const rank = new Map(ids.map((id, index) => [id, index]))
	return rooms.toSorted(
		(a, b) =>
			(rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length) ||
			a.createdAt.localeCompare(b.createdAt) ||
			a.id.localeCompare(b.id),
	)
}

export function useRoomOrder<T extends ChatRoomSummary>(
	key: string | null,
	items: Array<T>,
) {
	const hydrated = useHydrated()
	const [saved, setSaved] = useState(() => readRoomOrder(key))
	const rooms = orderedRooms(items, hydrated ? saved : [])
	const [dropTarget, setDropTarget] = useState<number | null>(null)
	const [dragged, setDragged] = useState<string | null>(null)
	function move(from: number, to: number) {
		if (from < 0 || from === to || to < 0 || to >= rooms.length) return
		const ids = rooms.map((room) => room.id)
		ids.splice(to, 0, ...ids.splice(from, 1))
		setSaved(ids)
		try {
			if (key) localStorage.setItem(key, JSON.stringify(ids))
		} catch {
			// Keep the order for this visit.
		}
	}
	function dragProps(index: number) {
		const from =
			dropTarget === index ? rooms.findIndex((room) => room.id === dragged) : -1
		return {
			draggable: true,
			style:
				from >= 0 && from !== index
					? {
							boxShadow: `inset 0 ${from < index ? -2 : 2}px ${colors.primaryText}`,
						}
					: undefined,
			onDragStart(event: DragEvent) {
				setDragged(rooms[index]!.id)
				event.dataTransfer.effectAllowed = 'move'
				event.dataTransfer.setData('text/plain', rooms[index]!.name)
			},
			onDragEnd() {
				setDragged(null)
				setDropTarget(null)
			},
			onDragOver(event: DragEvent) {
				if (!dragged) return
				event.preventDefault()
				setDropTarget(index)
			},
			onDrop(event: DragEvent) {
				if (!dragged) return
				event.preventDefault()
				move(
					rooms.findIndex((room) => room.id === dragged),
					index,
				)
				setDragged(null)
				setDropTarget(null)
			},
		}
	}
	return { rooms, move, dragProps }
}

export function ReorderButton({
	label,
	active,
	toggle,
}: {
	label: string
	active: boolean
	toggle: () => void
}) {
	const title = active ? 'Done reordering' : label
	return (
		<Button
			variant="ghost"
			size="xs"
			iconOnly
			aria-label={title}
			title={title}
			onClick={toggle}
		>
			{renderIcon(active ? 'check' : 'view-list', { size: '14px' })}
		</Button>
	)
}

export function MoveButtons({
	order,
	index,
}: {
	order: ReturnType<typeof useRoomOrder>
	index: number
}) {
	return (
		<Inline gap="xs" wrap={false}>
			{(['up', 'down'] as const).map((direction) => {
				const target = index + (direction === 'up' ? -1 : 1)
				const label = `Move ${order.rooms[index]!.name} ${direction}`
				return (
					<Button
						key={direction}
						variant="ghost"
						size="sm"
						iconOnly
						aria-label={label}
						title={label}
						aria-disabled={target < 0 || target >= order.rooms.length}
						onClick={() => order.move(index, target)}
					>
						{renderIcon(direction === 'up' ? 'chevron-up' : 'chevron-down')}
					</Button>
				)
			})}
		</Inline>
	)
}
