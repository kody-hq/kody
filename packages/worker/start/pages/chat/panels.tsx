/** @jsxImportSource @emotion/react */
import {
	createContext,
	useCallback,
	useContext,
	useState,
	type CSSProperties,
	type ReactNode,
} from 'react'
import { colors } from '#universal/styles/tokens.ts'
import { ResizeSeparator } from '../../components/resize-separator.tsx'
import { trackChatViewport } from './scroll.ts'
import { singlePaneChat } from './shared.tsx'

const labels = {
	rooms: 'Resize conversations',
	thread: 'Resize thread',
	participants: 'Resize participants',
}
type Panel = keyof typeof labels
type Widths = Partial<Record<Panel, number>>
const key = 'kody.chat.panels'
function readWidths(): Widths {
	const widths: Widths = {}
	try {
		const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
		for (const panel of Object.keys(labels) as Array<Panel>) {
			if (Number.isFinite(saved?.[panel])) widths[panel] = saved[panel]
		}
	} catch {
		// Keep automatic sizing when preferences are unavailable.
	}
	return widths
}
function bounds(min: number, max: number, preferred: number, custom?: number) {
	min = Math.round(min)
	max = Math.max(min, Math.floor(max))
	const value = Math.max(min, Math.min(max, Math.round(custom ?? preferred)))
	return { min, max, value }
}
function sizes(width: number, rem: number, custom: Widths) {
	const rooms = bounds(
		12 * rem,
		Math.min(30 * rem, width * 0.32),
		Math.min(16 * rem, Math.max(12.5 * rem, width * 0.2)),
		custom.rooms,
	)
	// Keep room for the main composer even with both side panels open.
	const remaining = width - rooms.value - 19 * rem
	return {
		rooms,
		thread: bounds(
			18 * rem,
			Math.min(54 * rem, remaining),
			Math.min(width * 0.36, 32 * rem),
			custom.thread,
		),
		participants: bounds(
			13 * rem,
			Math.min(32 * rem, remaining),
			Math.min(18 * rem, Math.max(15 * rem, width * 0.22)),
			custom.participants,
		),
	}
}
const Panels = createContext<{
	limits: ReturnType<typeof sizes>
	resize: (panel: Panel, width?: number) => void
	drag: (panel: Panel, width: number | null) => void
} | null>(null)

// Only the handles and the frame subscribe to pointer movement. The transcript
// and composer keep their state and let CSS lay out the changed widths.
export function ChatFrame({
	children,
	room,
	className,
}: {
	children: ReactNode
	room?: string
	className?: string
}) {
	const [available, setAvailable] = useState<{ width: number; rem: number }>()
	const [saved, setSaved] = useState<Widths>({})
	const [preview, setPreview] = useState<Widths>({})
	const attach = useCallback((node: HTMLElement | null) => {
		if (!node) return
		const release = trackChatViewport(
			node.closest<HTMLElement>('[data-workspace-content]'),
		)
		setSaved(readWidths())
		function measure() {
			if (node)
				setAvailable({
					width: node.clientWidth,
					rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
				})
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(node)
		return () => {
			observer.disconnect()
			release?.()
		}
	}, [])
	const limits = sizes(available?.width ?? 1200, available?.rem ?? 16, {
		...saved,
		...preview,
	})
	function resize(panel: Panel, width?: number) {
		const next = { ...saved, [panel]: width }
		setSaved(next)
		try {
			localStorage.setItem(key, JSON.stringify(next))
		} catch {
			// The selection still lasts for this visit.
		}
	}
	return (
		<Panels
			value={{
				limits,
				resize,
				drag: (panel, width) =>
					setPreview(width === null ? {} : { [panel]: width }),
			}}
		>
			<section
				ref={attach}
				className={className}
				aria-label="Kody Chat"
				data-app-immersive={room ? 'room' : undefined}
				style={
					available
						? ({
								'--chat-rooms': limits.rooms.value + 'px',
								'--chat-thread': limits.thread.value + 'px',
								'--chat-participants': limits.participants.value + 'px',
							} as CSSProperties)
						: undefined
				}
			>
				{children}
			</section>
		</Panels>
	)
}

export function ChatSplitter({ panel }: { panel: Panel }) {
	const panels = useContext(Panels)
	if (!panels) return null
	const left = panel === 'rooms'
	return (
		<ResizeSeparator
			label={labels[panel]}
			side={left ? 'left' : 'right'}
			{...panels.limits[panel]}
			onDrag={(width) => panels.drag(panel, width)}
			onResize={(width) => panels.resize(panel, width)}
			reset={() => panels.resize(panel)}
			css={{
				position: 'absolute',
				insetBlock: 0,
				...(left ? { right: -5 } : { left: 0 }),
				width: left ? 10 : 8,
				zIndex: 2,
				// Keep the visible rule slimmer than its hit area.
				'&:hover, &:active': {
					background: 'transparent',
					'&::after': {
						content: '""',
						position: 'absolute',
						insetBlock: 0,
						left: left ? 4 : 0,
						width: 2,
						background: colors.primaryText,
					},
				},
				'&:focus-visible': {
					outline: `2px solid ${colors.primaryText}`,
					outlineOffset: -2,
				},
				...(panel === 'thread'
					? { [singlePaneChat]: { display: 'none' } }
					: {}),
			}}
		/>
	)
}
