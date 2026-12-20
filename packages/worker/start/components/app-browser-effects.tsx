import { css } from '@tokenami/css'
import { useRef, useState } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { visuallyHiddenCss } from '#universal/styles/style-primitives.ts'
import { colors, transitions } from '#universal/styles/tokens.ts'
import { useResourceLifetime } from '../lib/primitives.ts'

export function AppBrowserEffects() {
	return (
		<>
			<NavigationProgress />
			<PendingPageFade />
		</>
	)
}

/**
 * Dims the page on screen once a navigation has been pending for a while, so
 * the wait is visible without the page being taken away. Held for a minimum
 * time once shown, so it never flickers.
 */
function PendingPageFade() {
	const pending = useRouterState({ select: (state) => state.isLoading })
	const faded = useSpinDelay(pending, { delay: 1000, minDuration: 300 })
	useResourceLifetime(() => {
		if (!faded) return () => {}
		document.documentElement.setAttribute('data-route-pending', '')
		return () => document.documentElement.removeAttribute('data-route-pending')
	}, [faded])
	// The dimming is visual only; this announces the same wait.
	return (
		<span role="status" {...css(visuallyHiddenCss)}>
			{faded ? 'Loading' : ''}
		</span>
	)
}

/**
 * True once `loading` has lasted `delay`, and then for at least `minDuration`.
 * Same contract as npm's spin-delay, which ships only a UMD build that the
 * Workers server render cannot load.
 */
function useSpinDelay(
	loading: boolean,
	{ delay, minDuration }: { delay: number; minDuration: number },
) {
	const [shown, setShown] = useState(false)
	const shownAt = useRef(0)
	useResourceLifetime(() => {
		if (loading === shown) return () => {}
		const timeout = setTimeout(
			() => {
				if (loading) shownAt.current = Date.now()
				setShown(loading)
			},
			loading
				? delay
				: Math.max(0, minDuration - (Date.now() - shownAt.current)),
		)
		return () => clearTimeout(timeout)
	}, [loading, shown, delay, minDuration])
	return shown
}

function NavigationProgress() {
	const pending = useRouterState({ select: (state) => state.isLoading })
	const [phase, setPhase] = useState<
		'hidden' | 'loading' | 'complete' | 'fading'
	>('hidden')
	const shownAt = useRef<number | null>(null)
	useResourceLifetime(() => {
		const timeouts: Array<ReturnType<typeof setTimeout>> = []
		function after(delay: number, callback: () => void) {
			timeouts.push(setTimeout(callback, delay))
		}
		function show() {
			shownAt.current ??= Date.now()
			setPhase('loading')
		}
		if (pending) {
			if (shownAt.current === null) after(500, show)
			else show()
		} else if (shownAt.current !== null) {
			after(Math.max(0, 200 - (Date.now() - shownAt.current)), () => {
				setPhase('complete')
				after(200, () => {
					setPhase('fading')
					after(200, () => {
						shownAt.current = null
						setPhase('hidden')
					})
				})
			})
		}
		return () => timeouts.forEach(clearTimeout)
	}, [pending])
	if (phase === 'hidden') return null
	const loading = phase === 'loading'
	return (
		<div
			aria-hidden="true"
			data-navigation-progress
			{...css({
				'--position': 'fixed',
				'--top': '0',
				'--left': '0',
				'--width': '100%',
				'--height': '3px',
				'--z-index': 9999,
				'--pointer-events': 'none',
				'--background-color': 'transparent',
			})}
		>
			<div
				{...css({
					'--height': '100%',
					'--width': '100%',
					'--transform': loading ? 'scaleX(0.92)' : 'scaleX(1)',
					'--transform-origin': 'left',
					'--background-color': colors.primary,
					'--opacity': phase === 'fading' ? 0 : 1,
					'--transition': loading
						? `transform 12s cubic-bezier(0.08, 0.65, 0.2, 1), opacity 400ms ${transitions.easeOut}`
						: `transform 200ms ${transitions.easeOut}, opacity 200ms ${transitions.easeOut}`,
					'--starting_transform': 'scaleX(0)',
					'--starting_opacity': 0,
					'--reduce-motion_transition': 'none',
				})}
			/>
		</div>
	)
}
