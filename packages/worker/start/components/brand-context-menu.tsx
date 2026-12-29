/** @jsxImportSource @emotion/react */
import {
	Component,
	Suspense,
	lazy,
	useCallback,
	useRef,
	useState,
	type ComponentType,
	type KeyboardEvent as ReactKeyboardEvent,
	type MouseEvent as ReactMouseEvent,
	type ReactNode,
	type RefObject,
} from 'react'
import { createClientOnlyFn } from '@tanstack/react-start'
import { toast } from '#client/toast.ts'
import { useResourceLifetime } from '../lib/primitives.ts'

type BrandContextMenuProps = {
	children: ReactNode
}

// The logo renders on the server. Its menu opens only on browser input.
const loadBrandContextMenuPopover = createClientOnlyFn(() =>
	import('./brand-context-menu-popover.tsx').then((module) => ({
		default: module.BrandContextMenuPopover,
	})),
)

let BrandContextMenuPopover: ComponentType<{
	rootRef: RefObject<HTMLDivElement | null>
	coords: { x: number; y: number }
	onCoordsChange: (coords: { x: number; y: number }) => void
	onClose: (options?: { restoreFocus?: boolean }) => void
}> = lazy(loadBrandContextMenuPopover)

class LazyPopoverBoundary extends Component<
	{ onError: () => void; children: ReactNode },
	{ failed: boolean }
> {
	override state = { failed: false }

	static getDerivedStateFromError() {
		return { failed: true }
	}

	override componentDidCatch() {
		this.props.onError()
	}

	override render() {
		if (this.state.failed) return null
		return this.props.children
	}
}

function PendingBrandMenuDismiss({
	rootRef,
	onClose,
}: {
	rootRef: RefObject<HTMLDivElement | null>
	onClose: (options?: { restoreFocus?: boolean }) => void
}) {
	useResourceLifetime(() => {
		function onKeyDown(event: KeyboardEvent) {
			if (event.key !== 'Escape') return
			event.preventDefault()
			onClose({ restoreFocus: true })
		}
		function onPointerDown(event: PointerEvent) {
			const target = event.target
			if (target instanceof Node && rootRef.current?.contains(target)) return
			onClose()
		}
		window.addEventListener('keydown', onKeyDown)
		window.addEventListener('pointerdown', onPointerDown)
		return () => {
			window.removeEventListener('keydown', onKeyDown)
			window.removeEventListener('pointerdown', onPointerDown)
		}
	}, [onClose, rootRef])
	return null
}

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

	const handlePopoverLoadError = useCallback(() => {
		BrandContextMenuPopover = lazy(loadBrandContextMenuPopover)
		setOpen(false)
		toast.error('Could not load brand menu. Reload the page or try again.')
	}, [])

	return (
		<div
			ref={rootRef}
			onContextMenu={onContextMenu}
			onKeyDown={onKeyDown}
			css={{ display: 'inline-flex' }}
		>
			{children}
			{open ? (
				<LazyPopoverBoundary onError={handlePopoverLoadError}>
					<Suspense
						fallback={
							<PendingBrandMenuDismiss rootRef={rootRef} onClose={close} />
						}
					>
						<BrandContextMenuPopover
							rootRef={rootRef}
							coords={coords}
							onCoordsChange={setCoords}
							onClose={close}
						/>
					</Suspense>
				</LazyPopoverBoundary>
			) : null}
		</div>
	)
}
