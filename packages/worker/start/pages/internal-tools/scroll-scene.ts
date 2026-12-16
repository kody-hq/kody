import type { RefCallback } from 'react'

/**
 * Scroll-driven scenes for the internal tools story.
 *
 * A scene is a tall element with a sticky stage inside. One shared
 * requestAnimationFrame loop writes `--p` (0 → 1 across the scene's scroll
 * range) onto each registered element that is near the viewport. All motion
 * is plain CSS math on `--p`, so the browser does the interpolation and
 * hydration never moves anything. Server HTML renders the finished state
 * (`--p: 1` via CSS default) so the page reads correctly without JS, and
 * reduced-motion visitors get the finished state too.
 */
type Scene = { node: HTMLElement; last: number; mode: SceneMode }
type SceneMode = 'pin' | 'pass'

const scenes = new Set<Scene>()
let frame = 0
let listening = false

function measure(scene: Scene) {
	const rect = scene.node.getBoundingClientRect()
	const vh = window.innerHeight
	let p: number
	if (scene.mode === 'pin') {
		// 0 when the scene's top meets the viewport top, 1 when its bottom does.
		const range = Math.max(1, rect.height - vh)
		p = -rect.top / range
	} else {
		// 0 when the element enters at the bottom, 1 when it leaves at the top.
		p = (vh - rect.top) / (vh + rect.height)
	}
	p = Math.min(1, Math.max(0, p))
	// Skip sub-pixel writes so idle frames cost no style recalculation.
	if (Math.abs(p - scene.last) < 0.0005) return
	scene.last = p
	scene.node.style.setProperty('--p', p.toFixed(4))
}

function tick() {
	frame = 0
	for (const scene of scenes) measure(scene)
}

function schedule() {
	if (frame) return
	frame = requestAnimationFrame(tick)
}

function listen() {
	if (listening) return
	listening = true
	window.addEventListener('scroll', schedule, { passive: true })
	window.addEventListener('resize', schedule, { passive: true })
}

function unlisten() {
	if (!listening || scenes.size > 0) return
	listening = false
	window.removeEventListener('scroll', schedule)
	window.removeEventListener('resize', schedule)
	if (frame) cancelAnimationFrame(frame)
	frame = 0
}

export function whileMediaMatches(query: string, start: () => () => void) {
	const media = window.matchMedia(query)
	let stop: (() => void) | undefined
	const sync = () => {
		stop?.()
		stop = media.matches ? start() : undefined
	}
	sync()
	media.addEventListener('change', sync)
	return () => {
		media.removeEventListener('change', sync)
		stop?.()
	}
}

export const allowMotion = '(prefers-reduced-motion: no-preference)'

/** Stacked tablet stages need more vertical room than the desktop layout. */
const allowPin =
	allowMotion +
	' and (min-height: 44rem) and ((width > 1024px) or (height >= 54rem) or (width <= 640px))'

export function sceneRef(
	mode: SceneMode = 'pin',
	extraMedia?: string,
): RefCallback<HTMLElement> {
	const media = mode === 'pin' ? allowPin : allowMotion
	const query = extraMedia ? `${media} and ${extraMedia}` : media
	return (node) => {
		if (!node) return
		return whileMediaMatches(query, () => {
			node.dataset.live = 'true'
			const scene: Scene = { node, last: -1, mode }
			scenes.add(scene)
			listen()
			measure(scene)
			return () => {
				scenes.delete(scene)
				delete node.dataset.live
				node.style.removeProperty('--p')
				unlisten()
			}
		})
	}
}
