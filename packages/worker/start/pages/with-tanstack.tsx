/** @jsxImportSource @emotion/react */
import type { CSSProperties, ReactNode } from 'react'
import { buildAuthLink } from '#client/auth-links.ts'
import { routes } from '#universal/routes.ts'
import { KodyMark } from '../components/kody-mark.tsx'
import { usePrimitiveWidgetMotion } from '../components/primitive-widget-motion.ts'
import { revealRef } from '../components/reveal.ts'
import { SiteLink } from '../components/site-link.tsx'
import { publicAsset } from '../public-assets.ts'
import { FeatureCtaLink } from './features/feature-cta.tsx'
import { FeatureExample } from './features/feature-example.tsx'
import { FeatureRelated } from './features/feature-related.tsx'

/**
 * `/with/tanstack`: the landing page for TanStack's partner link. It sits on
 * the feature-page system (`feature-pages.css` plus
 * `public/feature-scenes/tanstack.css`). The scenes are finished stills on
 * the server; `usePrimitiveWidgetMotion` adds `data-motion` once a scene is on
 * screen (never under reduced motion), and every loop starts and ends on that
 * still, so nothing jumps when motion begins. Animations only touch transform
 * and opacity.
 *
 * Starter facts on this page come from the published `@kody/app-starter`
 * source (`package.json`, `app/server.tsx`, `app/client.tsx`,
 * `app/router.tsx`, `app/routes/items.tsx`, `app/data/items.ts`).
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

function MotionScene(props: {
	className: string
	label?: string
	children: ReactNode
}) {
	const motion = usePrimitiveWidgetMotion()
	return (
		<div
			className={`pw pw-tanstack ${props.className}`}
			role={props.label ? 'img' : undefined}
			aria-label={props.label}
			ref={motion}
		>
			{props.children}
		</div>
	)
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

function Cover() {
	return <span className="ts-cover" aria-hidden="true"></span>
}

const heroItems = [
	{ text: 'Swap in your theme tokens', className: 'ts-item' },
	{ text: 'Add a route under app/routes', className: 'ts-item' },
] as const

/** Publish, the app comes up on kody.run, and a signed-in visitor saves an item. */
function HeroScene() {
	return (
		<MotionScene
			className="ts-hero-scene"
			label="Illustration: kody package publish finishes, the app starter opens at app-starter--you.kody.run, and an item added with the TanStack Form field is saved to package storage."
		>
			<div className="ts-term">
				<span className="ts-term-line">
					<span className="ts-term-prompt">$</span>
					<span className="ts-term-cmd">
						kody package publish
						<Cover />
					</span>
				</span>
				<span className="ts-term-done">
					<CheckIcon />
					Published
				</span>
			</div>
			<div className="ts-drop" aria-hidden="true">
				<span className="ts-drop-dot"></span>
			</div>
			<div className="ts-browser">
				<div className="ts-chrome">
					<span className="ts-dots"></span>
					<span className="ts-url">app-starter--you.kody.run/items</span>
				</div>
				<div className="ts-app">
					<div className="ts-app-nav">
						<strong>App starter</strong>
						<span>Home</span>
						<span data-on="">List</span>
						<span>Account</span>
					</div>
					<strong className="ts-app-title">Your list</strong>
					<span className="ts-app-lede">
						Saved to your account with package storage.
					</span>
					<span className="ts-app-label">New item</span>
					<div className="ts-app-form">
						<span className="ts-field">
							<span className="ts-field-empty"></span>
							<span className="ts-field-typed">
								Ship it on Kody
								<Cover />
							</span>
						</span>
						<span className="ts-btn">Add item</span>
					</div>
					<div className="ts-items">
						<span className="ts-item ts-item-new">
							Ship it on Kody<small>Delete</small>
						</span>
						<span className="ts-items-rest">
							{heroItems.map((item) => (
								<span className={item.className} key={item.text}>
									{item.text}
									<small>Delete</small>
								</span>
							))}
						</span>
					</div>
					<span className="ts-toast">
						<CheckIcon />
						packageStorage().set()
					</span>
				</div>
			</div>
		</MotionScene>
	)
}

function CheckIcon() {
	return (
		<svg className="ts-check" viewBox="0 0 16 16" aria-hidden="true">
			<path d="M3 8.5 6.5 12 13 4" />
		</svg>
	)
}

const flowSteps = [
	{
		step: '01',
		name: 'Git repo',
		code: 'kody.codes/@you/app-starter.git',
		body: 'Every package is a repo. Your agent edits it over MCP, or you clone it and push.',
	},
	{
		step: '02',
		name: 'Publish',
		code: 'kody package publish',
		body: 'Kody checks the source and bundles the browser entry. No build server to run.',
	},
	{
		step: '03',
		name: 'Live',
		code: 'app-starter--you.kody.run',
		body: 'Your fetch handler serves the app on its own kody.run origin.',
	},
] as const

const runtimeServices = [
	{
		name: 'Storage',
		code: 'packageStorage()',
		body: 'Durable data that stays with the package.',
	},
	{
		name: 'Jobs',
		code: 'kody.jobs',
		body: 'Cron schedules declared in package.json.',
	},
	{
		name: 'Credentials',
		code: 'credential(key)',
		body: 'Kody fills keys at the network boundary.',
	},
	{
		name: 'Sign-in',
		code: 'X-Kody-Visitor',
		body: 'Kody signs visitors in and sets this header on each request.',
	},
] as const

function rise(step: number): CSSProperties {
	return { '--rise': String(step) } as CSSProperties
}

function sequence(index: number): CSSProperties {
	return { '--i': String(index) } as CSSProperties
}

function FlowScene() {
	return (
		<MotionScene className="ts-flow-scene">
			<ol className="ts-flow" aria-label="From Git repo to hosted app">
				{flowSteps.map((step, index) => (
					<li className="ts-node" key={step.step} style={sequence(index)}>
						{index > 0 ? (
							<span className="ts-wire" aria-hidden="true">
								<span className="ts-wire-dot"></span>
							</span>
						) : null}
						<span className="ts-node-card">
							<span className="ts-node-ring" aria-hidden="true"></span>
							<span className="ts-node-kicker">{step.step}</span>
							<strong>{step.name}</strong>
							<code>{step.code}</code>
							<span className="ts-node-body">{step.body}</span>
						</span>
					</li>
				))}
			</ol>
			<div className="ts-branch" aria-hidden="true">
				<span className="ts-branch-dot"></span>
			</div>
			<div className="ts-runtime">
				<p className="ts-runtime-label">Built into every package app</p>
				<ul className="ts-services">
					{runtimeServices.map((service, index) => (
						<li
							className="ts-service"
							key={service.name}
							style={sequence(index)}
						>
							<span className="ts-service-glow" aria-hidden="true"></span>
							<strong>{service.name}</strong>
							<code>{service.code}</code>
							<span>{service.body}</span>
						</li>
					))}
				</ul>
			</div>
		</MotionScene>
	)
}

/** Trimmed from `@kody/app-starter`; the calls are the starter's own. */
const starterTabs = [
	{
		id: 'router',
		label: 'Router',
		summary: 'Showing app/router.tsx: the TanStack Router setup.',
		code: `// app/router.tsx
import { createRouter } from
  '@tanstack/react-router'

const routeTree = rootRoute.addChildren([
  indexRoute, itemsRoute, accountRoute,
])

export function createAppRouter(input) {
  return createRouter({
    routeTree,
    history: input.history,
    context: input.context,
  })
}`,
	},
	{
		id: 'query',
		label: 'Query',
		summary:
			'Showing app/routes/items.tsx: TanStack Query loads and saves the list.',
		code: `// app/routes/items.tsx
import { useMutation, useSuspenseQuery }
  from '@tanstack/react-query'

// Route loader: prefetch the list
loader: ({ context }) => context.queryClient
  .ensureQueryData(itemsQuery(context.api)),

// In the component
const { data: items } =
  useSuspenseQuery(itemsQuery(api))
const add = useMutation({
  mutationFn: (text) => api.addItem(text),
  onSuccess: refresh,
})`,
	},
	{
		id: 'form',
		label: 'Form',
		summary:
			'Showing app/routes/items.tsx: TanStack Form handles the new item field.',
		code: `// app/routes/items.tsx
import { useForm }
  from '@tanstack/react-form'

const form = useForm({
  defaultValues: { text: '' },
  onSubmit: async ({ value, formApi }) => {
    await add.mutateAsync(value.text.trim())
    formApi.reset()
  },
})

<form.Field name="text">
  {(field) => <TextField {...} />}
</form.Field>`,
	},
	{
		id: 'storage',
		label: 'Storage',
		summary:
			'Showing app/data/items.ts: each signed-in person gets a list in package storage.',
		code: `// app/data/items.ts
import { packageStorage }
  from 'kody:runtime'

// One list per signed-in person
async function addItem(userId, text) {
  const item = {
    id: crypto.randomUUID(), text,
    createdAt: new Date().toISOString(),
  }
  const list = await listItems(userId)
  await packageStorage()
    .set(keyFor(userId), [item, ...list])
  return item
}`,
	},
] as const

const starterIncludes = [
	'Light and dark theme tokens in public/tokens.css',
	'A mobile-first layout with a skip link',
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
		title: 'Change it and publish',
		body: 'Edit app/content/site.ts, public/tokens.css and app/routes, or ask your agent to. Then publish.',
	},
] as const

export function WithTanStackPage() {
	return (
		<div className="study tanstack">
			<div className="split ts-hero">
				<div className="ts-hero-copy">
					<Lockup />
					<h1 data-rise style={rise(0.6)}>
						Start with TanStack.
						<br />
						<em>Ship it on Kody.</em>
					</h1>
					<p className="lead" data-rise style={rise(1.2)}>
						Kody’s app starter is a TanStack Router, Query and Form app with
						sign-in and storage already wired up. Fork it, change it with your
						agent, and publish. Kody hosts it on kody.run.
					</p>
					<div className="controls" data-rise style={rise(1.8)}>
						<FeatureCtaLink href={signupHref}>{signupLabel}</FeatureCtaLink>
						<SiteLink href={starterHref}>View the starter</SiteLink>
					</div>
				</div>
				<div>
					<span className="example">
						Illustration of the starter after you publish
					</span>
					<HeroScene />
				</div>
			</div>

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
						A Kody package app is a Git repo whose <code>package.json</code>{' '}
						points <code>kody.app.entry</code> at a fetch handler. Publish it
						and Kody serves it, with the backend pieces an app needs already
						there.
					</p>
				</div>
				<FlowScene />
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
						Plain TanStack.
						<br />
						<em>No build step.</em>
					</h2>
					<p>
						The starter uses TanStack Router, Query and Form. Each request is
						rendered on the server in <code>app/server.tsx</code> and hydrated
						in the browser by <code>app/client.tsx</code>. There is no bundler
						config: Kody bundles the source when you publish.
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
				<div className="ts-code" ref={revealRef(120)}>
					<FeatureExample
						title="@kody/app-starter"
						state="Source"
						tabsLabel="Starter source files"
						tabs={starterTabs}
					/>
				</div>
			</section>

			<section
				className="story-section ts-steps-section"
				aria-labelledby="ts-steps-heading"
			>
				<h2 id="ts-steps-heading" ref={revealRef()}>
					Make it yours.
				</h2>
				<ol className="ts-steps">
					{makeItYours.map((step, index) => (
						<li key={step.title} ref={revealRef(index * 110, 'reveal-card')}>
							<span className="ts-step-number" aria-hidden="true">
								{index + 1}
							</span>
							<strong>{step.title}</strong>
							<span>{step.body}</span>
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
