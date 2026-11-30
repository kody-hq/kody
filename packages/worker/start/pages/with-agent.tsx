/** @jsxImportSource @emotion/react */
import { Button } from '../components/button.tsx'
import { publicAsset } from '../public-assets.ts'
import type { CSSProperties } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { BuildWithAgentButton } from '../components/build-with-agent-button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { YouTubeLightPlayer } from '../components/youtube-light-player.tsx'
import { docHref } from '#universal/docs-nav.ts'
import { landingHomePrimitives } from '#universal/landing-home-copy.ts'
import { primitiveFeatureHref } from '#universal/primitive-cards.ts'
import { pageGutter, pageHeadCss } from '#universal/styles/style-primitives.ts'
import { colors, typography, spacing } from '#universal/styles/tokens.ts'
import {
	withAgentHref,
	withAgentIconSrc,
	withAgents,
	type WithAgent,
	type WithAgentStep,
} from '#universal/with-agents.ts'

/**
 * `/with/:agent`: one agent, why it is better with Kody, and the shortest
 * way to connect it. The homepage agent marquee links here. Unknown slugs
 * 404 on the server, so the client only renders catalog agents.
 */
export function WithAgentRoute({ agent }: { agent: WithAgent }) {
	const others = withAgents.filter((other) => other.slug !== agent.slug)
	return (
		<article css={pageCss}>
			<header css={headCss}>
				<span
					aria-hidden="true"
					css={heroIconCss}
					style={
						{
							'--agent-icon': `url(${publicAsset(withAgentIconSrc(agent))})`,
						} as CSSProperties
					}
				></span>
				<h1>
					Kody for <em>{agent.name}</em>
				</h1>
				<p>{agent.pitch}</p>
			</header>

			{agent.youtubeVideoId ? (
				<div css={videoCss} data-testid="with-agent-video">
					<YouTubeLightPlayer
						videoId={agent.youtubeVideoId}
						title={`Kody with ${agent.name}`}
						playTestId="with-agent-video-play"
					/>
				</div>
			) : null}

			<section aria-labelledby="with-connect-title" css={connectCss}>
				<h2 id="with-connect-title">Connect {agent.name}</h2>
				{agent.official ? null : (
					<p css={genericNoteCss}>
						{agent.note ?? (
							<>
								{agent.name} doesn&rsquo;t have an official Kody setup yet. It
								needs to support remote MCP servers; if it does, it can usually
								connect itself.
							</>
						)}
					</p>
				)}
				{agent.primaryAction ? (
					<div css={primaryActionCss} data-testid="with-agent-primary-action">
						<Button
							href={agent.primaryAction.href}
							target="_blank"
							rel="noreferrer noopener"
							variant="primary"
							size="lg"
							css={primaryActionButtonCss}
						>
							{agent.primaryAction.label}
						</Button>
						<p>{agent.primaryAction.description}</p>
					</div>
				) : null}
				{agent.primaryAction ? (
					<h3 css={alternativeTitleCss}>
						{agent.primaryAction.alternativeTitle}
					</h3>
				) : null}
				<ol>{agent.steps.map((step, index) => renderStep(step, index))}</ol>
				{agent.official ? (
					<div css={promptCss}>
						<p>Rather let {agent.name} handle it? Paste this setup prompt.</p>
						{renderPromptButton()}
					</div>
				) : null}
				<p css={moreCss}>
					<SiteLink href={docHref('connect-your-agent')}>
						More ways to connect
					</SiteLink>
				</p>
			</section>

			<section aria-labelledby="with-gets-title" css={sectionCss}>
				<h2 id="with-gets-title">What {agent.name} gets from Kody</h2>
				<ul css={primitivesCss}>
					{landingHomePrimitives.map((primitive) => (
						<li key={primitive.id}>
							<SiteLink href={primitiveFeatureHref(primitive.id)}>
								{primitive.word}
							</SiteLink>
							<p>{primitive.body}</p>
						</li>
					))}
				</ul>
			</section>

			<section aria-labelledby="with-team-title" css={sectionCss}>
				<h2 id="with-team-title">The rest of your team can join from</h2>
				<p css={teamLeadCss}>
					Everyone keeps the agent they like. They all reach the same
					credentials, packages, and workflows.
				</p>
				<ul css={othersCss}>{others.map((other) => renderOther(other))}</ul>
			</section>
		</article>
	)
}

function renderStep(step: WithAgentStep, index: number) {
	return (
		<li key={index}>
			<p>{step.text}</p>
			{step.prompt ? (
				<div css={stepPromptCss}>{renderPromptButton()}</div>
			) : null}
			{step.link ? (
				<SiteLink href={step.link.href} css={stepLinkCss}>
					{step.link.label} <span aria-hidden="true">↗</span>
				</SiteLink>
			) : null}
			{step.code ? (
				<div css={codeRowCss}>
					<pre>
						<code>{step.code}</code>
					</pre>
					<CopyTextButton
						value={step.code}
						variant="ghost"
						size="sm"
						idleLabel="Copy"
						copiedLabel="Copied"
						ariaLabel={`Copy step ${index + 1}`}
					/>
				</div>
			) : null}
		</li>
	)
}

function renderPromptButton() {
	return (
		<BuildWithAgentButton
			label="Copy setup prompt"
			variant="pill"
			onboardingPage={false}
			icons={false}
		/>
	)
}

function renderOther(agent: WithAgent) {
	return (
		<li key={agent.slug}>
			<SiteLink href={withAgentHref(agent.slug)}>
				<span
					aria-hidden="true"
					style={
						{
							'--agent-icon': `url(${publicAsset(withAgentIconSrc(agent))})`,
						} as CSSProperties
					}
				></span>
				{agent.name}
			</SiteLink>
		</li>
	)
}

const agentMaskCss = {
	display: 'block',
	backgroundColor: 'currentColor',
	mask: 'var(--agent-icon) center / contain no-repeat',
	WebkitMask: 'var(--agent-icon) center / contain no-repeat',
}

const pageCss = {
	maxWidth: '50rem',
	marginInline: 'auto',
	padding: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) ${pageGutter} clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
}

const headCss = {
	...pageHeadCss,
	display: 'grid',
	justifyItems: 'center',
	'& h1': {
		margin: `${spacing.lg} 0 0`,
		fontSize: 'clamp(2.1rem, 5vw, 3.2rem)',
		fontWeight: 760,
		letterSpacing: '-0.028em',
		lineHeight: 1.06,
		textWrap: 'balance' as const,
	},
	'& h1 em': { fontStyle: 'normal', color: colors.primaryText },
	'& > p': {
		margin: `${spacing.md} 0 0`,
		maxWidth: '38rem',
		fontSize: '1.1rem',
		lineHeight: 1.55,
		color: colors.textMuted,
		textWrap: 'pretty' as const,
	},
}

const heroIconCss = {
	...agentMaskCss,
	width: '96px',
	height: '96px',
	color: colors.text,
}

const videoCss = {
	position: 'relative' as const,
	width: '100%',
	aspectRatio: '16 / 9',
	marginTop: `clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	backgroundColor: '#000',
	border: `1px solid ${colors.border}`,
	borderRadius: '1.25rem',
	overflow: 'hidden' as const,
}

const sectionHeadingCss = {
	margin: 0,
	fontSize: '1.6rem',
	fontWeight: 720,
	letterSpacing: '-0.02em',
	lineHeight: 1.2,
}

const sectionCss = {
	marginTop: `clamp(${spacing['2xl']}, 7vw, calc(${spacing['2xl']} + ${spacing.lg}))`,
	'& h2': sectionHeadingCss,
}

const connectCss = {
	marginTop: `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	padding: `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	border: `1px solid ${colors.border}`,
	borderRadius: '1.25rem',
	background: colors.surface,
	'& h2': sectionHeadingCss,
	'& ol': {
		margin: `${spacing.lg} 0 0`,
		paddingLeft: spacing.lg,
		display: 'grid',
		// An auto track sizes to the longest command, so the field and Copy
		// spill past the card on every /with page that shares this list.
		gridTemplateColumns: 'minmax(0, 1fr)',
		gap: spacing.md,
		minWidth: 0,
	},
	'& li': {
		minWidth: 0,
	},
	'& li::marker': { fontWeight: 700, color: colors.primaryText },
	'& li > p': { margin: 0, lineHeight: 1.55 },
}

const primaryActionCss = {
	display: 'grid',
	justifyItems: 'start',
	gap: spacing.md,
	marginTop: spacing.lg,
	'& p': {
		margin: 0,
		maxWidth: '38rem',
		lineHeight: 1.55,
		color: colors.textMuted,
		textWrap: 'pretty' as const,
	},
}

const primaryActionButtonCss = {
	textDecoration: 'none',
}

const alternativeTitleCss = {
	margin: `${spacing.lg} 0 0`,
	paddingTop: spacing.lg,
	borderTop: `1px solid ${colors.border}`,
	fontSize: '1rem',
	fontWeight: 650,
	lineHeight: 1.4,
}

const stepLinkCss = {
	display: 'inline-block',
	marginTop: spacing.sm,
	fontWeight: 600,
	color: colors.primaryText,
	textDecoration: 'none',
	'&:hover': { textDecoration: 'underline' },
}

const codeRowCss = {
	display: 'grid',
	gridTemplateColumns: 'minmax(0, 1fr) auto',
	alignItems: 'start',
	gap: spacing.sm,
	marginTop: spacing.sm,
	minWidth: 0,
	'& pre': {
		minWidth: 0,
		margin: 0,
		padding: `${spacing.sm} ${spacing.md}`,
		overflowX: 'auto' as const,
		border: `1px solid ${colors.border}`,
		borderRadius: '0.6rem',
		fontFamily: typography.fontFamilyMono,
		fontSize: '0.85rem',
		lineHeight: 1.5,
	},
}

const genericNoteCss = {
	margin: `${spacing.sm} 0 0`,
	color: colors.textMuted,
	lineHeight: 1.55,
}

const stepPromptCss = {
	marginTop: spacing.sm,
}

const promptCss = {
	display: 'flex',
	flexWrap: 'wrap' as const,
	alignItems: 'center',
	gap: `${spacing.md} ${spacing.md}`,
	marginTop: spacing.lg,
	paddingTop: spacing.lg,
	borderTop: `1px solid ${colors.border}`,
	'& p': { margin: 0, color: colors.textMuted },
}

const moreCss = {
	margin: `${spacing.md} 0 0`,
	fontSize: '0.95rem',
	'& a': { color: colors.primaryText, fontWeight: 550 },
}

const primitivesCss = {
	listStyle: 'none',
	margin: `${spacing.lg} 0 0`,
	padding: 0,
	display: 'grid',
	gap: `${spacing.md} ${spacing.lg}`,
	gridTemplateColumns: 'repeat(auto-fit, minmax(14rem, 1fr))',
	'& a': {
		fontWeight: 700,
		fontSize: '1.05rem',
		textTransform: 'capitalize' as const,
		color: colors.text,
		textDecoration: 'none',
		'&:hover': { color: colors.primaryText },
	},
	'& p': {
		margin: `${spacing.xs} 0 0`,
		color: colors.textMuted,
		lineHeight: 1.5,
	},
}

const teamLeadCss = {
	margin: `${spacing.sm} 0 0`,
	color: colors.textMuted,
}

const othersCss = {
	listStyle: 'none',
	margin: `${spacing.lg} 0 0`,
	padding: 0,
	display: 'flex',
	flexWrap: 'wrap' as const,
	gap: spacing.sm,
	'& a': {
		display: 'inline-flex',
		alignItems: 'center',
		gap: spacing.sm,
		minHeight: '44px',
		padding: `0 ${spacing.md}`,
		border: `1px solid ${colors.border}`,
		borderRadius: '999px',
		color: colors.text,
		textDecoration: 'none',
		fontWeight: 550,
		'&:hover': { borderColor: colors.primaryText },
	},
	'& a > span': { ...agentMaskCss, width: '20px', height: '20px' },
}
