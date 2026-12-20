import { proseCss } from './prose.ts'
import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from './button.tsx'
import type { FormFlowState } from '#client/ui-actor.ts'

import { SiteLink } from './site-link.tsx'
import { TextLink } from './text-link.tsx'

import type { ReactNode } from 'react'
import { CopyTextButton } from './copy-text-button.tsx'
import { routes } from '#universal/routes.ts'

import { colors, spacing } from '#universal/styles/tokens.ts'
import {
	getSurfaceCardCss,
	packageDetailPageCss,
	visuallyHiddenCss,
} from '#universal/styles/style-primitives.ts'
import type { CommunityInstallOutcome } from '../community-types.ts'
import { Textarea } from './input.tsx'

export function renderMissingListing(title: string, message: string) {
	return (
		<article {...css(detailArticleCss)}>
			<SiteLink href={routes.community.href()} className={backLinkClass}>
				← Public packages
			</SiteLink>
			<header className={missingHeadClass}>
				<h1>{title}</h1>
				<p>{message}</p>
			</header>
		</article>
	)
}

export type InstallStripProps = {
	installMessage: string | null
	installOutcome: CommunityInstallOutcome | null
}

export function renderInstallStrip(props: InstallStripProps) {
	const installAnnouncement = props.installOutcome
		? props.installOutcome.alreadyInstalled
			? `You already forked this as ${props.installOutcome.targetName}. Kody kept that fork instead of making a duplicate.`
			: props.installOutcome.status === 'installed'
				? `Installed as ${props.installOutcome.targetName}.`
				: `Forked as ${props.installOutcome.targetName}; it needs adaptation before it can run.`
		: ''
	const hasVisibleContent = Boolean(
		props.installOutcome || props.installMessage,
	)
	return (
		<div
			data-testid="community-install"
			{...css(hasVisibleContent ? installStripCss : liveRegionOnlyCss)}
		>
			<p role="status" {...css(visuallyHiddenCss)}>
				{installAnnouncement}
			</p>
			{props.installOutcome ? (
				<div
					data-testid="community-install-next-steps"
					{...css(nextStepsCardCss)}
				>
					<p {...css({ '--margin': 0 })} aria-hidden="true">
						{installAnnouncement}
					</p>
					{props.installOutcome.status === 'installed' ? (
						<div className={buttonRowClass}>
							<CopyTextButton
								value={props.installOutcome.agentPrompt}
								idleLabel="Use in agent"
								variant="ghost"
								size="sm"
							/>
						</div>
					) : null}
				</div>
			) : null}
			{props.installMessage ? (
				<p {...css(errorTextCss)} role="alert">
					{props.installMessage}
				</p>
			) : null}
		</div>
	)
}

function renderReadmeHeading(agentsDocsHref?: string | null) {
	return (
		<div className={readmeHeadingRowClass}>
			<h2 id="readme-title">README</h2>
			{agentsDocsHref ? (
				<SiteLink
					href={agentsDocsHref}
					data-testid="community-agents-docs-link"
					className={agentsDocsLinkClass}
				>
					Agent docs
				</SiteLink>
			) : null}
		</div>
	)
}

export function renderReadmeSection(
	readme: Array<ReactNode>,
	agentsDocsHref?: string | null,
) {
	return (
		<section aria-labelledby="readme-title" {...css(readmeSectionCss)}>
			{renderReadmeHeading(agentsDocsHref)}
			<div data-testid="community-readme" {...css(readmeProseCss)}>
				{readme}
			</div>
		</section>
	)
}

export function renderEmptyReadme(agentsDocsHref?: string | null) {
	return (
		<section aria-labelledby="readme-title" {...css(readmeSectionCss)}>
			{renderReadmeHeading(agentsDocsHref)}
			<p data-testid="community-readme-empty" {...css(mutedTextCss)}>
				This package has no README yet.
			</p>
		</section>
	)
}

export type AdminFeatureSectionProps = {
	featured: boolean
	featureState: FormFlowState<'idle' | 'submitting' | 'error'>
	onToggleFeature: () => void
}

export function renderAdminFeatureSection(props: AdminFeatureSectionProps) {
	return (
		<section
			aria-labelledby="admin-feature-title"
			className={detailSectionClass}
			data-testid="community-admin-feature"
		>
			<h2 id="admin-feature-title">Admin: onboarding</h2>
			<p>
				{props.featured
					? 'This listing is featured as an onboarding starter package. Removing it hides it from onboarding immediately.'
					: 'Featuring offers this listing during onboarding. Featured is editorial placement, not a safety review.'}
			</p>
			<div {...css(sectionActionCss)}>
				<Button
					disabled={props.featureState.status === 'submitting'}
					aria-busy={props.featureState.status === 'submitting'}
					variant="secondary"
					onClick={props.onToggleFeature}
				>
					{props.featureState.status === 'submitting'
						? 'Saving…'
						: props.featured
							? 'Remove from onboarding'
							: 'Feature in onboarding'}
				</Button>
			</div>
			{('message' in props.featureState ? props.featureState.message : null) ? (
				<p {...css(errorTextCss)} role="alert">
					{'message' in props.featureState ? props.featureState.message : null}
				</p>
			) : null}
		</section>
	)
}

export type ReportDisclosureProps = {
	loggedIn: boolean
	reportReason: string
	reportState: FormFlowState<'idle' | 'submitting' | 'success' | 'error'>
	onReasonInput: (value: string) => void
	onSubmitReport: () => void
}

export function renderReportDisclosure(props: ReportDisclosureProps) {
	return (
		<details id="report" className={reportDisclosureClass}>
			<summary>Report this listing</summary>
			{props.loggedIn ? (
				<div className={reportFormClass}>
					<label className={reportFieldClass}>
						<span>Reason</span>
						<Textarea
							value={props.reportReason}
							rows={4}
							maxLength={2000}
							placeholder="Describe why this listing should be reviewed."
							onChange={(event) =>
								props.onReasonInput(event.currentTarget.value)
							}
						/>
					</label>
					<Button
						disabled={
							props.reportState.status === 'submitting' ||
							!props.reportReason.trim()
						}
						variant="secondary"
						onClick={props.onSubmitReport}
						aria-busy={props.reportState.status === 'submitting'}
					>
						{props.reportState.status === 'submitting'
							? 'Submitting…'
							: 'Submit report'}
					</Button>
					{(
						'message' in props.reportState ? props.reportState.message : null
					) ? (
						<p
							{...css(
								props.reportState.status === 'error'
									? errorTextCss
									: mutedTextCss,
							)}
							role={props.reportState.status === 'error' ? 'alert' : 'status'}
						>
							{'message' in props.reportState
								? props.reportState.message
								: null}
						</p>
					) : null}
				</div>
			) : (
				<p className={reportLoginNoteClass}>
					<TextLink tone="prose" href="/login">
						Log in
					</TextLink>{' '}
					to report this listing.
				</p>
			)}
		</details>
	)
}

/* 46rem article measure mirroring the blog post; the route owns its gutters
   (the app shell leaves redesigned marketing paths unpadded). The shirt-
   pattern whisper anchors to the article in rem, not to the short icon-row
   head in percentages, so it renders at the same scale and position as the
   blog post head's fabric. */
export const detailArticleCss = packageDetailPageCss

const [backLinkClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--font-size': '0.95rem',
	'--font-weight': 550,
	'--color': 'var(--color_primary-text)',
	'--text-decoration': 'none',
	'--hover_color': 'var(--color_text)',
})()

const [missingHeadClass] = css.compose({
	'--margin-top': 'var(--space_xl)',
	'--{&_h1}_margin': 0,
	'--{&_h1}_font-size': 'clamp(1.7rem, 4vw, 2.4rem)',
	'--{&_h1}_font-weight': 760,
	'--{&_h1}_letter-spacing': '-0.024em',
	'--{&_h1}_line-height': 1.05,
	'--{&_p}_margin': 'var(--space_md) 0 0',
	'--{&_p}_color': 'var(--color_text-muted)',
})()

/* Quiet sections in the `.pkg-fork` voice: display-face h2, muted lede. */
const [detailSectionClass] = css.compose({
	'--{&_h2}_margin': 0,
	'--{&_h2}_font-size': 'clamp(1.4rem, 2.4vw, 1.65rem)',
	'--{&_h2}_font-weight': 720,
	'--{&_h2}_letter-spacing': '-0.016em',
	'--{&>p}_margin': 'var(--space_sm) 0 0',
	'--{&>p}_color': 'var(--color_text-muted)',
	'--{&>p}_font-size': '0.98rem',
	'--{&>p}_max-width': '56ch',
	'--{&>p}_text-wrap': 'balance',
	// Error lines must out-rank the muted `& > p` default above.
	'--{&>p[role="alert"]}_color': 'var(--color_danger)',
})()

const sectionActionCss = {
	'--margin-top': spacing.md,
} satisfies TokenamiProperties

/** Keeps the hidden status region out of the parent grid until there is content. */
const liveRegionOnlyCss = {
	'--display': 'contents',
} satisfies TokenamiProperties

const installStripCss = {
	'--display': 'grid',
	'--gap': spacing.md,
} satisfies TokenamiProperties

const nextStepsCardCss = css(getSurfaceCardCss(), {
	'--margin-top': 4.8,
	'--padding-block': 4.4,
	'--padding-inline': 5.2,
	'--display': 'grid',
	'--gap': 3.6,
	'--{&_p}_font-size': '0.95rem',
}).style

const [buttonRowClass] = css.compose({
	'--display': 'flex',
	'--gap': 'var(--space_sm)',
	'--flex-wrap': 'wrap',
})()

const errorTextCss = {
	'--margin': `${spacing.md} 0 0`,
	'--color': colors.error,
	'--font-size': '0.95rem',
} satisfies TokenamiProperties

const mutedTextCss = {
	'--margin': `${spacing.md} 0 0`,
	'--color': colors.textMuted,
	'--font-size': '0.95rem',
} satisfies TokenamiProperties

/* README as real prose (no scroll box), h3 subheads per DESIGN.md. */
const readmeSectionCss = {} satisfies TokenamiProperties

const [readmeHeadingRowClass] = css.compose({
	'--display': 'flex',
	'--align-items': 'baseline',
	'--justify-content': 'space-between',
	'--gap': 'var(--space_md)',
	'--padding-bottom': 'var(--space_md)',
	'--border-bottom': '1px solid var(--color_border)',
	'--{&>h2}_margin': 0,
	'--{&>h2}_font-size': 'clamp(1.4rem, 2.4vw, 1.65rem)',
	'--{&>h2}_font-weight': 720,
	'--{&>h2}_letter-spacing': '-0.016em',
})()

const [agentsDocsLinkClass] = css.compose({
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.95rem',
	'--text-decoration-thickness': '1.5px',
	'--text-underline-offset': '3px',
	'--flex-shrink': 0,
})()

const readmeProseCss = css(proseCss, {
	'--margin-top': 5.6,
	'--{&_h3}_margin': `${spacing.xl} 0 0`,
	'--{&_h3}_font-size': '1.15rem',
	'--{&_h3}_font-weight': 720,
	'--{&_h3}_letter-spacing': '-0.01em',
}).style

/* "Report this listing" tucked in a details disclosure. */
const [reportDisclosureClass] = css.compose({
	'--{&_summary}_cursor': 'pointer',
	'--{&_summary}_font-weight': 600,
	'--{&_summary}_color': 'var(--color_text-muted)',
	'--{&_summary}_width': 'fit-content',
	'--{&_summary}_transition': 'color var(--transition_fast)',
	'--{&_summary:hover}_color': 'var(--color_text)',
	'--{&[open]_summary}_color': 'var(--color_text)',
	'--motion_{&>:not(summary)}_transition':
		'opacity 200ms var(--ease_out), translate 200ms var(--ease_out)',
	'--starting_{&>:not(summary)}_opacity': 0,
	'--starting_{&>:not(summary)}_translate': '0 4px',
})()

const [reportFormClass] = css.compose({
	'--margin-top': 'var(--space_lg)',
	'--max-width': '34rem',
	'--display': 'grid',
	'--gap': 'var(--space_md)',
	'--justify-items': 'start',
})()

const [reportFieldClass] = css.compose({
	'--width': '100%',
	'--display': 'grid',
	'--gap': 'var(--space_sm)',
	'--{&>span}_font-size': '0.92rem',
	'--{&>span}_font-weight': 600,
	'--{&>span}_color': 'var(--color_text)',
})()

const [reportLoginNoteClass] = css.compose({
	'--margin': 'var(--space_lg) 0 0',
	'--color': 'var(--color_text-muted)',
	'--font-size': '0.98rem',
})()
