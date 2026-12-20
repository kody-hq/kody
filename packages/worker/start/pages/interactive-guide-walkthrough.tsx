import { mergeProps } from '@base-ui/react/merge-props'
import { css, type TokenamiProperties } from '@tokenami/css'
import { publicAsset } from '../public-assets.ts'

import type { ReactNode, CSSProperties } from 'react'
import { CopyCodeBlock } from '../components/copy-code-block.tsx'
import { KodyMark } from '../components/kody-mark.tsx'
import {
	type HighlightedCode,
	highlightSnippetKey,
} from '#universal/highlighted-code.ts'
import { renderIcon } from '../components/icon.tsx'
import {
	walkthroughHostForAct,
	walkthroughHostMarkUrl,
	type WalkthroughHost,
	type WalkthroughHostPick,
} from '#universal/walkthrough-hosts.ts'
import {
	type TranscriptAct,
	type TranscriptFile,
	type TranscriptInput,
	type TranscriptLine,
	type TranscriptTool,
	transcriptFileLang,
} from '#client/routes/interactive-guide-transcript.ts'
import { renderWalkthroughKicker } from './walkthrough-ask-kicker.tsx'
import { getAccentCalloutCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

/**
 * Shared interactive-guide transcript renderer (How Kody works, Google OAuth,
 * and later siblings). Tool calls are native <details> so they work without
 * JavaScript. CopyCodeBlock owns its clipboard interaction.
 */
export function renderInteractiveGuideWalkthrough(input: {
	lead: ReactNode
	acts: Array<TranscriptAct>
	afterActs?: ReactNode
	highlights?: Record<string, HighlightedCode>
	hosts?: WalkthroughHostPick
	/** Keep dynamic transcript DOM out of Chrome Translate (KODY-7N). */
	lockTranslation?: boolean
}) {
	return (
		<div
			translate={input.lockTranslation ? 'no' : undefined}

			{...mergeProps(
				{ className: input.lockTranslation ? 'notranslate' : undefined },
				css(walkthroughCss),
			)}
		>
			<p {...css(leadCss)}>{input.lead}</p>

			{input.acts.map((act) => (
				<section
					key={act.id}
					{...css(actCss)}
					aria-labelledby={`${act.id}-title`}
				>
					{act.later ? (
						<p className={laterClass} aria-hidden="true">
							{act.later}
						</p>
					) : null}
					{act.kicker ? (
						<p
							{...css(
								act.id === input.acts[0]?.id ? exampleKickerCss : kickerCss,
							)}
						>
							{renderWalkthroughKicker(act.kicker, input.hosts)}
						</p>
					) : null}
					<h2 id={`${act.id}-title`}>{act.title}</h2>
					<ol className={threadClass}>
						{act.lines.map((line, index) => (
							<li key={`${act.id}-${index}`}>
								{renderInteractiveGuideLine(
									line,
									input.highlights,
									walkthroughHostForAct(input.hosts, act.id),
								)}
							</li>
						))}
					</ol>
				</section>
			))}

			{input.afterActs}
		</div>
	)
}

export function renderInteractiveGuideLine(
	line: TranscriptLine,
	highlights?: Record<string, HighlightedCode>,
	host?: WalkthroughHost,
) {
	switch (line.role) {
		case 'user':
			return (
				<figure {...mergeProps({ className: 'landing-loop-you' }, youProps)}>
					<figcaption>
						You
						{renderUserIcon()}
					</figcaption>
					<blockquote>
						<p>{line.text}</p>
					</blockquote>
				</figure>
			)
		case 'agent': {
			const reasoning = line.tone === 'reasoning'
			return (
				<figure {...css(reasoning ? agentReasoningCss : agentCss)}>
					<figcaption>
						{host ? renderAgentMark(host) : renderAgentIcon()}
						{host?.label ?? 'Agent'}
					</figcaption>
					<blockquote>
						<p>{reasoning ? `Reasoning: ${line.text}` : line.text}</p>
					</blockquote>
				</figure>
			)
		}
		case 'email':
			return (
				<figure {...emailProps}>
					<figcaption>
						{renderEmailIcon()}
						Email
					</figcaption>
					<blockquote>
						<p {...css(emailSubjectCss)}>{line.subject}</p>
						<p {...css(emailBodyCss)}>{line.text}</p>
					</blockquote>
				</figure>
			)
		case 'tools':
			return (
				<div {...css(toolsCss)}>
					{line.tools.map((tool) => renderToolCall(tool, highlights))}
				</div>
			)
		case 'files':
			return renderFiles(line, highlights)
		default: {
			const exhaustive: never = line
			return exhaustive
		}
	}
}

const leadingInputNames = ['conversationId', 'memoryContext'] as const

function sortToolInputs(inputs: Array<TranscriptInput>) {
	return [...inputs].sort((left, right) => {
		if (left.name === 'code' || right.name === 'code') {
			if (left.name === 'code' && right.name !== 'code') return 1
			if (right.name === 'code' && left.name !== 'code') return -1
		}
		const leftLead = leadingInputNames.indexOf(
			left.name as (typeof leadingInputNames)[number],
		)
		const rightLead = leadingInputNames.indexOf(
			right.name as (typeof leadingInputNames)[number],
		)
		const leftRank = leftLead === -1 ? leadingInputNames.length : leftLead
		const rightRank = rightLead === -1 ? leadingInputNames.length : rightLead
		return leftRank - rightRank
	})
}

function renderWalkthroughCode(
	highlights: Record<string, HighlightedCode> | undefined,
	code: string,
	lang: string,
) {
	return (
		<CopyCodeBlock
			copy={false}
			code={code}
			lang={lang}
			highlighted={highlights?.[highlightSnippetKey({ code, lang })]}
		/>
	)
}

function renderFiles(
	line: Extract<TranscriptLine, { role: 'files' }>,
	highlights?: Record<string, HighlightedCode>,
) {
	return (
		<div {...css(toolsCss)}>
			<details {...css(toolCss)}>
				<summary>
					<span {...css(toolNameCss)}>files</span>
					<span {...css(toolSummaryCss)}>{line.summary}</span>
				</summary>
				<div {...css(toolBodyCss)}>
					<aside {...toolNoteProps} role="note">
						{renderInfoIcon()}
						<p>{renderNotedText(line.note)}</p>
					</aside>
					{line.files.map((file) => renderCloneFile(file, highlights))}
				</div>
			</details>
		</div>
	)
}

function renderCloneFile(
	file: TranscriptFile,
	highlights?: Record<string, HighlightedCode>,
) {
	const lang = transcriptFileLang(file.path, file.lang)
	return (
		<details key={file.path} {...css(toolCss)}>
			<summary>
				<span {...css(toolNameCss)}>{file.path}</span>
				<span {...css(toolSummaryCss)}>{file.summary}</span>
			</summary>
			<div {...css(toolBodyCss)}>
				{renderWalkthroughCode(highlights, file.content, lang)}
			</div>
		</details>
	)
}

function renderToolCall(
	tool: TranscriptTool,
	highlights?: Record<string, HighlightedCode>,
) {
	return (
		<details key={`${tool.name}-${tool.summary}`} {...css(toolCss)}>
			<summary>
				<span {...css(toolNameCss)}>
					{isKodyToolName(tool.name) ? renderKodyMark() : null}
					{tool.name}
				</span>
				<span {...css(toolSummaryCss)}>{tool.summary}</span>
			</summary>
			<div {...css(toolBodyCss)}>
				<aside {...toolNoteProps} role="note">
					{renderInfoIcon()}
					<p>{renderNotedText(tool.note)}</p>
				</aside>
				{sortToolInputs(tool.inputs).map((input) =>
					renderInput(input, highlights),
				)}
				<hr {...css(ioRuleCss)} />
				<div className={paneClass}>
					<span className={paneLabelClass}>Returns</span>
					{renderWalkthroughCode(
						highlights,
						tool.result,
						tool.resultLang ?? 'json',
					)}
				</div>
			</div>
		</details>
	)
}

function isKodyToolName(name: string) {
	return name === 'search' || name === 'execute'
}

function renderUserIcon() {
	return renderIcon('user', { size: '1em' })
}

function renderAgentMark(host: WalkthroughHost) {
	return (
		<span
			{...css(agentMarkCss, {
				'--chip-icon': `url("${publicAsset(walkthroughHostMarkUrl(host))}")`,
			} as CSSProperties)}
			aria-hidden="true"
		></span>
	)
}

function renderEmailIcon() {
	return renderIcon('mail', { size: '1em' })
}

function renderAgentIcon() {
	return (
		<svg
			viewBox="0 0 24 24"
			width="1em"
			height="1em"
			aria-hidden="true"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<rect x="5" y="8" width="14" height="11" rx="2.5" />
			<path d="M12 8V5" />
			<circle cx="12" cy="4.5" r="1" fill="currentColor" />
			<circle cx="9" cy="13.5" r="1" fill="currentColor" />
			<circle cx="15" cy="13.5" r="1" fill="currentColor" />
		</svg>
	)
}

function renderNotedText(note: string) {
	return note.split(/(`[^`]+`)/).map((part, index) => {
		if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
			return <code key={index}>{part.slice(1, -1)}</code>
		}
		return part
	})
}

function renderInfoIcon() {
	return renderIcon('information', { size: '1em' })
}

function renderKodyMark() {
	return <KodyMark size={12} {...css(inlineMarkCss)} />
}

function renderInput(
	input: TranscriptInput,
	highlights?: Record<string, HighlightedCode>,
) {
	const lang = input.lang ?? 'json'
	return (
		<div className={paneClass} data-kind={input.kind}>
			<span className={paneLabelClass}>{input.name}</span>
			{renderWalkthroughCode(highlights, input.value, lang)}
		</div>
	)
}

const walkthroughCss = {
	'--margin-top': `clamp(${spacing.xl}, 4vw, ${spacing['2xl']})`,
	'--min-width': '0',
	'--max-width': '100%',
} satisfies TokenamiProperties

const leadCss = {
	'--margin': `0 0 clamp(${spacing.xl}, 5vw, ${spacing['2xl']})`,
	'--color': colors.textMuted,
	'--font-size': '1.05rem',
	'--text-wrap': 'pretty',
} satisfies TokenamiProperties

export const interactiveGuideActCss = {
	// Stay in the docs article column. Viewport-centered `getArticleBreakoutCss`
	// was for the old standalone guide page; inside the sidebar shell it
	// paints over the nav.
	'--margin-top': `clamp(${spacing.xl}, 6vw, calc(${spacing['2xl']} + ${spacing.sm}))`,
	'--min-width': '0',
	'--max-width': '100%',
	'--{&_h2}_margin': `${spacing.xs} 0 0`,
	'--{&_h2}_font-size': '1.55rem',
	'--{&_h2}_font-weight': 720,
	'--{&_h2}_letter-spacing': '-0.02em',
} satisfies TokenamiProperties

const actCss = interactiveGuideActCss

export const interactiveGuideKickerCss = {
	'--margin': 0,
	'--font-size': '0.78rem',
	'--font-weight': 600,
	'--letter-spacing': '0.12em',
	'--text-transform': 'uppercase',
	'--color': colors.primaryText,
} satisfies TokenamiProperties

const kickerCss = interactiveGuideKickerCss

const [laterClass] = css.compose({
	'--margin': '0 0 var(--space_md)',
	'--text-align': 'center',
	'--font-size': '0.72rem',
	'--font-weight': 700,
	'--letter-spacing': '0.14em',
	'--text-transform': 'uppercase',
	'--color': 'var(--color_text-muted)',
	'--{&::before,&::after}_content': '""',
	'--{&::before,&::after}_display': 'inline-block',
	'--{&::before,&::after}_width': '2.4rem',
	'--{&::before,&::after}_height': '1px',
	'--{&::before,&::after}_margin': '0 var(--space_sm)',
	'--{&::before,&::after}_vertical-align': 'middle',
	'--{&::before,&::after}_background-color': 'var(--color_border)',
})()

const exampleKickerCss = {
	'--margin': 0,
	'--font-size': '0.95rem',
	'--font-weight': 600,
	'--color': colors.primaryText,
	'--text-wrap': 'pretty',
} satisfies TokenamiProperties

const [threadClass] = css.compose({
	'--list-style': 'none',
	'--margin': 'var(--space_lg) 0 0',
	'--padding': 0,
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--min-width': '0',
	'--{&>*}_min-width': '0',
})()

const captionIconGap = '0.35em'

const agentMarkCss = {
	'--width': '1em',
	'--height': '1em',
	'--flex': 'none',
	'--background': 'currentColor',
	'--mask-image': 'var(--chip-icon)',
	'--mask-position': 'center',
	'--mask-size': 'contain',
	'--mask-repeat': 'no-repeat',
} satisfies TokenamiProperties

const bubbleCss = {
	'--margin': 0,
	'--min-width': '0',
	'--max-width': '100%',
	'--{&_figcaption}_display': 'flex',
	'--{&_figcaption}_align-items': 'center',
	'--{&_figcaption}_gap': captionIconGap,
	'--{&_figcaption}_margin': 0,
	'--{&_figcaption}_font-size': '0.75rem',
	'--{&_figcaption}_font-weight': 650,
	'--{&_figcaption}_letter-spacing': '0.06em',
	'--{&_figcaption}_text-transform': 'uppercase',
	'--{&_figcaption}_color': colors.textMuted,
	'--{&_blockquote}_margin': `${spacing.xs} 0 0`,
	'--{&_blockquote}_padding': `${spacing.sm} ${spacing.md}`,
	'--{&_blockquote}_border-radius': radius.lg,
	'--{&_blockquote}_border': `1px solid ${colors.border}`,
	'--{&_blockquote}_min-width': '0',
	'--{&_p}_margin': 0,
	'--{&_p}_min-width': '0',
	'--{&_p}_text-wrap': 'pretty',

	// Long tokens (prefilled /connect/oauth URLs) have no wrap points.
	// `anywhere` also shrinks grid min-content; `break-word` does not.
	'--{&_p}_overflow-wrap': 'anywhere',
	'--{&_p}_white-space': 'pre-line',
} satisfies TokenamiProperties

const youProps = css(bubbleCss, {
	'--{&_figcaption}_justify-content': 'flex-end',
	'--{&_figcaption}_text-align': 'right',
	'--{&_blockquote}_margin-inline-start': 'auto',
	'--{&_blockquote}_max-width': 'min(36rem, 100%)',
	'--{&_blockquote}_background-color': colors.primarySoftest,
	'--{&_blockquote}_border-color': colors.primarySoft,
})

const agentCss = css(bubbleCss, {
	'--{&_blockquote}_background-color': colors.surface,
}).style

const emailProps = css(agentCss)

const emailSubjectCss = { '--font-weight': 650 } satisfies TokenamiProperties

const emailBodyCss = {
	'--margin': `${spacing.xs} 0 0`,
	'--white-space': 'pre-line',
} satisfies TokenamiProperties

const agentReasoningCss = css(bubbleCss, {
	'--{&_blockquote}_margin': `${spacing.xs} 0 0`,
	'--{&_blockquote}_padding': 0,
	'--{&_blockquote}_border': 'none',
	'--{&_blockquote}_background-color': 'transparent',
	'--{&_p}_margin': 0,
	'--{&_p}_min-width': '0',
	'--{&_p}_font-size': '0.92rem',
	'--{&_p}_font-style': 'italic',
	'--{&_p}_color': colors.textMuted,
	'--{&_p}_text-wrap': 'pretty',
	'--{&_p}_overflow-wrap': 'anywhere',
	'--{&_p}_white-space': 'pre-line',
}).style

export const interactiveGuideToolsCss = {
	'--display': 'grid',
	'--gap': spacing.sm,
	'--min-width': '0',
} satisfies TokenamiProperties

const toolsCss = interactiveGuideToolsCss

export const interactiveGuideToolCss = {
	'--min-width': '0',
	'--border': `1px solid ${colors.border}`,
	'--border-radius': radius.lg,
	'--background-color': colors.surface,
	'--{&_summary}_display': 'grid',
	'--{&_summary}_grid-template-columns': 'auto auto 1fr',
	'--{&_summary}_column-gap': spacing.sm,
	'--{&_summary}_row-gap': spacing.xs,
	'--{&_summary}_align-items': 'center',
	'--{&_summary}_padding': `${spacing.sm} ${spacing.md}`,
	'--{&_summary}_cursor': 'pointer',
	'--{&_summary}_list-style': 'none',
	'--{&_summary::-webkit-details-marker}_display': 'none',
	'--{&_summary::before}_content': '""',
	'--{&_summary::before}_width': '0.38em',
	'--{&_summary::before}_height': '0.38em',
	'--{&_summary::before}_margin-inline-end': `calc(${spacing.sm} * 0.5)`,
	'--{&_summary::before}_border-right': `2px solid ${colors.textMuted}`,
	'--{&_summary::before}_border-bottom': `2px solid ${colors.textMuted}`,
	'--{&_summary::before}_transform': 'rotate(-45deg)',
	'--{&_summary::before}_transition': 'transform 140ms ease',
	'--{&[open]_summary}_border-bottom': `1px solid ${colors.border}`,
	'--{&[open]_summary::before}_transform': 'rotate(45deg)',
} satisfies TokenamiProperties

const toolCss = interactiveGuideToolCss

export const interactiveGuideToolNameCss = {
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': captionIconGap,
	'--font-family': typography.fontFamily,
	'--font-size': '0.82rem',
	'--font-weight': 700,
	'--color': colors.primaryText,
} satisfies TokenamiProperties

const toolNameCss = interactiveGuideToolNameCss

const inlineMarkCss = {
	'--width': '1em',
	'--height': '1em',
	'--display': 'block',

	// Brand guide: black on light / white on dark. Do not inherit the
	// tool-name accent (`colors.primaryText`).
	'--color': colors.text,
} satisfies TokenamiProperties

export const interactiveGuideToolSummaryCss = {
	'--font-size': '0.92rem',
	'--color': colors.textMuted,
} satisfies TokenamiProperties

const toolSummaryCss = interactiveGuideToolSummaryCss

const toolNoteProps = css(getAccentCalloutCss(), {
	'--grid-template-columns': 'auto 1fr',
	'--align-items': 'start',
	'--column-gap': spacing.sm,
	'--padding': `${spacing.sm} ${spacing.md}`,
	'--color': colors.text,
	'--{&_svg}_width': '1.15em',
	'--{&_svg}_height': '1.15em',
	'--{&_svg}_margin-top': spacing.xs,
	'--{&_svg}_color': colors.primaryText,
	'--{&_p}_margin': 0,
	'--{&_p}_min-width': '0',
	'--{&_p}_font-size': '0.95rem',
	'--{&_p}_text-wrap': 'pretty',
	'--{&_p}_overflow-wrap': 'anywhere',
	'--{&_code}_font': '500 0.9em/1.2 ui-monospace, "SF Mono", Menlo, monospace',
	'--{&_code}_background-color': colors.primarySoftest,
	'--{&_code}_border': `1px solid ${colors.primarySoft}`,
	'--{&_code}_border-radius': '5px',
	'--{&_code}_padding': `0.1em ${spacing.xs}`,
	'--{&_code}_overflow-wrap': 'anywhere',
})

export const interactiveGuideToolBodyCss = {
	'--padding': spacing.md,
	'--display': 'grid',
	'--gap': spacing.sm,
	'--min-width': '0',
	'--{&>*}_min-width': '0',
} satisfies TokenamiProperties

const toolBodyCss = interactiveGuideToolBodyCss

const ioRuleCss = {
	'--margin': `${spacing.xs} 0`,
	'--border': 'none',
	'--border-top': `1px solid ${colors.border}`,
} satisfies TokenamiProperties

const [paneClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--min-width': '0',
	'--{&[data-kind="memory"]>span}_background-color':
		'var(--color_primary-soft)',
	'--{&[data-kind="memory"]>span}_color': 'var(--color_primary-text)',
})()

const [paneLabelClass] = css.compose({
	'--padding': '0.1rem var(--space_sm)',
	'--justify-self': 'start',
	'--border-radius': 'var(--radius_full)',
	'--background-color': 'var(--color_primary-softest)',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.72rem',
	'--font-weight': 700,
	'--letter-spacing': '0.04em',
	'--text-transform': 'uppercase',
})()

export const interactiveGuideMutedLeadCss = {
	'--margin': `${spacing.sm} 0 ${spacing.md}`,
	'--color': colors.textMuted,
	'--text-wrap': 'pretty',
	'--{&_code}_font-size': '0.9em',
} satisfies TokenamiProperties
