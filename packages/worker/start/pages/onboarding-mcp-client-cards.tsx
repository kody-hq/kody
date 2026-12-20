import { css, type TokenamiProperties } from '@tokenami/css'
import { TextLink } from '../components/text-link.tsx'
import { Button } from '../components/button.tsx'
import { publicAsset } from '../public-assets.ts'

import type { ReactNode } from 'react'
import { SiteLink } from '../components/site-link.tsx'
import { CopyTextButton } from '../components/copy-text-button.tsx'
import {
	colors,
	radius,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import {
	getAccentCalloutCss,
	nativeDisclosureCss,
} from '#universal/styles/style-primitives.ts'
import { renderHighlightedCode } from '../components/syntax-highlight.tsx'
import {
	highlightSnippetKey,
	plainHighlightedCode,
	type HighlightedCode,
} from '#universal/highlighted-code.ts'

type CopyCardProps = {
	label: string
	value: string
	copyLabel: string
	variant?: 'pill' | 'ghost'
	lang?: string | null
	highlights?: Record<string, HighlightedCode>
	/** Connect-flow copies only. Prompt copies leave this unset. */
	signalsConnectAction?: boolean
}

/**
 * Config snippet, ported from the prototype's `.snippet`: a labeled well on
 * the page ground with an uppercase display-face label and its copy button in
 * the header row. `pill` maps to the redesign's green pill; `ghost` is the
 * default and stays the quiet bordered button for follow-up copies.
 */
export function CopyCard(props: CopyCardProps) {
	return (
		<div className={snippetClass}>
			<div {...css(snippetHeadCss)}>
				<span {...css(snippetLabelCss)}>{props.label}</span>
				<div {...css(snippetActionCss)}>
					<CopyTextButton
						value={props.value}
						idleLabel={props.copyLabel}
						variant={props.variant ?? 'ghost'}
						size={props.signalsConnectAction ? 'md' : 'sm'}
						signalsConnectAction={props.signalsConnectAction}
					/>
				</div>
			</div>
			<div {...css(snippetPreCss)}>
				{renderHighlightedCode(
					props.highlights?.[
						highlightSnippetKey({
							code: props.value,
							lang: props.lang,
						})
					] ?? plainHighlightedCode(props.value, props.lang),
				)}
			</div>
		</div>
	)
}

type CopyCardDetailsProps = CopyCardProps & {
	summaryLead: string
	summaryCode?: string
}

type OnboardingManualDetailsProps = {
	summaryLead: string
	summaryCode?: string
	children: ReactNode
}

/**
 * Collapsed alternative install path. Closed unless the caller sets `open`
 * on `<details>`.
 */
export function OnboardingManualDetails(props: OnboardingManualDetailsProps) {
	return (
		<details
			data-testid="onboarding-mcp-manual-json"
			{...css(nativeDisclosureCss)}
		>
			<summary>
				{props.summaryLead}
				{props.summaryCode ? (
					<>
						{' '}
						<code>{props.summaryCode}</code>
					</>
				) : null}
				:
			</summary>
			<div>{props.children}</div>
		</details>
	)
}

/**
 * Collapsed manual snippet: the lead sentence is the summary, the copy
 * well sits inside.
 */
export function CopyCardDetails(props: CopyCardDetailsProps) {
	return (
		<OnboardingManualDetails
			summaryLead={props.summaryLead}
			summaryCode={props.summaryCode}
		>
			<CopyCard
				highlights={props.highlights}
				label={props.label}
				value={props.value}
				copyLabel={props.copyLabel}
				lang={props.lang}
				variant={props.variant}
				signalsConnectAction={props.signalsConnectAction}
			/>
		</OnboardingManualDetails>
	)
}

type AppIconCardProps = {
	src: string
	downloadName: string
}

/**
 * ChatGPT wants a PNG you can upload. Render the icon so right-click /
 * long-press Save as works, and keep a same-origin download link.
 */
export function AppIconCard(props: AppIconCardProps) {
	return (
		<div data-testid="onboarding-mcp-app-icon" className={snippetClass}>
			<div {...css(appIconBodyCss)}>
				<img
					src={publicAsset(props.src)}
					alt="Kody app icon"
					width={256}
					height={256}
					{...css(appIconImgCss)}
				/>
				<TextLink tone="muted" href={props.src} download={props.downloadName}>
					Download App Icon
				</TextLink>
				<p {...css(appIconHintCss)}>
					Right-click the icon and choose Save as (on a phone, long-press), then
					upload it in ChatGPT. Icons over 10 KB are rejected.
				</p>
			</div>
		</div>
	)
}

type ClientWarningProps = {
	children: string
}

/** Quiet danger note — red accent, not the green authenticate well. */
export function ClientWarning(props: ClientWarningProps) {
	return (
		<p
			{...css(clientDangerCss)}
			role="note"
			data-testid="onboarding-agent-warning"
		>
			{props.children}
		</p>
	)
}

type McpSetupNoteProps = {
	availability: string
	href: string
	linkLabel: string
	directoryListing: string
}

/**
 * Amber caution under ChatGPT and Codex MCP steps: a setup note, plus a
 * pointer away from the frozen directory listing. Same quiet callout
 * language as {@link ClientWarning}, warning tone instead of danger.
 */
export function McpSetupNote(props: McpSetupNoteProps) {
	return (
		<div
			{...css(clientCautionCss)}
			role="note"
			data-testid="onboarding-mcp-setup-note"
		>
			<p className={mcpSetupNoteParagraphClass}>
				{props.availability} See{' '}
				<SiteLink href={props.href} target="_blank" rel="noreferrer noopener">
					{props.linkLabel}
				</SiteLink>
				.
			</p>
			<p className={mcpSetupNoteParagraphClass}>{props.directoryListing}</p>
		</div>
	)
}

/** Numbered host-side steps shown under a primary action. */
export function McpSetupSteps(props: {
	steps: ReadonlyArray<string>
	/** Continues numbering when copy cards split one list. */
	start?: number
}) {
	return (
		<ol
			data-testid="onboarding-mcp-setup-steps"
			start={props.start}
			{...css(mcpSetupStepsCss)}
		>
			{props.steps.map((step) => (
				<li key={step}>{step}</li>
			))}
		</ol>
	)
}

export function PrimaryActionLink(props: {
	href: string
	label: string
	external?: boolean
}) {
	return (
		<div className={deepLinkClass}>
			<Button
				href={props.href}
				target={props.external ? '_blank' : undefined}
				rel={props.external ? 'noreferrer noopener' : undefined}
				data-onboarding-connect-action="true"
				variant="primary"
				size="lg"
			>
				{props.label}
			</Button>
		</div>
	)
}

export function InstallDeepLink(props: {
	href: string
	label: 'Add to Cursor' | 'Add to VS Code'
}) {
	return (
		<div className={deepLinkClass}>
			<Button
				href={props.href}
				data-onboarding-connect-action="true"
				variant="primary"
				size="lg"
			>
				{props.label}
			</Button>
			<small className={deepLinkNoteClass}>
				Your client will still ask you to authorize access afterwards.
			</small>
		</div>
	)
}

export function PluginPrimaryInstall(props: {
	href: string
	label: 'Add to Cursor' | 'Add to Cursor Local' | 'Add to Cursor Cloud'
	alternativeValue?: string
	alternativeCopyLabel?: string
}) {
	return (
		<div data-testid="onboarding-mcp-plugin-primary" className={deepLinkClass}>
			<Button
				href={props.href}
				data-onboarding-connect-action="true"
				variant="primary"
				size="lg"
			>
				{props.label}
			</Button>
			{props.alternativeValue ? (
				<p
					data-testid="onboarding-mcp-plugin-alternative"
					{...css(pluginAlternativeCss)}
				>
					Or do this: <code>{props.alternativeValue}</code>
					<CopyTextButton
						value={props.alternativeValue}
						idleLabel="Copy"
						variant="chip"
						ariaLabel={props.alternativeCopyLabel}
						signalsConnectAction
					/>
				</p>
			) : null}
			<small className={deepLinkNoteClass}>
				Your client will still ask you to authorize access afterwards.
			</small>
		</div>
	)
}

const [deepLinkClass] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--justify-items': 'start',
})()

const [deepLinkNoteClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.88rem',
})()

const pluginAlternativeCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': `${spacing.xs} ${spacing.sm}`,
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.88rem',
	'--max-width': '72ch',
	'--{&_code}_overflow-wrap': 'anywhere',
}

/* Config snippets: labeled wells with their copy button in the header. */
const [snippetClass] = css.compose({
	'--border':
		'1px solid color-mix(in srgb, var(--color_border) 65%, var(--color_surface))',
	'--border-radius': 'var(--radius_card)',
	'--background-color': 'var(--color_background)',
	'--overflow': 'hidden',
	'--min-width': '0',
	'--width': '100%',
})()

const snippetHeadCss: TokenamiProperties = {
	'--display': 'flex',
	'--justify-content': 'space-between',
	'--align-items': 'center',
	'--gap': spacing.sm,
	'--padding': `${spacing.sm} ${spacing.sm} ${spacing.sm} ${spacing.md}`,
	'--border-bottom': `1px solid color-mix(in srgb, ${colors.border} 65%, ${colors.surface})`,
	'--max-720_flex-wrap': 'wrap',
}

const snippetLabelCss: TokenamiProperties = {
	'--font': `700 0.75rem/1 ${typography.fontFamilyDisplay}`,
	'--text-transform': 'uppercase',
	'--letter-spacing': '0.09em',
	'--color': colors.textMuted,
}

/* Header copy buttons run one size down from the standalone pills. */
const snippetActionCss: TokenamiProperties = {
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--justify-content': 'flex-end',
	'--gap': spacing.sm,
	'--{&>button,&>a}_font-size': '0.88rem',
	'--{&>button,&>a}_padding': `${spacing.sm} ${spacing.md}`,
}

const appIconBodyCss: TokenamiProperties = {
	'--display': 'grid',
	'--justify-items': 'start',
	'--gap': spacing.md,
	'--padding': `${spacing.md} ${spacing.md}`,
}

const appIconImgCss: TokenamiProperties = {
	'--display': 'block',
	'--width': 'min(256px, 100%)',
	'--height': 'auto',
	'--aspect-ratio': '1',
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
}

const appIconHintCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.textMuted,
	'--font-size': '0.88rem',
	'--max-width': '48ch',
}

const snippetPreCss: TokenamiProperties = {
	'--{&_pre}_margin': 0,
	'--{&_pre}_padding': `${spacing.md} ${spacing.md}`,
	'--{&_:is(pre,pre_code)}_font':
		'500 0.92rem/1.6 ui-monospace, "SF Mono", Menlo, monospace',
	'--{&_pre}_white-space': 'pre-wrap',
	'--{&_pre}_word-break': 'break-word',
	'--{&_pre}_background-color': 'transparent',
	'--{&_pre}_overflow': 'visible',
	'--{&_pre_code}_color': 'currentColor',
	'--{&_pre_code}_background-color': 'transparent',
	'--{&_pre_code}_border': 'none',
	'--{&_pre_code}_border-radius': '0',
	'--{&_pre_code}_padding': 0,
}

/** Gold/amber already used for caution chrome (fork-outdated copy). */
const warningAccent = 'oklch(0.72 0.14 85)'

function getClientNoteCss(accentColor: string) {
	return css(getAccentCalloutCss({ accentColor }), {
		'--margin': 0,
		'--padding': `${spacing.sm} ${spacing.md}`,
		'--background-color': `oklch(from ${accentColor} l c h / 0.08)`,
		'--color': colors.textMuted,
		'--font-size': typography.fontSize.sm,
		'--max-width': '72ch',
		'--{&_a}_color': colors.primaryText,
	}).style
}

const clientDangerCss = getClientNoteCss(colors.danger)
const clientCautionCss = getClientNoteCss(warningAccent)

const [mcpSetupNoteParagraphClass] = css.compose({
	'--margin': 0,
	'--siblings_margin-top': 'var(--space_sm)',
})()

const mcpSetupStepsCss: TokenamiProperties = {
	'--margin': 0,
	'--padding-left': spacing.lg,
	'--display': 'grid',
	'--gap': spacing.xs,
	'--color': colors.text,
	'--line-height': 1.5,
	'--max-width': '72ch',
}
