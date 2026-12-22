/** @jsxImportSource @emotion/react */
import { useCallback, useState } from 'react'
import { Button } from './button.tsx'
import { publicAsset } from '../public-assets.ts'
import { SiteLink } from './site-link.tsx'
import { observeNearViewport } from '#client/deferred-turnstile.ts'
import { revealRef } from './reveal.ts'
import {
	landingTestimonials,
	testimonialAttribution,
	testimonialInitials,
	testimonialStoryHref,
	type LandingTestimonial,
} from '#universal/landing-testimonials.ts'
import { renderIcon } from './icon.tsx'

/** Start with a readable list, then enhance it with motion or a manual pager. */
export function LandingTestimonialsCarousel() {
	const [first, setFirst] = useState(0)
	const items = [...landingTestimonials.entries()]
	const armFade = useCallback((node: HTMLDivElement | null) => {
		if (!node) return
		const controller = new AbortController()
		// An early touch or click should pause the strip even if the
		// enhancement is still on its way to the browser.
		let pressed = false
		function rememberPress() {
			pressed = true
		}
		node.addEventListener('pointerdown', rememberPress, {
			once: true,
			signal: controller.signal,
		})
		// Match the native strip's dimensions until the motion code is near.
		// Reduced motion uses a one-card pager with a different height, so
		// restore that layout on hydration even when it is below the fold.
		const enhance = () => {
			void import('./landing-testimonials-enhance.ts').then(
				({ armTestimonialsEnhance }) => {
					if (controller.signal.aborted) return
					node.removeEventListener('pointerdown', rememberPress)
					armTestimonialsEnhance(node, controller.signal, setFirst, pressed)
				},
				() => node.removeEventListener('pointerdown', rememberPress),
			)
		}
		const stop = window.matchMedia('(prefers-reduced-motion: reduce)').matches
			? enhance()
			: observeNearViewport(node, enhance)
		return () => {
			stop?.()
			controller.abort()
		}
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
