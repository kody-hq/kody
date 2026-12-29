/** @jsxImportSource @emotion/react */
import { useRef, useState, type DragEvent } from 'react'
import type { ChatLayout } from '#universal/chat-sections.ts'
import type { ChatRoomSummary } from '#universal/kody-chat.ts'
import { colors } from '#universal/styles/tokens.ts'
import { Button } from '../../components/button.tsx'
import { renderIcon } from '../../components/icon.tsx'
import { Inline } from '../../components/layout.tsx'
import { useHydrated } from '../../components/use-hydrated.ts'
import {
	mergeRoomOrder,
	readRoomOrder,
	saveRoomOrder,
} from '../../chat-order.ts'
import { orderedRooms } from '#universal/chat-order.ts'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { useLayoutMeasure, useResourceLifetime } from '../../lib/primitives.ts'

function useStoredIds(key: string | null) {
	const [saved, setSaved] = useState(() => readRoomOrder(key))
	useResourceLifetime(() => {
		function sync(event: StorageEvent) {
			if (event.key === key || event.key === null) setSaved(readRoomOrder(key))
		}
		window.addEventListener('storage', sync)
		return () => window.removeEventListener('storage', sync)
	}, [key])
	return {
		saved,
		latest: () => (key ? readRoomOrder(key) : saved),
		store(next: Array<string>) {
			setSaved(next)
			if (key) saveRoomOrder(key, next)
		},
	}
}

/** The sidebar and the drawer can both be mounted in the same tab. */
export function useCollapsedSections(orderKey: string | null) {
	const hydrated = useHydrated()
	const ids = useStoredIds(orderKey ? orderKey + '.collapsed' : null)
	return {
		collapsed: hydrated ? ids.saved : [],
		toggle(id: string) {
			const current = ids.latest()
			ids.store(
				current.includes(id)
					? current.filter((key) => key !== id)
					: [...current, id],
			)
		},
	}
}

export function useRoomOrder<T extends ChatRoomSummary>(
	key: string | null,
	items: Array<T>,
	layout?: ChatLayout,
) {
	const hydrated = useHydrated()
	const { saved, latest, store } = useStoredIds(key)
	const rooms = orderedRooms(items, hydrated ? saved : [], layout)
	const [dropTarget, setDropTarget] = useState<number | null>(null)
	const [dragged, setDragged] = useState<string | null>(null)
	function move(from: number, to: number) {
		if (from < 0 || from === to || to < 0 || to >= rooms.length) return
		// Reapply the move by identity if another tab saved before its event arrived.
		const current = latest()
		const ids = orderedRooms(items, current, layout).map((room) => room.id)
		const source = ids.indexOf(rooms[from]!.id)
		const target = ids.indexOf(rooms[to]!.id)
		ids.splice(target, 0, ...ids.splice(source, 1))
		store(mergeRoomOrder(current, ids))
	}
	function section(id: string) {
		return layout?.rooms[id]?.sectionId ?? null
	}
	function clearDrag() {
		setDragged(null)
		setDropTarget(null)
	}
	function dragProps(
		index: number,
		transfer?: (source: T, target: T, moved: () => void) => void,
	) {
		const target = rooms[index]!
		const cross = dragged && section(dragged) !== section(target.id)
		const allowed = dragged && (!cross || transfer)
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
				clearDrag()
			},
			onDragOver(event: DragEvent) {
				if (!allowed) return
				event.preventDefault()
				setDropTarget(index)
			},
			onDragLeave(event: DragEvent) {
				if (
					dropTarget === index &&
					!(
						event.relatedTarget instanceof Node &&
						event.currentTarget.contains(event.relatedTarget)
					)
				)
					setDropTarget(null)
			},
			onDrop(event: DragEvent) {
				if (!allowed) return
				event.preventDefault()
				event.stopPropagation()
				const origin = rooms.findIndex((room) => room.id === dragged)
				if (origin >= 0) {
					if (cross)
						transfer?.(rooms[origin]!, target, () => move(origin, index))
					else move(origin, index)
				}
				clearDrag()
			},
		}
	}
	return {
		rooms,
		move,
		dragProps,
		dragged: rooms.find((room) => room.id === dragged),
		clearDrag,
	}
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
	order: {
		rooms: Array<{ name: string }>
		move: (from: number, to: number) => void
	}
	index: number
}) {
	const [requested, setRequested] = useState<number>()
	const trigger = useRef<HTMLElement | null>(null)
	// Reordering a keyed DOM node can drop keyboard focus on the document.
	// Never take it back if the person has moved on while waiting for a save.
	useLayoutMeasure(() => {
		if (requested === index && document.activeElement === document.body)
			trigger.current?.focus()
	}, [requested, index])
	return (
		<Inline gap="xs" wrap={false}>
			<span role="status" css={visuallyHiddenCss}>
				{requested === index
					? `${order.rooms[index]!.name} moved to position ${index + 1} of ${order.rooms.length}.`
					: null}
			</span>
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
						onClick={(event) => {
							if (target < 0 || target >= order.rooms.length) return
							trigger.current = event.detail === 0 ? event.currentTarget : null
							setRequested(target)
							order.move(index, target)
						}}
					>
						{renderIcon(direction === 'up' ? 'chevron-up' : 'chevron-down')}
					</Button>
				)
			})}
		</Inline>
	)
}
