import { css } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { stackCss } from '../components/layout.tsx'
import { publicAsset } from '../public-assets.ts'
import type { CSSProperties } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { BuildWithAgentButton } from '../components/build-with-agent-button.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import { YouTubeLightPlayer } from '../components/youtube-light-player.tsx'
import { docHref } from '#universal/docs-nav.ts'
import { landingHomePrimitives } from '#universal/landing-home-copy.ts'
import { primitiveFeatureHref } from '#universal/primitive-cards.ts'
import { pageHeadCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	pageGutter,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'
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
		<article {...css(pageCss)}>
			<header {...headProps}>
				<span
					aria-hidden="true"
					{...css(heroIconCss, {
						'--agent-icon': `url(${publicAsset(withAgentIconSrc(agent))})`,
					} as CSSProperties)}
				></span>
				<h1>
					Kody for <em>{agent.name}</em>
				</h1>
				<p>{agent.pitch}</p>
			</header>

			{agent.youtubeVideoId ? (
				<div {...css(videoCss)} data-testid="with-agent-video">
					<YouTubeLightPlayer
						videoId={agent.youtubeVideoId}
						title={`Kody with ${agent.name}`}
						playTestId="with-agent-video-play"
					/>
				</div>
			) : null}

			<section aria-labelledby="with-connect-title" {...connectProps}>
				<h2 id="with-connect-title">Connect {agent.name}</h2>
				{agent.official ? null : (
					<p {...css(genericNoteCss)}>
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
					<div
						{...css(primaryActionCss)}
						data-testid="with-agent-primary-action"
					>
						<Button
							href={agent.primaryAction.href}
							target="_blank"
							rel="noreferrer noopener"
							variant="primary"
							size="lg"
							{...css(primaryActionButtonCss)}
						>
							{agent.primaryAction.label}
						</Button>
						<p>{agent.primaryAction.description}</p>
					</div>
				) : null}
				{agent.primaryAction ? (
					<h3 {...css(alternativeTitleCss)}>
						{agent.primaryAction.alternativeTitle}
					</h3>
				) : null}
				<ol>{agent.steps.map((step, index) => renderStep(step, index))}</ol>
				{agent.official ? (
					<div {...css(promptCss)}>
						<p>Rather let {agent.name} handle it? Paste this setup prompt.</p>
						{renderPromptButton()}
					</div>
				) : null}
				<p {...css(moreCss)}>
					<SiteLink href={docHref('connect-your-agent')}>
						More ways to connect
					</SiteLink>
				</p>
			</section>

			<section aria-labelledby="with-gets-title" {...sectionProps}>
				<h2 id="with-gets-title">What {agent.name} gets from Kody</h2>
				<ul {...css(primitivesCss)}>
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

			<section aria-labelledby="with-team-title" {...sectionProps}>
				<h2 id="with-team-title">The rest of your team can join from</h2>
				<p {...css(teamLeadCss)}>
					Everyone keeps the agent they like. They all reach the same
					credentials, packages, and workflows.
				</p>
				<ul {...css(othersCss)}>{others.map((other) => renderOther(other))}</ul>
			</section>
		</article>
	)
}

function renderStep(step: WithAgentStep, index: number) {
	return (
		<li key={index}>
			<div {...css(stepBodyCss)}>
				<p>{step.text}</p>
				{step.prompt ? <div>{renderPromptButton()}</div> : null}
				{step.link ? (
					<SiteLink href={step.link.href} {...css(stepLinkCss)}>
						{step.link.label} <span aria-hidden="true">↗</span>
					</SiteLink>
				) : null}
				{step.code ? (
					<div {...css(codeRowCss)}>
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
			</div>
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
	'--display': 'block',
	'--background-color': 'currentColor',
	'--mask': 'var(--agent-icon) center / contain no-repeat',
}

const pageCss = {
	'--max-width': '50rem',
	'--margin-inline': 'auto',
	'--display': 'grid',
	'--gap': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	'--padding': `clamp(${spacing['2xl']}, 6vw, calc(${spacing['2xl']} + ${spacing.md})) ${pageGutter} clamp(calc(${spacing['2xl']} + ${spacing.md}), 8vw, calc(${spacing['2xl']} + ${spacing['2xl']} + ${spacing.sm}))`,
}

const headProps = css(pageHeadCss, {
	'--display': 'grid',
	'--justify-items': 'center',
	'--gap': spacing.lg,
	'--{&_h1}_margin': 0,
	'--{&_h1}_font-size': 'clamp(2.1rem, 5vw, 3.2rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.028em',
	'--{&_h1}_line-height': 1.06,
	'--{&_h1}_text-wrap': 'balance',
	'--{&_h1_em}_font-style': 'normal',
	'--{&_h1_em}_color': colors.primaryText,
	'--{&>p}_margin': 0,
	'--{&>p}_max-width': '38rem',
	'--{&>p}_font-size': '1.1rem',
	'--{&>p}_line-height': 1.55,
	'--{&>p}_color': colors.textMuted,
	'--{&>p}_text-wrap': 'pretty',
})

const heroIconCss = css(agentMaskCss, {
	'--width': '96px',
	'--height': '96px',
	'--color': colors.text,
}).style

const videoCss = {
	'--position': 'relative',
	'--width': '100%',
	'--aspect-ratio': '16 / 9',
	'--background-color': '#000',
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '1.25rem',
	'--overflow': 'hidden',
}

const sectionHeadingCss = {
	'--margin': 0,
	'--font-size': '1.6rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.02em',
	'--line-height': 1.2,
}

const sectionProps = css(stackCss('lg'), {
	'--{&_h2}_margin': sectionHeadingCss['--margin'],
	'--{&_h2}_font-size': sectionHeadingCss['--font-size'],
	'--{&_h2}_font-weight': sectionHeadingCss['--font-weight'],
	'--{&_h2}_letter-spacing': sectionHeadingCss['--letter-spacing'],
	'--{&_h2}_line-height': sectionHeadingCss['--line-height'],
})

const connectProps = css(stackCss('lg'), {
	'--padding': `clamp(${spacing.lg}, 3vw, ${spacing.xl})`,
	'--border': `1px solid ${colors.border}`,
	'--border-radius': '1.25rem',
	'--background': colors.surface,
	'--{&_h2}_margin': sectionHeadingCss['--margin'],
	'--{&_h2}_font-size': sectionHeadingCss['--font-size'],
	'--{&_h2}_font-weight': sectionHeadingCss['--font-weight'],
	'--{&_h2}_letter-spacing': sectionHeadingCss['--letter-spacing'],
	'--{&_h2}_line-height': sectionHeadingCss['--line-height'],
	'--{&_ol}_margin': 0,
	'--{&_ol}_padding-left': spacing.lg,
	'--{&_ol}_display': 'grid',

	// An auto track sizes to the longest command, so the field and Copy
	// spill past the card on every /with page that shares this list.
	'--{&_ol}_grid-template-columns': 'minmax(0, 1fr)',
	'--{&_ol}_gap': spacing.md,
	'--{&_ol}_min-width': '0',
	'--{&_li}_min-width': '0',
	'--{&_li::marker}_font-weight': 700,
	'--{&_li::marker}_color': colors.primaryText,
	'--{&_li>p}_margin': 0,
	'--{&_li>p}_line-height': 1.55,
})

const primaryActionCss = {
	'--display': 'grid',
	'--justify-items': 'start',
	'--gap': spacing.md,
	'--{&_p}_margin': 0,
	'--{&_p}_max-width': '38rem',
	'--{&_p}_line-height': 1.55,
	'--{&_p}_color': colors.textMuted,
	'--{&_p}_text-wrap': 'pretty',
}

const primaryActionButtonCss = { '--text-decoration': 'none' }

const alternativeTitleCss = {
	'--margin': 0,
	'--padding-top': spacing.lg,
	'--border-top': `1px solid ${colors.border}`,
	'--font-size': '1rem',
	'--font-weight': 650,
	'--line-height': 1.4,
}

const stepLinkCss = {
	'--display': 'inline-block',
	'--font-weight': 600,
	'--color': colors.primaryText,
	'--text-decoration': 'none',
	'--hover_text-decoration': 'underline',
}

const codeRowCss = {
	'--display': 'grid',
	'--grid-template-columns': 'minmax(0, 1fr) auto',
	'--align-items': 'start',
	'--gap': spacing.sm,
	'--justify-self': 'stretch',
	'--min-width': '0',
	'--{&_pre}_min-width': '0',
	'--{&_pre}_margin': 0,
	'--{&_pre}_padding': `${spacing.sm} ${spacing.md}`,
	'--{&_pre}_overflow-x': 'auto',
	'--{&_pre}_border': `1px solid ${colors.border}`,
	'--{&_pre}_border-radius': '0.6rem',
	'--{&_pre}_font-family': typography.fontFamilyMono,
	'--{&_pre}_font-size': '0.85rem',
	'--{&_pre}_line-height': 1.5,
}

const stepBodyCss = stackCss('sm', 'start')

const genericNoteCss = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--line-height': 1.55,
}

const promptCss = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': `${spacing.md} ${spacing.md}`,
	'--padding-top': spacing.lg,
	'--border-top': `1px solid ${colors.border}`,
	'--{&_p}_margin': 0,
	'--{&_p}_color': colors.textMuted,
}

const moreCss = {
	'--margin': 0,
	'--font-size': '0.95rem',
	'--{&_a}_color': colors.primaryText,
	'--{&_a}_font-weight': 550,
}

const primitivesCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'grid',
	'--gap': `${spacing.md} ${spacing.lg}`,
	'--grid-template-columns': 'repeat(auto-fit, minmax(14rem, 1fr))',
	'--{&_a}_font-weight': 700,
	'--{&_a}_font-size': '1.05rem',
	'--{&_a}_text-transform': 'capitalize',
	'--{&_a}_color': colors.text,
	'--{&_a}_text-decoration': 'none',
	'--{&_a:hover}_color': colors.primaryText,
	'--{&_li}_display': 'grid',
	'--{&_li}_grid-template-columns': 'minmax(0, 1fr)',
	'--{&_li}_align-content': 'start',
	'--{&_li}_gap': spacing['xs'],
	'--{&_p}_margin': 0,
	'--{&_p}_color': colors.textMuted,
	'--{&_p}_line-height': 1.5,
}

const teamLeadCss = { '--margin': 0, '--color': colors.textMuted }

const othersCss = {
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': spacing.sm,
	'--{&_a}_display': 'inline-flex',
	'--{&_a}_align-items': 'center',
	'--{&_a}_gap': spacing.sm,
	'--{&_a}_min-height': '44px',
	'--{&_a}_padding': `0 ${spacing.md}`,
	'--{&_a}_border': `1px solid ${colors.border}`,
	'--{&_a}_border-radius': '999px',
	'--{&_a}_color': colors.text,
	'--{&_a}_text-decoration': 'none',
	'--{&_a}_font-weight': 550,
	'--{&_a:hover}_border-color': colors.primaryText,
	'--{&_a>span}_display': agentMaskCss['--display'],
	'--{&_a>span}_background-color': agentMaskCss['--background-color'],
	'--{&_a>span}_mask': agentMaskCss['--mask'],
	'--{&_a>span}_width': '20px',
	'--{&_a>span}_height': '20px',
}
