/** @jsxImportSource @emotion/react */
import type { CSSProperties } from 'react'
import { buildAuthLink } from '#client/auth-links.ts'
import { routes } from '#universal/routes.ts'
import { KodyMark } from '../components/kody-mark.tsx'
import { revealRef } from '../components/reveal.ts'
import { SiteLink } from '../components/site-link.tsx'
import { publicAsset } from '../public-assets.ts'
import { FeatureCtaLink } from './features/feature-cta.tsx'
import { FeatureRelated } from './features/feature-related.tsx'
import { LibraryPlayground } from './with-tanstack/library-playground.tsx'
import { RuntimeFlow } from './with-tanstack/runtime-flow.tsx'
import { StackPicker } from './with-tanstack/stack-picker.tsx'

/**
 * `/with/tanstack`: the landing page for TanStack's partner link, on the
 * feature-page system (`feature-pages.css` plus
 * `public/feature-scenes/tanstack.css`).
 *
 * The story: build apps on Kody with the TanStack libraries. Which libraries
 * are shown, and why, is documented in `./with-tanstack/libraries.ts`.
 * Interactive parts keep a fixed footprint (alternate states share one grid
 * cell), scenes are finished stills until motion is allowed and on screen,
 * and animations touch only transform and opacity, so nothing shifts.
 */

const starterHref = routes.communityPackage.href({
	username: 'kody',
	kodyId: 'app-starter',
})
const signupHref = buildAuthLink(routes.signup.href(), starterHref)
const signupLabel = 'Sign up and fork the starter'

/** Official TanStack landscape logo (TanStack/tanstack.com, public/images/brand). */
const tanstackLogo = {
	light: '/images/partners/tanstack-landscape-black.svg',
	dark: '/images/partners/tanstack-landscape-white.svg',
	width: 283,
	height: 44,
} as const

function rise(step: number): CSSProperties {
	return { '--rise': String(step) } as CSSProperties
}

function Lockup() {
	return (
		<p className="ts-lockup" data-rise style={rise(0)}>
			<span className="ts-lockup-kody">
				<KodyMark size={40} />
				<span>Kody</span>
			</span>
			<span className="ts-lockup-x" aria-hidden="true">
				×
			</span>
			<picture className="ts-lockup-tanstack">
				<source
					media="(prefers-color-scheme: dark)"
					srcSet={publicAsset(tanstackLogo.dark)}
					width={tanstackLogo.width}
					height={tanstackLogo.height}
				/>
				<img
					src={publicAsset(tanstackLogo.light)}
					alt="TanStack"
					width={tanstackLogo.width}
					height={tanstackLogo.height}
					decoding="async"
					fetchPriority="high"
				/>
			</picture>
		</p>
	)
}

function CheckIcon() {
	return (
		<svg className="ts-check" viewBox="0 0 16 16" aria-hidden="true">
			<path d="M3 8.5 6.5 12 13 4" />
		</svg>
	)
}

const starterIncludes = [
	'TanStack Router, Query and Form, rendered on the server and hydrated',
	'Light and dark theme tokens in public/tokens.css',
	'Accessible button, field, alert and empty-state components',
	'Pending, error and not-found states on every route',
	'Sign in with Kody and per-person storage',
] as const

const makeItYours = [
	{
		title: 'Create your Kody account',
		body: 'Sign up, and Kody brings you back to the starter.',
	},
	{
		title: 'Fork @kody/app-starter',
		body: 'Your copy is a package in your workspace, with its own repo.',
	},
	{
		title: 'Add libraries and publish',
		body: 'Add the TanStack libraries you want, or ask your agent to. Then publish.',
	},
] as const

export function WithTanStackPage() {
	return (
		<div className="study tanstack">
			<div className="split ts-hero">
				<div className="ts-hero-copy">
					<Lockup />
					<h1 data-rise style={rise(0.6)}>
						Build on the TanStack suite.
						<br />
						<em>Run it on Kody.</em>
					</h1>
					<p className="lead" data-rise style={rise(1.2)}>
						Router, Query and Form come wired up in Kody’s app starter. Add
						Table, Virtual, Store, Pacer, DB or Hotkeys like any npm package.
						Publish, and Kody runs your app on kody.run with storage, jobs and
						credentials built in.
					</p>
					<div className="controls" data-rise style={rise(1.8)}>
						<FeatureCtaLink href={signupHref}>{signupLabel}</FeatureCtaLink>
						<SiteLink href={starterHref}>View the starter</SiteLink>
					</div>
				</div>
				<div className="ts-hero-demo">
					<span className="example">
						Interactive: pick your stack, then publish
					</span>
					<StackPicker />
				</div>
			</div>

			<section
				className="story-section ts-libs-section"
				aria-labelledby="ts-libs-heading"
			>
				<div className="ts-section-head" ref={revealRef()}>
					<h2 id="ts-libs-heading">
						Nine TanStack libraries.
						<br />
						<em>Try each one right here.</em>
					</h2>
					<p>
						Every library below works in a Kody package app. Kody bundles your
						dependencies with plain esbuild when you publish, so there is no
						framework plugin to wait for. Pick one and play with it.
					</p>
				</div>
				<LibraryPlayground />
				<p className="ts-footnote">
					TanStack Start needs a Vite build step, so the starter renders
					TanStack Router on the server itself and publishes with no build.{' '}
					<SiteLink href="/docs/making-great-apps">
						Making a great app ↗
					</SiteLink>
				</p>
			</section>

			<section
				className="story-section ts-flow-section"
				aria-labelledby="ts-flow-heading"
			>
				<div className="ts-section-head" ref={revealRef()}>
					<h2 id="ts-flow-heading">
						A repo goes in.
						<br />
						<em>An app comes out.</em>
					</h2>
					<p>
						A package app is a Git repo whose <code>package.json</code> points{' '}
						<code>kody.app.entry</code> at a fetch handler. Publish it and Kody
						serves it, with the backend pieces an app needs already there.
					</p>
				</div>
				<RuntimeFlow />
				<p className="ts-footnote">
					<SiteLink href="/docs/package-apps">How package apps work ↗</SiteLink>
				</p>
			</section>

			<section
				className="story-section story-split ts-starter"
				aria-labelledby="ts-starter-heading"
			>
				<div ref={revealRef()}>
					<h2 id="ts-starter-heading">
						Start from an app
						<br />
						<em>that already works.</em>
					</h2>
					<p>
						The starter is a small, finished app: a list each signed-in person
						can add to, saved with package storage. Replace the copy and keep
						going.
					</p>
					<ul className="ts-includes">
						{starterIncludes.map((item) => (
							<li key={item}>
								<CheckIcon />
								{item}
							</li>
						))}
					</ul>
				</div>
				<ol className="ts-steps">
					{makeItYours.map((step, index) => (
						<li key={step.title} ref={revealRef(index * 110, 'reveal-card')}>
							<span className="ts-step-number" aria-hidden="true">
								{index + 1}
							</span>
							<span className="ts-step-text">
								<strong>{step.title}</strong>
								<span>{step.body}</span>
							</span>
						</li>
					))}
				</ol>
			</section>

			<FeatureRelated
				links={[
					{ href: '/features/apps', label: 'Package apps' },
					{ href: '/features/packages', label: 'Reusable packages' },
					{ href: '/docs/making-great-apps', label: 'Making a great app' },
				]}
			/>
			<div className="feature-start">
				<div>
					<h2>Fork the TanStack starter.</h2>
					<p>
						Kody is a TanStack Bronze partner, supporting the maintenance of the
						open-source libraries this starter is built on.{' '}
						<SiteLink href="https://tanstack.com/blog/kody-partnership">
							Read the announcement ↗
						</SiteLink>
					</p>
				</div>
				<FeatureCtaLink href={signupHref}>{signupLabel}</FeatureCtaLink>
			</div>
		</div>
	)
}
