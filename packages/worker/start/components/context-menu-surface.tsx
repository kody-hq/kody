/** @jsxImportSource @emotion/react */
import {
	createContext,
	useContext,
	useCallback,
	useRef,
	useState,
	type ReactNode,
	type DragEventHandler,
} from 'react'
import { createTouchHold } from './touch-hold.ts'
import { Menu, MenuContent, MenuItem } from './menu.tsx'

export type ContextAction = {
	id: string
	label: string
	run: () => void | Promise<void>
	disabled?: boolean
	danger?: boolean
}

const ContextMenuOpener = createContext<
	((target: HTMLButtonElement) => void) | null
>(null)

export function ContextMenuButton({
	label,
	children,
	className,
	disabled,
	onDragStart,
	onDragEnd,
}: {
	label: string
	children: ReactNode
	className?: string
	disabled?: boolean
	onDragStart?: DragEventHandler<HTMLButtonElement>
	onDragEnd?: DragEventHandler<HTMLButtonElement>
}) {
	const open = useContext(ContextMenuOpener)
	return (
		// oxlint-disable-next-line kody-custom/prefer-shared-button -- draggable menu-opener primitive; the caller styles it through className
		<button
			type="button"
			disabled={disabled}
			className={className}
			aria-label={label}
			title={label}
			aria-haspopup="menu"
			draggable={Boolean(onDragStart)}
			onDragStart={onDragStart}
			onDragEnd={onDragEnd}
			onClick={(event) => open?.(event.currentTarget)}
		>
			{children}
		</button>
	)
}

/** Shared mouse, touch, and keyboard invocation. Editable fields retain native menus. */
export function ContextMenuSurface({
	children,
	resolve,
	allowTextEditing = false,
	label = 'Context actions',
	live = false,
}: {
	children: ReactNode
	allowTextEditing?: boolean | ((target: Element) => boolean)
	label?: string | ((target: Element) => string)
	/**
	 * Resolve again on every render while the menu is open, so its actions
	 * follow the data. `resolve` must be free of side effects.
	 */
	live?: boolean
	resolve: (
		target: Element,
		point?: { x: number; y: number },
	) => Array<ContextAction> | undefined
}) {
	const trigger = useRef<HTMLElement | null>(null)
	const [hold] = useState(createTouchHold)
	const suppressClick = useRef<{ until: number; target: Element } | null>(null)
	const [open, setOpen] = useState<{
		anchor: { getBoundingClientRect: () => DOMRect }
		container: HTMLElement | null
		target: Element
		actions: Array<ContextAction>
		label: string
	} | null>(null)
	const actions = open && (live ? resolve(open.target) : open.actions)
	// The target is gone, for example its row was deleted. Forget it, so the
	// menu does not reopen by itself if the row comes back.
	if (open && !actions) setOpen(null)
	const cancelHoldOnDetach = useCallback(
		(node: HTMLDivElement | null) => (node ? hold.cancel : undefined),
		[hold],
	)
	function actionsAt(
		target: EventTarget | null,
		fromContextMenu = false,
		point?: { x: number; y: number },
	) {
		if (
			!(target instanceof Element) ||
			target.closest(
				'input:not([data-context-menu-input]), select, [role="menu"]',
			)
		)
			return
		const allowEditingContext =
			typeof allowTextEditing === 'function'
				? allowTextEditing(target)
				: allowTextEditing
		if (
			!(fromContextMenu && allowEditingContext) &&
			target.closest('textarea, [contenteditable="true"]')
		)
			return
		const actions = resolve(target, point)
		return actions?.length ? actions : undefined
	}
	function show(
		target: Element,
		x: number,
		y: number,
		actions: Array<ContextAction>,
	) {
		const nearest = target.closest<HTMLElement>(
			'a, button, input[data-context-menu-input], [tabindex]',
		)
		// A plain cell of a table row has no focusable ancestor inside the row.
		// Return focus to the row's own link, not to the scroll region around it.
		const row = target.closest<HTMLElement>('tr')
		trigger.current =
			(row && !(nearest && row.contains(nearest))
				? row.querySelector<HTMLElement>('a, button')
				: null) ??
			nearest ??
			null
		setOpen({
			anchor: { getBoundingClientRect: () => new DOMRect(x, y, 0, 0) },
			container: target.closest<HTMLElement>('dialog, [popover], :fullscreen'),
			target,
			actions,
			label: typeof label === 'function' ? label(target) : label,
		})
	}
	return (
		<ContextMenuOpener
			value={(target) => {
				const actions = resolve(target)
				if (!actions?.length) return
				const box = target.getBoundingClientRect()
				show(target, box.left, box.bottom + 4, actions)
			}}
		>
			<div
				ref={cancelHoldOnDetach}
				css={{
					display: 'contents',
					'& [data-workspace-item], & [data-page-block-id], & input[data-context-menu-input]':
						{
							WebkitTouchCallout: 'none',
						},
					'& input, & textarea, & select, & [contenteditable="true"]': {
						WebkitTouchCallout: 'default',
					},
				}}
				onContextMenu={(event) => {
					const actions = actionsAt(event.target, true, {
						x: event.clientX,
						y: event.clientY,
					})
					if (!actions) return
					event.preventDefault()
					event.stopPropagation()
					hold.cancel()
					show(event.target as Element, event.clientX, event.clientY, actions)
				}}
				onKeyDown={(event) => {
					if (
						event.key !== 'ContextMenu' &&
						!(event.shiftKey && event.key === 'F10')
					)
						return
					const actions = actionsAt(event.target, true)
					if (!actions) return
					event.preventDefault()
					event.stopPropagation()
					const box = (event.target as Element).getBoundingClientRect()
					show(event.target as Element, box.left, box.bottom, actions)
				}}
				onPointerDown={(event) => {
					if (event.pointerType !== 'touch') return
					hold.cancel()
					if (!event.isPrimary) return
					const actions = actionsAt(event.target, false, {
						x: event.clientX,
						y: event.clientY,
					})
					if (!actions) return
					event.stopPropagation()
					const target = event.target as Element
					const { pointerId, clientX: x, clientY: y } = event
					hold.start(pointerId, x, y, () => {
						suppressClick.current = { until: Date.now() + 1000, target }
						show(target, x, y, actions)
					})
				}}
				onPointerMove={(event) =>
					hold.move(event.pointerId, event.clientX, event.clientY)
				}
				onPointerUp={hold.cancel}
				onPointerCancel={hold.cancel}
				onClickCapture={(event) => {
					const pending = suppressClick.current
					const target = event.target as Element
					if (
						pending &&
						pending.until > Date.now() &&
						(pending.target.contains(target) ||
							target.contains(pending.target)) &&
						!target.closest('[role="menu"]')
					) {
						event.preventDefault()
						event.stopPropagation()
						suppressClick.current = null
					}
				}}
			>
				{children}
				<Menu
					open={!!open}
					onOpenChange={(next) => {
						if (!next) setOpen(null)
					}}
				>
					<MenuContent
						scopeHotkeys
						container={open?.container ?? undefined}
						anchor={open?.anchor}
						sideOffset={0}
						aria-label={open?.label ?? 'Context actions'}
						finalFocus={(type) => {
							if (type !== 'keyboard') return false
							// Only return focus that is still inside the menu. An action that
							// opened a modal dialog or moved focus elsewhere keeps it there.
							const focused = document.activeElement
							if (
								focused &&
								focused !== document.body &&
								!focused.closest('[role="menu"]')
							) {
								return false
							}
							const triggerEl = trigger.current
							if (
								Array.from(
									document.querySelectorAll('[data-modal-dialog]'),
								).some((dialog) => !triggerEl || !dialog.contains(triggerEl))
							) {
								return false
							}
							return triggerEl
						}}
						css={{ minWidth: 180 }}
					>
						{actions?.map((action) => (
							<MenuItem
								key={action.id}
								disabled={action.disabled}
								tone={action.danger ? 'danger' : 'default'}
								onClick={() => void action.run()}
							>
								{action.label}
							</MenuItem>
						))}
					</MenuContent>
				</Menu>
			</div>
		</ContextMenuOpener>
	)
}
