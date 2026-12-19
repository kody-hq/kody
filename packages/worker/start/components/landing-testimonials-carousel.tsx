/** @jsxImportSource @emotion/react */
import { useCallback, useState } from 'react'
import { Button } from './button.tsx'
import { uiState, uiContext, sendUiEvent } from '#client/ui-actor.ts'
import { createActor } from 'xstate'
import {
	landingPointerState,
	type LandingPointerState,
} from '#client/routes/landing-pointer-state.ts'
import { publicAsset } from '../public-assets.ts'
import { SiteLink } from './site-link.tsx'
import { isElementNearViewport } from '#client/deferred-turnstile.ts'
import { revealRef } from './reveal.ts'
import {
	landingTestimonials,
	testimonialAttribution,
	testimonialInitials,
	testimonialStoryHref,
	type LandingTestimonial,
} from '#universal/landing-testimonials.ts'
import { renderIcon } from './icon.tsx'
import {
	TESTIMONIALS_LAP_MS,
	appendFlickSample,
	classifyPointerIntent,
	finishPointerGesture,
	listLanePlacements,
	parkUnusedLaneCards,
	placeLaneCard,
	stepFlickCoast,
	wrapPagerIndex,
	wrapUnitInterval,
} from '#client/routes/landing-testimonials-motion.ts'

/** Start with a readable list, then enhance it with motion or a manual pager. */
export function LandingTestimonialsCarousel() {
	const [first, setFirst] = useState(0)
	const items = [...landingTestimonials.entries()]
	const armFade = useCallback((node: HTMLDivElement | null) => {
		if (!node) return
		const controller = new AbortController()
		armTestimonialsEnhance(node, controller.signal, setFirst)
		return () => controller.abort()
	}, [])

	return (
		<div
			className="landing-testimonials-marquee"
			role="group"
			aria-label="Testimonials"
			ref={revealRef()}
		>
			<div className="landing-testimonials-nav">
				<Button
					size="sm"
					variant="secondary"
					type="button"
					className="landing-testimonials-toggle"
					aria-label="Pause testimonials"
				>
					Pause
				</Button>
				<Button
					size="sm"
					variant="secondary"
					iconOnly
					type="button"
					className="landing-testimonials-nav-button"
					data-direction="prev"
					aria-label="Previous testimonial"
				>
					{renderChevron('prev')}
				</Button>
				<Button
					size="sm"
					variant="secondary"
					iconOnly
					type="button"
					className="landing-testimonials-nav-button"
					data-direction="next"
					aria-label="Next testimonial"
				>
					{renderChevron('next')}
				</Button>
				<span className="visually-hidden" role="status" aria-atomic="true" />
			</div>
			<div className="landing-testimonials-fade" ref={armFade}>
				<div className="landing-testimonials-track">
					{[...items.slice(first), ...items.slice(0, first)].map(
						([index, item]) => renderTestimonialCard(item, index),
					)}
				</div>
			</div>
		</div>
	)
}

function armTestimonialsEnhance(
	scroller: HTMLElement,
	signal: AbortSignal,
	setFirst: (index: number) => void,
) {
	const root = scroller.closest('.landing-testimonials-marquee')
	const track = scroller.querySelector('.landing-testimonials-track')
	if (!(root instanceof HTMLElement) || !(track instanceof HTMLElement)) return
	const cards = [
		...track.querySelectorAll<HTMLElement>('.landing-testimonial-card'),
	]
	const previous = root.querySelector<HTMLButtonElement>(
		'[data-direction="prev"]',
	)
	const next = root.querySelector<HTMLButtonElement>('[data-direction="next"]')
	const toggle = root.querySelector<HTMLButtonElement>(
		'.landing-testimonials-toggle',
	)
	const status = root.querySelector<HTMLElement>('[role="status"]')
	if (!previous || !next || !toggle || !status || cards.length === 0) return

	const preference = matchMedia('(prefers-reduced-motion: reduce)')
	// Read the native strip once, before data-mode replaces its scroll layout.
	// Later preference changes use the live selection or the focused link.
	const initialScroll = track.scrollLeft
	let index = 0
	if (initialScroll > 0 && cards[0] && cards[1]) {
		const stride = cards[1].offsetLeft - cards[0].offsetLeft
		if (stride > 0)
			index = Math.min(cards.length - 1, Math.round(initialScroll / stride))
	}
	let paused = initialScroll > 0 || root.contains(document.activeElement)
	let motion: ReturnType<typeof armTestimonialsMotion> | undefined

	const setPaused = (value: boolean) => {
		paused = value
		motion?.setPlaying(!paused)
		const action = paused ? 'Resume' : 'Pause'
		if (toggle.textContent === action) return
		toggle.textContent = action
		toggle.setAttribute('aria-label', `${action} testimonials`)
	}

	const show = (position: number) => {
		index = wrapPagerIndex(position, cards.length)
		if (motion) motion.center(index)
		else {
			for (const [i, card] of cards.entries()) card.hidden = i !== index
		}
	}

	const navigate = (delta: number) => {
		setPaused(true)
		const focused = document.activeElement
		const fromLink =
			focused instanceof HTMLAnchorElement && track.contains(focused)
		show((motion?.currentIndex() ?? index) + delta)
		const card = cards[index]
		if (!card) return
		if (fromLink) {
			const story = focused.classList.contains('landing-testimonial-story')
				? card.querySelector<HTMLAnchorElement>('.landing-testimonial-story')
				: null
			const link = story ?? card.querySelector('a')
			link?.focus()
		} else {
			// After Previous or Next, Tab enters the selected quote and visits
			// every original once. Autoplay never rearranges the reading order.
			setFirst(index)
		}
		// Announce only explicit navigation, never each frame of the moving strip.
		status.textContent = `Testimonial ${index + 1} of ${cards.length} from ${landingTestimonials[index]?.name}`
	}

	const changeMode = () => {
		// The media query must not hide a focused link before we can preserve it.
		const focused = cards.findIndex((card) =>
			card.contains(document.activeElement),
		)
		index = focused >= 0 ? focused : (motion?.currentIndex() ?? index)
		motion?.dispose()
		motion = undefined
		if (preference.matches && document.activeElement === toggle)
			previous.focus()
		root.dataset.mode = preference.matches ? 'manual' : 'motion'
		if (!preference.matches) {
			for (const card of cards) card.hidden = false
			motion = armTestimonialsMotion(scroller, track, cards, () =>
				setPaused(true),
			)
		}
		show(index)
		setPaused(paused)
	}

	previous.addEventListener('click', () => navigate(-1), { signal })
	next.addEventListener('click', () => navigate(1), { signal })
	toggle.addEventListener('click', () => setPaused(!paused), { signal })
	root.addEventListener(
		'keydown',
		(event) => {
			if (
				event.defaultPrevented ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey ||
				event.shiftKey
			)
				return
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
			event.preventDefault()
			navigate(event.key === 'ArrowLeft' ? -1 : 1)
		},
		{ signal },
	)
	root.addEventListener(
		'focusin',
		(event) => {
			const target = event.target
			if (!(target instanceof HTMLElement)) return
			// Pointer focus precedes the toggle's click. Keep that click's action intact.
			if (target === toggle && !target.matches(':focus-visible')) return
			setPaused(true)
			const focused = cards.findIndex((card) => card.contains(target))
			if (focused < 0) return
			// Record the selection for Tab even while a press defers centering.
			if (motion?.pointerActive()) index = focused
			else show(focused)
		},
		{ signal },
	)

	root.setAttribute('aria-roledescription', 'carousel')
	changeMode()
	if (index > 0) {
		// Let hydration finish attaching the original list before reordering
		// its tab stops. If the reader is already inside, wait until they leave.
		requestAnimationFrame(() => {
			if (signal.aborted) return
			if (!track.contains(document.activeElement)) return setFirst(index)
			const onLeave = (event: FocusEvent) => {
				if (
					event.relatedTarget instanceof Node &&
					track.contains(event.relatedTarget)
				)
					return
				track.removeEventListener('focusout', onLeave)
				setFirst(index)
			}
			track.addEventListener('focusout', onLeave, { signal })
		})
	}
	preference.addEventListener('change', changeMode, { signal })
	signal.addEventListener(
		'abort',
		() => {
			motion?.dispose()
			for (const card of cards) card.hidden = false
			root.removeAttribute('aria-roledescription')
			delete root.dataset.mode
		},
		{ once: true },
	)
}

function armTestimonialsMotion(
	scroller: HTMLElement,
	track: HTMLElement,
	cards: Array<HTMLElement>,
	pause: () => void,
) {
	const controller = new AbortController()
	const { signal } = controller
	let playing = false
	let stride = 0
	let cardWidth = 0
	let viewportWidth = 0
	const seamClones: Array<HTMLElement> = []
	let inView = isElementNearViewport(scroller, '0px')
	let hover =
		scroller.matches(':hover') &&
		matchMedia('(hover: hover) and (pointer: fine)').matches
	let lastTs = 0
	let raf = 0
	let offset = 0
	const gesture = createActor(landingPointerState).start()
	let coastVelocity = 0
	let suppressClick = false
	// A vertical scroll hands off the gesture before the physical press ends.
	let pressedPointerId: number | undefined
	let focusFrame = 0

	// Step from the nearest quote even when the reader pauses mid-swipe.
	function currentIndex() {
		if (!stride) return 0
		return wrapPagerIndex(
			Math.round((offset + (viewportWidth - cardWidth) / 2) / stride),
			cards.length,
		)
	}

	function center(index: number) {
		offset = index * stride - (viewportWidth - cardWidth) / 2
		apply()
	}

	function measure() {
		const first = cards[0]
		if (!first) return
		cardWidth = first.getBoundingClientRect().width
		const laneGap = getComputedStyle(track)
			.getPropertyValue('--lane-gap')
			.trim()
		const gapValue = Number.parseFloat(laneGap) || 0
		const rootFontSize =
			Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
			16
		const gap = laneGap.endsWith('rem') ? gapValue * rootFontSize : gapValue
		stride = cardWidth + gap
		viewportWidth = scroller.clientWidth
	}

	// A wide viewport can show both ends of the same quote. Only its original
	// should be reachable by keyboard, pointer focus or assistive technology.
	function takeSeamClone(source: HTMLElement, itemIndex: number, slot: number) {
		const existing = seamClones[slot]
		if (existing?.dataset.index === String(itemIndex)) return existing
		const node = source.cloneNode(true) as HTMLElement
		node.dataset.seam = 'true'
		node.dataset.index = String(itemIndex)
		node.setAttribute('aria-hidden', 'true')
		node.inert = true
		if (existing) existing.replaceWith(node)
		else track.append(node)
		seamClones[slot] = node
		return node
	}

	function apply() {
		if (stride <= 0 || viewportWidth <= 0) return
		const count = cards.length
		const totalWidth = count * stride
		offset = wrapUnitInterval(offset, totalWidth)
		const placements = listLanePlacements({
			count,
			stride,
			cardWidth,
			offset,
			viewportWidth,
		})
		const used = new Set<HTMLElement>()
		let seamSlot = 0
		for (const placement of placements) {
			const source = cards[placement.itemIndex]
			if (!source) continue
			const node = placement.seam
				? takeSeamClone(source, placement.itemIndex, seamSlot++)
				: source
			placeLaneCard(node, placement.x)
			used.add(node)
		}
		parkUnusedLaneCards(cards, used)
		parkUnusedLaneCards(seamClones, used)
	}

	function pointerActive() {
		return uiState<LandingPointerState>(gesture.getSnapshot()).status !== 'idle'
	}

	function schedule() {
		if (
			signal.aborted ||
			!inView ||
			pointerActive() ||
			(!coastVelocity && (!playing || hover))
		) {
			cancelAnimationFrame(raf)
			raf = 0
			lastTs = 0
		} else if (!raf) raf = requestAnimationFrame(frame)
	}

	function setPlaying(value: boolean) {
		playing = value
		coastVelocity = 0
		schedule()
	}

	function frame(now: number) {
		raf = 0
		const dt = lastTs ? Math.min(now - lastTs, 48) : 0
		lastTs = now
		if (coastVelocity !== 0) {
			const stepped = stepFlickCoast({ offset, velocity: coastVelocity, dt })
			offset = stepped.offset
			coastVelocity = stepped.velocity
		} else {
			offset += ((cards.length * stride) / TESTIMONIALS_LAP_MS) * dt
		}
		apply()
		schedule()
	}

	function onWheel(event: WheelEvent) {
		const horizontal = event.shiftKey ? event.deltaY : event.deltaX
		if (horizontal === 0) return
		if (!event.shiftKey && Math.abs(event.deltaX) < Math.abs(event.deltaY)) {
			return
		}
		event.preventDefault()
		pause()
		offset += horizontal
		apply()
	}

	function recordPointerSamples(event: PointerEvent) {
		const current = uiState<LandingPointerState>(gesture.getSnapshot())
		if (current.status === 'idle') return
		const coalesced =
			typeof event.getCoalescedEvents === 'function'
				? event.getCoalescedEvents()
				: []
		let samples = current.samples
		for (const entry of coalesced.length > 0 ? coalesced : [event]) {
			samples = appendFlickSample(samples, {
				t: entry.timeStamp,
				x: entry.clientX,
			})
		}
		sendUiEvent(gesture, {
			...({
				type: 'SAMPLE',
				data: uiContext({ ...current, samples }).data,
			} as Parameters<typeof gesture.send>[0]),
			requestId: event.pointerId,
		})
	}

	function captureScrollerPointer(id: number) {
		if (!scroller.isConnected || scroller.hasPointerCapture(id)) return
		scroller.setPointerCapture(id)
	}

	function releaseCapturedPointer(id: number) {
		if (!scroller.isConnected || !scroller.hasPointerCapture(id)) return
		scroller.releasePointerCapture(id)
	}

	function beginHorizontalDrag(event: PointerEvent) {
		const current = uiState<LandingPointerState>(gesture.getSnapshot())
		if (
			current.status !== 'pending' ||
			!sendUiEvent(gesture, {
				...({
					type: 'DRAG',
					data: uiContext({ ...current, status: 'drag' }).data,
				} as Parameters<typeof gesture.send>[0]),
				requestId: event.pointerId,
			})
		)
			return
		suppressClick = true
		captureScrollerPointer(event.pointerId)
	}

	function releaseGesture(pointerId: number) {
		sendUiEvent(gesture, {
			...({
				type: 'RELEASE',
				data: uiContext({ status: 'idle' }).data,
			} as Parameters<typeof gesture.send>[0]),
			requestId: pointerId,
		})
		releaseCapturedPointer(pointerId)
		// Resume may have been requested while the pointer blocked playback.
		schedule()
	}

	function endPointerGesture(event: PointerEvent) {
		const current = uiState<LandingPointerState>(gesture.getSnapshot())
		if (current.status === 'idle' || current.pointerId !== event.pointerId)
			return
		releaseGesture(event.pointerId)
		if (event.type === 'pointercancel') return
		const finished = finishPointerGesture({
			startX: current.startX,
			startY: current.startY,
			lastX: current.lastX,
			endX: event.clientX,
			endY: event.clientY,
			endT: event.timeStamp,
			samples: current.samples,
			dragging: current.status === 'drag',
		})
		if (!finished.dragging) return
		suppressClick = true
		if (finished.offsetDelta !== 0) {
			offset += finished.offsetDelta
			apply()
		}
		coastVelocity = finished.coastVelocity
		schedule()
	}

	function onPointerDown(event: PointerEvent) {
		if (event.pointerType === 'mouse' && event.button !== 0) return
		if (uiState<LandingPointerState>(gesture.getSnapshot()).status !== 'idle')
			return
		if (
			!sendUiEvent(gesture, {
				...({
					type: 'POINTER_DOWN',
					data: uiContext({
						status: 'pending',
						pointerId: event.pointerId,
						startX: event.clientX,
						startY: event.clientY,
						lastX: event.clientX,
						samples: [],
					}).data,
				} as Parameters<typeof gesture.send>[0]),
				requestId: event.pointerId,
			})
		)
			return
		// A new press takes over any pending reveal, even on the same link.
		cancelAnimationFrame(focusFrame)
		pressedPointerId = event.pointerId
		suppressClick = false
		pause()
		recordPointerSamples(event)
	}
	function onPointerMove(event: PointerEvent) {
		let current = uiState<LandingPointerState>(gesture.getSnapshot())
		if (current.status === 'idle' || current.pointerId !== event.pointerId)
			return
		recordPointerSamples(event)
		if (current.status === 'pending') {
			const intent = classifyPointerIntent({
				dx: event.clientX - current.startX,
				dy: event.clientY - current.startY,
			})
			if (intent === 'pending') return
			if (intent === 'scroll') {
				sendUiEvent(gesture, {
					...({
						type: 'SCROLL',
						data: uiContext({ ...current, status: 'scroll' }).data,
					} as Parameters<typeof gesture.send>[0]),
					requestId: event.pointerId,
				})
				releaseGesture(event.pointerId)
				return
			}
			beginHorizontalDrag(event)
		}
		current = uiState<LandingPointerState>(gesture.getSnapshot())
		if (current.status !== 'drag') return
		offset += current.lastX - event.clientX
		sendUiEvent(gesture, {
			...({
				type: 'MOVE',
				data: uiContext({ ...current, lastX: event.clientX }).data,
			} as Parameters<typeof gesture.send>[0]),
			requestId: event.pointerId,
		})
		apply()
	}

	function onPointerEnd(event: PointerEvent) {
		if (pressedPointerId !== event.pointerId) return
		pressedPointerId = undefined
		endPointerGesture(event)
		if (suppressClick) return
		// An already-focused link gets no focusin. Check focus at release and
		// let mouseup and click hit the original target before moving it.
		const link = document.activeElement
		if (!(link instanceof HTMLAnchorElement) || !track.contains(link)) return
		focusFrame = requestAnimationFrame(() => {
			if (signal.aborted || playing || document.activeElement !== link) return
			const index = cards.findIndex((card) => card.contains(link))
			if (index >= 0) center(index)
		})
	}

	function cancelPress() {
		if (pressedPointerId === undefined) return
		const id = pressedPointerId
		pressedPointerId = undefined
		if (pointerActive()) releaseGesture(id)
	}

	function onClickCapture(event: MouseEvent) {
		if (!suppressClick || event.detail === 0) return
		event.preventDefault()
		event.stopPropagation()
		suppressClick = false
	}

	scroller.addEventListener('wheel', onWheel, { passive: false, signal })
	scroller.addEventListener('pointerdown', onPointerDown, { signal })
	scroller.addEventListener('pointermove', onPointerMove, { signal })
	// Only the carousel should coast after a horizontal swipe. A native fling
	// can consume the reader's next tap, including taps on the controls.
	scroller.addEventListener(
		'touchmove',
		(event) => {
			if (!event.cancelable || event.touches.length !== 1) return
			if (
				uiState<LandingPointerState>(gesture.getSnapshot()).status === 'drag'
			) {
				event.preventDefault()
			}
		},
		{ passive: false, signal },
	)
	scroller.addEventListener('pointerup', onPointerEnd, { signal })
	scroller.addEventListener('pointercancel', onPointerEnd, { signal })
	// Pending presses do not capture, so a tap can still click name links.
	// Window terminals still end a lift that happens outside the fade.
	window.addEventListener('pointerup', onPointerEnd, { signal })
	window.addEventListener('pointercancel', onPointerEnd, { signal })
	// An uncaptured press can end in a different window or while this page is hidden.
	window.addEventListener('blur', cancelPress, { signal })
	window.addEventListener('pagehide', cancelPress, { signal })
	scroller.addEventListener('click', onClickCapture, {
		capture: true,
		signal,
	})
	scroller.addEventListener(
		'pointerenter',
		(event) => {
			if (event.pointerType !== 'mouse') return
			hover = true
			schedule()
		},
		{ signal },
	)
	scroller.addEventListener(
		'pointerleave',
		() => {
			hover = false
			schedule()
		},
		{ signal },
	)
	window.addEventListener(
		'resize',
		() => {
			const index = currentIndex()
			measure()
			center(index)
		},
		{ passive: true, signal },
	)

	const visibilityObserver =
		typeof IntersectionObserver === 'undefined'
			? null
			: new IntersectionObserver(
					(entries) => {
						inView = entries.some((entry) => entry.isIntersecting)
						schedule()
					},
					{ root: null, rootMargin: '0px', threshold: 0 },
				)
	if (visibilityObserver) visibilityObserver.observe(scroller)
	else inView = true

	measure()
	return {
		currentIndex,
		center,
		pointerActive,
		setPlaying,
		dispose() {
			controller.abort()
			cancelAnimationFrame(raf)
			cancelAnimationFrame(focusFrame)
			visibilityObserver?.disconnect()
			const current = uiState<LandingPointerState>(gesture.getSnapshot())
			if (current.status !== 'idle') releaseCapturedPointer(current.pointerId)
			gesture.stop()
			for (const clone of seamClones) clone.remove()
			for (const card of cards) card.style.transform = ''
		},
	}
}

function renderChevron(direction: 'prev' | 'next') {
	return renderIcon(direction === 'prev' ? 'chevron-left' : 'chevron-right', {
		size: '1em',
	})
}

function renderTestimonialIdentity(item: LandingTestimonial) {
	const attribution = testimonialAttribution(item)
	return (
		<>
			{item.photo ? (
				<img
					src={publicAsset(item.photo)}
					alt=""
					width={56}
					height={56}
					className="landing-testimonial-photo"
					decoding="async"
					loading="lazy"
				/>
			) : (
				<span className="landing-testimonial-initials" aria-hidden="true">
					{testimonialInitials(item.name)}
				</span>
			)}
			<span className="landing-testimonial-meta">
				<span className="landing-testimonial-name">{item.name}</span>
				{attribution ? (
					<span className="landing-testimonial-title">{attribution}</span>
				) : null}
			</span>
		</>
	)
}

function renderTestimonialCard(item: LandingTestimonial, index: number) {
	const storyHref = testimonialStoryHref(item)
	const identity = renderTestimonialIdentity(item)
	return (
		<article
			key={item.name}
			className="landing-testimonial-card"
			aria-label={`Testimonial ${index + 1} of ${landingTestimonials.length}`}
		>
			<blockquote className="landing-testimonial-quote">
				<p>{item.quote}</p>
			</blockquote>
			<footer className="landing-testimonial-person">
				{item.href ? (
					<SiteLink
						href={item.href}
						className="landing-testimonial-identity landing-testimonial-link"
						target="_blank"
						rel="noopener noreferrer"
					>
						{identity}
					</SiteLink>
				) : (
					<div className="landing-testimonial-identity">{identity}</div>
				)}
				{storyHref ? (
					<SiteLink href={storyHref} className="landing-testimonial-story">
						Read the full story
						<span className="visually-hidden"> from {item.name}</span>
					</SiteLink>
				) : null}
			</footer>
		</article>
	)
}
