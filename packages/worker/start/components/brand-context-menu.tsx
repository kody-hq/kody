/** @jsxImportSource @emotion/react */
import {
	Suspense,
	lazy,
	useCallback,
	useRef,
	useState,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
} from 'react'

type BrandContextMenuProps = {
	children: ReactNode
}

const BrandContextMenuPopover = lazy(() =>
	import('./brand-context-menu-popover.tsx').then((module) => ({
		default: module.BrandContextMenuPopover,
	})),
)

/**
 * TanStack-style brand context menu: right-click (or the context-menu key)
 * on the mark or the wordmark opens a popover that previews every logo, mark,
 * and app-icon variant. A row downloads its SVG (or the PNG when that is the
 * only format); the trailing chip downloads the PNG. Left click on the child
 * still navigates home.
 */
export function BrandContextMenu({ children }: BrandContextMenuProps) {
	const rootRef = useRef<HTMLDivElement>(null)
	const [open, setOpen] = useState(false)
	const [coords, setCoords] = useState({ x: 0, y: 0 })

	const close = useCallback((options?: { restoreFocus?: boolean }) => {
		setOpen(false)
		if (options?.restoreFocus) {
			const focusTarget = rootRef.current?.querySelector<HTMLElement>(
				'a, button, [tabindex]:not([tabindex="-1"])',
			)
			focusTarget?.focus()
		}
	}, [])

	function openAt(clientX: number, clientY: number) {
		// Sit just below the pointer; the popover callback clamps to the viewport.
		setCoords({ x: clientX, y: clientY + 4 })
		setOpen(true)
	}

	function onContextMenu(event: ReactMouseEvent) {
		event.preventDefault()
		event.stopPropagation()
		openAt(event.clientX, event.clientY)
	}

	function onKeyDown(event: ReactKeyboardEvent) {
		if (
			event.key === 'ContextMenu' ||
			(event.shiftKey && event.key === 'F10')
		) {
			event.preventDefault()
			const rect = rootRef.current?.getBoundingClientRect()
			if (!rect) return
			openAt(rect.left + rect.width / 2, rect.bottom)
		}
	}

	return (
		<div
			ref={rootRef}
			onContextMenu={onContextMenu}
			onKeyDown={onKeyDown}
			css={{ display: 'inline-flex' }}
		>
			{children}
			{open ? (
				<Suspense fallback={null}>
					<BrandContextMenuPopover
						rootRef={rootRef}
						coords={coords}
						onCoordsChange={setCoords}
						onClose={close}
					/>
				</Suspense>
			) : null}
		</div>
	)
}
