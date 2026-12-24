/** @jsxImportSource @emotion/react */
import { Button } from './button.tsx'
import {
	useCallback,
	useId,
	useRef,
	useState,
	useSyncExternalStore,
	type ReactNode,
} from 'react'
import { useExternalInstanceSync, useLayoutMeasure } from '../lib/primitives.ts'
import { useResponsiveSidebar } from './use-responsive-sidebar.ts'
import { parseSidebarPreferences } from '#universal/sidebar-preferences.ts'
import {
	useSidebarPreferences,
	saveSidebarPreferences,
} from './sidebar-preferences.tsx'
import { colors, spacing } from '#universal/styles/tokens.ts'
import { renderIcon } from './icon.tsx'
import { ResizeSeparator } from './resize-separator.tsx'

const key = 'kody.files.explorer'
const defaults = { width: 232, hidden: false }
let snapshot = defaults,
	serialized: string | null | undefined
const listeners = new Set<() => void>()
function read() {
	if (typeof window === 'undefined') return defaults
	try {
		const value = localStorage.getItem(key)
		if (value !== serialized) {
			serialized = value
			const parsed = value
				? JSON.parse(value)
				: parseSidebarPreferences(document.cookie).explorer
			snapshot = {
				width:
					typeof parsed.width === 'number' && Number.isFinite(parsed.width)
						? Math.max(180, Math.min(360, parsed.width))
						: 232,
				hidden: parsed.hidden === true,
			}
		}
	} catch {
		/* Preferences remain usable when browser storage is unavailable. */
	}
	return snapshot
}
function subscribe(listener: () => void) {
	listeners.add(listener)
	saveSidebarPreferences({ explorer: read() })
	const storage = (event: StorageEvent) => {
		if (event.key === key) {
			saveSidebarPreferences({ explorer: read() })
			listener()
		}
	}
	window.addEventListener('storage', storage)
	return () => {
		listeners.delete(listener)
		window.removeEventListener('storage', storage)
	}
}
function update(changes: Partial<typeof defaults>) {
	snapshot = { ...read(), ...changes }
	saveSidebarPreferences({ explorer: snapshot })
	try {
		const value = JSON.stringify(snapshot)
		localStorage.setItem(key, value)
		serialized = value
	} catch {
		/* Keep the in-memory preference. */
	}
	for (const listener of listeners) listener()
}
export function WorkspaceExplorerLayout({
	sidebar,
	children,
	onVisibilityChange,
	browsing = false,
}: {
	browsing?: boolean
	sidebar: ReactNode
	children: (explorerToggle: ReactNode) => ReactNode
	onVisibilityChange?: (visible: boolean) => void
}) {
	const initial = useSidebarPreferences()
	const preferences = useSyncExternalStore(
		subscribe,
		read,
		() => initial.explorer,
	)
	const responsive = useResponsiveSidebar(
		preferences.hidden,
		'(max-width: 1000px)',
	)
	const hidden = browsing || responsive.collapsed
	const panelId = useId()
	const [mode, setMode] = useState<'pointer' | 'keyboard' | null>(null)
	const flyout = mode !== null
	const [available, setAvailable] = useState(800),
		[dragWidth, setDragWidth] = useState<number | null>(null)
	const panel = useRef<HTMLElement>(null),
		trigger = useRef<HTMLButtonElement>(null)
	const opening = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
		closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	const maximum = Math.max(180, Math.min(360, Math.floor(available * 0.45)))
	// On a phone the explorer opens over the document instead of beside it, so
	// it takes most of the screen and leaves an edge of the document to tap.
	const overlayWidth =
		hidden && available <= 600
			? Math.max(180, Math.min(320, Math.floor(available) - 56))
			: null
	const width =
		overlayWidth ??
		Math.max(180, Math.min(maximum, dragWidth ?? preferences.width))
	const visible = !browsing && (!hidden || flyout)
	const root = useCallback((element: HTMLDivElement | null) => {
		if (!element) return
		const observer = new ResizeObserver(() =>
			setAvailable(element.getBoundingClientRect().width),
		)
		observer.observe(element)
		return () => {
			observer.disconnect()
			clearTimeout(opening.current)
			clearTimeout(closing.current)
		}
	}, [])
	useExternalInstanceSync(() => {
		onVisibilityChange?.(visible)
	}, [visible, onVisibilityChange])

	function close() {
		clearTimeout(opening.current)
		clearTimeout(closing.current)
		setMode(null)
	}
	function reveal(intent = false, keyboard = false) {
		clearTimeout(closing.current)
		clearTimeout(opening.current)
		if (intent)
			opening.current = setTimeout(
				() => setMode((current) => current ?? 'pointer'),
				150,
			)
		else setMode(keyboard ? 'keyboard' : 'pointer')
	}
	useLayoutMeasure(() => {
		const element = panel.current
		if (!element) return
		if (!hidden || browsing) close()
		if (!visible && element.contains(document.activeElement))
			trigger.current?.focus({ preventScroll: true })
		if (visible && hidden && mode === 'keyboard') {
			const first = element.querySelector<HTMLElement>(
				'a[href],button:not(:disabled),input:not(:disabled,[type="hidden"]),[tabindex="0"]',
			)
			;(first ?? element).focus({ preventScroll: true })
		}
	}, [hidden, browsing, visible, mode])
	function closeOnExit(event: React.FocusEvent<HTMLElement>) {
		if (!hidden) return
		const next = event.relatedTarget
		if (next instanceof Element) {
			if (
				panel.current?.contains(next) ||
				next.closest('[role="menu"],[role="dialog"]')
			)
				return
			close()
		} else dismiss()
	}
	function dismiss() {
		clearTimeout(opening.current)
		clearTimeout(closing.current)
		closing.current = setTimeout(() => {
			if (
				panel.current?.contains(document.activeElement) ||
				document.activeElement?.closest('[role="menu"]')
			)
				return
			close()
		}, 300)
	}
	return (
		<div
			ref={root}
			data-explorer-hidden={hidden || undefined}
			data-explorer-browsing={browsing || undefined}
			css={{
				position: 'relative',
				'--workspace-panel-gutter': 'clamp(18px, 3vw, 32px)',
				'&:has(> [data-workspace-media])': {
					'--workspace-panel-gutter': '12px',
				},
				display: 'grid',
				gridTemplateColumns: `${hidden ? 0 : width}px minmax(0,1fr)`,
				transition: 'grid-template-columns 240ms cubic-bezier(.22,1,.36,1)',
				'@media(prefers-reduced-motion:reduce)': { transition: 'none' },
				'& > [aria-label=Document], & > [data-workspace-background]': {
					gridColumn: 2,
				},
				flex: 1,
				minHeight: 0,
				minWidth: 0,
				overflow: 'hidden',
				userSelect: dragWidth === null ? undefined : 'none',
				'& [data-workspace-toolbar]': {
					position: 'relative',
					marginInline: 'calc(-1 * var(--workspace-panel-gutter, 0px))',
					width: 'calc(100% + 2 * var(--workspace-panel-gutter, 0px))',
					paddingInline: spacing.md,
					borderBottom: 0,
					'&::after': {
						content: '""',
						position: 'absolute',
						bottom: 0,
						left: 0,
						right: 0,
						height: 1,
						background: colors.border,
						pointerEvents: 'none',
					},
				},
				'@media(max-width:600px)': {
					gridTemplateColumns: 'minmax(0,1fr)',
					'& > [aria-label=Document], & > [data-workspace-background]': {
						gridColumn: 1,
					},
				},
			}}
			onKeyDown={(event) => {
				if (
					event.key === 'Escape' &&
					hidden &&
					flyout &&
					!event.defaultPrevented
				) {
					event.preventDefault()
					close()
					trigger.current?.focus()
				}
			}}
		>
			{hidden && !browsing && (
				<>
					<div
						aria-hidden="true"
						onPointerEnter={(event) => {
							if (event.pointerType !== 'touch') reveal(true)
						}}
						onPointerLeave={dismiss}
						css={{
							position: 'absolute',
							left: 0,
							top: 0,
							bottom: 0,
							width: 8,
							zIndex: 11,
						}}
					/>
				</>
			)}
			<aside
				ref={panel}
				id={panelId}
				tabIndex={-1}
				aria-label="File explorer"
				inert={!visible}
				onPointerEnter={() => {
					clearTimeout(closing.current)
					clearTimeout(opening.current)
				}}
				onPointerLeave={dismiss}
				onBlurCapture={closeOnExit}
				css={{
					position: hidden ? 'absolute' : 'relative',
					width,
					minWidth: 0,
					minHeight: 0,
					background: colors.background,
					borderInlineEnd: `1px solid ${colors.border}`,
					zIndex: hidden ? 20 : 1,
					...(hidden
						? {
								left: 0,
								top: 0,
								bottom: 0,
								width,
								maxWidth: 'calc(100% - 8px)',
								borderInlineEnd: `1px solid ${colors.border}`,
								borderRadius: '0 8px 8px 0',
								boxShadow: flyout ? '4px 0 16px #0000000d' : '4px 0 16px #0000',
								'@media (prefers-color-scheme: dark)': {
									boxShadow: flyout ? '12px 0 36px #0003' : '12px 0 36px #0000',
								},
								visibility: !browsing && flyout ? 'visible' : 'hidden',
								pointerEvents: !browsing && flyout ? 'auto' : 'none',
								transform: flyout
									? 'translateX(0)'
									: 'translateX(calc(-100% - 8px))',
								transition: `transform 240ms cubic-bezier(.22,1,.36,1), box-shadow 140ms ease, visibility 0s linear ${flyout ? 0 : 240}ms`,
								'@media(prefers-reduced-motion:reduce)': { transition: 'none' },
							}
						: {}),
					'@media(max-width:600px)': hidden
						? {}
						: {
								width: '100%',
								borderInlineEnd: 0,
								borderBottom: `1px solid ${colors.border}`,
								maxHeight: '40dvh',
							},
				}}
			>
				<div
					css={{
						height: '100%',
						boxSizing: 'border-box',
						display: 'flex',
						flexDirection: 'column',
						overflow: 'auto',
						padding: spacing.sm,
						'& > div:first-of-type': { marginInlineEnd: spacing.lg },
					}}
				>
					{sidebar}
				</div>
				<Button
					variant="ghost"
					size="xs"
					iconOnly
					css={{ position: 'absolute', right: 7, top: 10, zIndex: 1 }}
					aria-label={hidden ? 'Keep file explorer open' : 'Hide file explorer'}
					title={hidden ? 'Keep file explorer open' : 'Hide file explorer'}
					onClick={() => {
						responsive.setCollapsed(!hidden, (value) =>
							update({ hidden: value }),
						)
						close()
					}}
				>
					{renderIcon(hidden ? 'sidebar-expand' : 'sidebar-collapse', {
						size: '16px',
					})}
				</Button>
				<ResizeSeparator
					label="Resize file explorer"
					value={width}
					min={180}
					max={maximum}
					reset={() => 232}
					onDrag={(value) => setDragWidth(value)}
					onResize={(value) => update({ width: value })}
					css={{
						position: 'absolute',
						right: -3,
						top: 0,
						bottom: 0,
						width: 6,
						'@media(max-width:600px)': { display: 'none' },
					}}
				/>
			</aside>
			{children(
				hidden && !browsing ? (
					<Button
						ref={trigger}
						variant="ghost"
						size="xs"
						iconOnly
						css={{ flexShrink: 0, background: colors.background }}
						aria-label="Show file explorer"
						title="Show file explorer"
						aria-expanded={flyout}
						aria-controls={panelId}
						onPointerEnter={(event) => {
							if (event.pointerType !== 'touch') reveal(true)
						}}
						onPointerLeave={dismiss}
						onBlur={closeOnExit}
						onClick={(event) => reveal(false, event.detail === 0)}
					>
						{renderIcon('menu', { size: '16px' })}
					</Button>
				) : null,
			)}
		</div>
	)
}
