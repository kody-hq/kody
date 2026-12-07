/** @jsxImportSource @emotion/react */
import { keyframes, type CSSObject } from '@emotion/react'
import { buildAuthLink } from '#client/auth-links.ts'
import { routes } from '#universal/routes.ts'
import {
	articleMeasure,
	pageGutter,
} from '#universal/styles/style-primitives.ts'
import {
	colors,
	mq,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { TextLink } from '../components/text-link.tsx'

const starterHref = routes.communityPackage.href({
	username: 'kody',
	kodyId: 'app-starter',
})
const signupHref = buildAuthLink(routes.signup.href(), starterHref)
const hostedUrl = 'https://<package>--<handle>.kody.run/'
const packageSteps = [
	{ name: 'Git repository', detail: 'package.json → kody.app.entry' },
	{ name: 'Edit and check', detail: 'MCP search + execute' },
	{ name: 'Publish', detail: 'kody package publish' },
	{ name: 'Hosted app', detail: '<package>--<handle>.kody.run' },
]
const runtimeTools = ['Credentials', 'packageStorage()', 'Jobs', 'Webhooks']
const starterLibraries = ['Router', 'Query', 'Form']

function SignupButton() {
	return (
		<Button href={signupHref} variant="primary" size="lg">
			Sign up and fork the starter
		</Button>
	)
}

function FlowArrow() {
	return (
		<svg
			aria-hidden="true"
			width="22"
			height="22"
			viewBox="0 0 22 22"
			fill="none"
			css={arrowCss}
		>
			<path
				d="M3 11h15m-5-5 5 5-5 5"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
		</svg>
	)
}

function PackageDiagram() {
	return (
		<figure
			role="img"
			aria-label="A Git repo declares a fetch handler in package.json under kody.app.entry. Your agent edits and checks it through MCP search and execute. Publishing builds the hosted app. Kody provides credentials, packageStorage, jobs and webhooks."
			css={diagramCss}
		>
			<div css={diagramLabelCss}>Package app pipeline</div>
			<div css={packageFlowCss}>
				{packageSteps.map((step, index) => (
					<div key={step.name} css={flowGroupCss}>
						{index > 0 ? <FlowArrow /> : null}
						<div
							css={index === packageSteps.length - 1 ? outputCardCss : cardCss}
						>
							<span css={diagramLabelCss}>0{index + 1}</span>
							<strong>{step.name}</strong>
							<code>{step.detail}</code>
						</div>
					</div>
				))}
			</div>
			<div css={toolTrayCss}>
				<span css={diagramLabelCss}>Provided by Kody</span>
				<div css={tagsCss}>
					{runtimeTools.map((tool) => (
						<span key={tool} css={tagCss}>
							{tool}
						</span>
					))}
				</div>
			</div>
		</figure>
	)
}

function StarterDiagram() {
	return (
		<figure
			role="img"
			aria-label="The App starter renders on the server in app/server.tsx and hydrates in the browser in app/client.tsx. It uses TanStack Router, Query and Form."
			css={diagramCss}
		>
			<div css={diagramLabelCss}>@kody/app-starter</div>
			<div css={starterFlowCss}>
				<div css={cardCss}>
					<span css={diagramLabelCss}>Server</span>
					<strong>Render the page</strong>
					<code>app/server.tsx</code>
				</div>
				<FlowArrow />
				<div css={outputCardCss}>
					<span css={diagramLabelCss}>Browser</span>
					<strong>Hydrate the UI</strong>
					<code>app/client.tsx</code>
				</div>
			</div>
			<div css={toolTrayCss}>
				<span css={diagramLabelCss}>TanStack libraries</span>
				<div css={tagsCss}>
					{starterLibraries.map((library) => (
						<span key={library} css={tagCss}>
							{library}
						</span>
					))}
				</div>
			</div>
		</figure>
	)
}

export function WithTanStackPage() {
	return (
		<article css={pageCss}>
			<header css={heroCss}>
				<p css={eyebrowCss}>Hosted package apps</p>
				<h1>
					Kody + <span>TanStack</span>
				</h1>
				<p css={introCss}>
					Fork a TanStack starter and ship it as a web app. Your agent works on
					the repo; Kody hosts the app and runs its backend.
				</p>
				<div css={actionsCss}>
					<SignupButton />
					<TextLink href={starterHref}>View the starter</TextLink>
				</div>
			</header>

			<section aria-labelledby="package-app-heading" css={sectionCss}>
				<div css={sectionHeadingCss}>
					<p css={eyebrowCss}>01 / The platform</p>
					<h2 id="package-app-heading">From Git repo to hosted app</h2>
					<p>
						A package app is a Git repo with a fetch handler declared in{' '}
						<code>package.json</code>. Your agent can edit and check it through
						MCP. Publish to give it a URL.
					</p>
				</div>
				<PackageDiagram />
				<p css={captionCss}>
					Apps generally live at <code>{hostedUrl}</code>, where{' '}
					<code>handle</code> is your username or team org slug.
				</p>
			</section>

			<section aria-labelledby="tanstack-starter-heading" css={sectionCss}>
				<div css={sectionHeadingCss}>
					<p css={eyebrowCss}>02 / The template</p>
					<h2 id="tanstack-starter-heading">Start with TanStack</h2>
					<p>
						The starter uses TanStack Router, Query and Form with server
						rendering and browser hydration. Kody bundles the source when you
						publish. No separate build step.
					</p>
				</div>
				<StarterDiagram />
			</section>

			<section aria-labelledby="tanstack-start-heading" css={startCss}>
				<div css={sectionHeadingCss}>
					<p css={eyebrowCss}>03 / Your turn</p>
					<h2 id="tanstack-start-heading">Fork it and make it yours</h2>
					<ol>
						<li>Create your Kody account.</li>
						<li>Open the starter and fork it into your workspace.</li>
						<li>
							Edit the routes or ask your connected agent to “make an app” via
							MCP.
						</li>
					</ol>
				</div>
				<div css={actionsCss}>
					<SignupButton />
				</div>
			</section>

			<p css={captionCss}>
				Kody is a TanStack Bronze partner.{' '}
				<TextLink
					href="https://tanstack.com/blog/kody-partnership"
					tone="prose"
				>
					Read the partnership announcement
				</TextLink>
				.
			</p>
		</article>
	)
}

const pageCss: CSSObject = {
	maxWidth: '68rem',
	marginInline: 'auto',
	paddingBlock: `clamp(${spacing['2xl']}, 7vw, 2 * ${spacing['2xl']}) ${spacing['2xl']}`,
	display: 'grid',
	gap: `clamp(${spacing.xl}, 6vw, ${spacing['2xl']} + ${spacing.xl})`,
	[mq.mobile]: { paddingInline: pageGutter },
	'& code': {
		fontFamily: typography.fontFamilyMono,
		overflowWrap: 'anywhere',
	},
}
const heroCss: CSSObject = {
	display: 'grid',
	justifyItems: 'center',
	textAlign: 'center',
	gap: spacing.md,
	'& h1': {
		margin: 0,
		fontSize: 'clamp(3rem, 8vw, 6rem)',
		lineHeight: 1,
		letterSpacing: '-0.055em',
		'& span': { color: colors.primaryText },
	},
}
const diagramLabelCss: CSSObject = {
	fontFamily: typography.fontFamilyMono,
	fontSize: typography.fontSize.xs,
	fontWeight: typography.fontWeight.semibold,
	letterSpacing: '0.06em',
	textTransform: 'uppercase',
	color: colors.textMuted,
}
const eyebrowCss: CSSObject = {
	...diagramLabelCss,
	color: colors.primaryText,
	margin: 0,
}
const introCss: CSSObject = {
	margin: 0,
	maxWidth: '36rem',
	fontSize: 'clamp(1.1rem, 2.4vw, 1.375rem)',
	lineHeight: 1.55,
	color: colors.textMuted,
}
const actionsCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	justifyContent: 'center',
	flexWrap: 'wrap',
	gap: `${spacing.md} ${spacing.lg}`,
	marginTop: spacing.sm,
}
const sectionCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
}
const sectionHeadingCss: CSSObject = {
	display: 'grid',
	gap: spacing.sm,
	maxWidth: articleMeasure,
	'& h2': {
		margin: 0,
		fontSize: 'clamp(1.75rem, 4.3vw, 2.75rem)',
		lineHeight: 1.1,
		letterSpacing: '-0.035em',
	},
	'& p:not(:first-of-type), & ol': {
		margin: 0,
		color: colors.textMuted,
	},
	'& ol': { paddingInlineStart: spacing.lg },
}
const diagramCss: CSSObject = {
	display: 'grid',
	gap: spacing.md,
	minWidth: 0,
	margin: 0,
	padding: `clamp(${spacing.md}, 2.8vw, ${spacing.lg})`,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.card,
	backgroundColor: colors.surface,
	backgroundImage: `radial-gradient(${colors.border} 0.6px, transparent 0.6px)`,
	backgroundSize: '1rem 1rem',
}
const packageFlowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
	[mq.mobile]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
	},
}
const flowGroupCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr)',
	'&:not(:first-of-type)': {
		gridTemplateColumns: '2rem minmax(0, 1fr)',
		[mq.mobile]: {
			gridTemplateColumns: 'minmax(0, 1fr)',
			gridTemplateRows: '1.75rem auto',
		},
	},
}
const starterFlowCss: CSSObject = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) 3rem minmax(0, 1fr)',
	[mq.mobile]: {
		gridTemplateColumns: 'minmax(0, 1fr)',
		gridTemplateRows: 'auto 1.75rem auto',
	},
}
const cardCss: CSSObject = {
	display: 'grid',
	alignContent: 'center',
	gap: spacing.xs,
	minWidth: 0,
	minHeight: '6.25rem',
	padding: spacing.md,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.md,
	backgroundColor: colors.background,
	'& strong': { fontSize: typography.fontSize.base, lineHeight: 1.2 },
	'& code': { fontSize: typography.fontSize.xs, color: colors.textMuted },
	[mq.mobile]: { minHeight: '5rem' },
}
const outputCardCss: CSSObject = {
	...cardCss,
	borderColor: colors.primaryText,
	backgroundColor: `color-mix(in srgb, ${colors.background} 92%, ${colors.primary})`,
}
const arrowPulse = keyframes({
	'0%, 100%': { opacity: 1 },
	'50%': { opacity: 0.45 },
})
const arrowCss: CSSObject = {
	placeSelf: 'center',
	color: colors.primaryText,
	[mq.mobile]: { transform: 'rotate(90deg)' },
	'@media (prefers-reduced-motion: no-preference)': {
		animation: `${arrowPulse} 1s ease-in-out 2`,
	},
}
const toolTrayCss: CSSObject = {
	display: 'flex',
	alignItems: 'center',
	flexWrap: 'wrap',
	gap: `${spacing.sm} ${spacing.md}`,
	borderTop: `1px solid ${colors.border}`,
	paddingTop: spacing.md,
}
const tagsCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	gap: spacing.xs,
}
const tagCss: CSSObject = {
	border: `1px solid ${colors.border}`,
	borderRadius: radius.full,
	backgroundColor: colors.background,
	padding: `${spacing.xs} ${spacing.sm}`,
	fontSize: typography.fontSize.sm,
}
const captionCss: CSSObject = {
	margin: 0,
	color: colors.textMuted,
	fontSize: typography.fontSize.sm,
}
const startCss: CSSObject = {
	display: 'flex',
	flexWrap: 'wrap',
	alignItems: 'center',
	justifyContent: 'space-between',
	gap: `${spacing.md} ${spacing.lg}`,
	padding: `clamp(${spacing.md}, 3vw, ${spacing.xl})`,
	border: `1px solid ${colors.border}`,
	borderRadius: radius.card,
	backgroundColor: colors.surface,
}
