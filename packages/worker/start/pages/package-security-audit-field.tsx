import { css, type TokenamiProperties } from '@tokenami/css'
import { Button } from '../components/button.tsx'
import { Dialog } from '../components/dialog.tsx'
import { useCallback, useState, useId } from 'react'

import { CopyTextButton } from '../components/copy-text-button.tsx'
import { formatTimestampDate } from '../components/local-timestamp.tsx'
import type { AccountPackageSecurityAudit } from '#universal/loader-data.ts'
import { packageSecurityAuditAnchor } from '#universal/package-security-audit-prompt.ts'
import {
	PackageSecurityAuditReport,
	PackageSecurityAuditVerdictBadge,
} from '../components/package-security-audit-report.tsx'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

export function auditedLabel(audit: { recordedAt: string; auditor: string }) {
	return (
		<>
			Audited {formatTimestampDate(audit.recordedAt)} by {audit.auditor}
		</>
	)
}

/**
 * Informational audit of the exact published commit + capability set. It
 * never approves anything; the Approve button stays a separate human click.
 */
export function PackageSecurityAuditField({
	audit,
	packageName,
	hasPausedPublish,
}: {
	audit: AccountPackageSecurityAudit
	packageName: string
	hasPausedPublish: boolean
}) {
	const [open, setOpen] = useState(false)
	const dialogTitleId = useId()
	function openDialog() {
		setOpen(true)
	}
	// The audited link mounts once the audit lands, so a deep link opens it then.
	const openFromHash = useCallback((node: HTMLAnchorElement | null) => {
		if (node && window.location.hash === `#${packageSecurityAuditAnchor}`)
			setOpen(true)
	}, [])
	function closeDialog() {
		setOpen(false)
	}

	return (
		<section
			id={packageSecurityAuditAnchor}
			data-testid="package-security-audit"
			data-audit-status={audit.status}
			aria-labelledby="package-security-audit-heading"
			{...css(fieldCss)}
		>
			<h2 id="package-security-audit-heading" {...css(fieldLabelCss)}>
				Security audit
			</h2>
			{audit.status === 'unpublished' ? (
				<p {...css(fieldValueCss)}>
					No security audit performed. Publish this package to audit it.
				</p>
			) : audit.status === 'not_audited' ? (
				// oxlint-disable-next-line kody-custom/prefer-shared-button -- the field value itself, styled as the same text link as the audited row's anchor
				<button
					type="button"
					data-testid="package-security-audit-open"
					aria-haspopup="dialog"
					className={linkButtonClass}
					onClick={openDialog}
				>
					No security audit performed
				</button>
			) : (
				<p className={auditedRowClass}>
					<PackageSecurityAuditVerdictBadge verdict={audit.verdict} />
					<a
						ref={openFromHash}
						href={`#${packageSecurityAuditAnchor}`}
						data-testid="package-security-audit-open"
						aria-haspopup="dialog"
						className={linkButtonClass}
						onClick={(event) => {
							event.preventDefault()
							openDialog()
						}}
					>
						{auditedLabel(audit)}
					</a>
				</p>
			)}
			{hasPausedPublish && audit.status !== 'unpublished' ? (
				<p
					data-testid="package-security-audit-paused-note"
					className={fieldNoteClass}
				>
					Covers the published version only, not the paused publish waiting
					above. Audit that one after it publishes.
				</p>
			) : null}
			<p className={fieldNoteClass}>
				{audit.status === 'audited'
					? 'Informational only. It covers this published version; a new publish or capability change needs a new audit.'
					: 'Informational only. Have your agent review this version before you approve. It never approves anything for you.'}
			</p>
			{open && audit.status !== 'unpublished' && (
				<Dialog
					open
					aria-label={
						audit.status === 'not_audited'
							? 'Ask your agent for a security audit'
							: 'Security audit'
					}
					data-testid="package-security-audit-dialog"
					size="lg"
					flush
					dismissOnOutsideClick
					onClose={closeDialog}
				>
					<div {...css(dialogBodyCss)}>
						{audit.status === 'not_audited' ? (
							<>
								<h3 id={dialogTitleId} className={dialogTitleClass}>
									Ask your agent for a security audit
								</h3>
								<p className={dialogTextClass}>
									Copy this prompt into your agent. It reviews this exact
									version of {packageName} and records the result here. The
									audit is informational; you still approve yourself.
								</p>
								<pre
									data-testid="package-security-audit-prompt"
									className={promptClass}
								>
									{audit.prompt}
								</pre>
								<div className={dialogActionsClass}>
									<CopyTextButton
										value={audit.prompt}
										idleLabel="Copy prompt"
										ariaLabel="Copy security audit prompt"
										variant="pill"
										size="sm"
									/>
									<Button
										type="button"
										data-testid="package-security-audit-close"
										variant="secondary"
										onClick={closeDialog}
									>
										Close
									</Button>
								</div>
							</>
						) : (
							<>
								<h3 id={dialogTitleId} className={dialogTitleClass}>
									Security audit
								</h3>
								<p className={auditedRowClass}>
									<PackageSecurityAuditVerdictBadge verdict={audit.verdict} />
									<span className={dialogTextClass}>
										{auditedLabel(audit)}
										{audit.recordedBy
											? ` · recorded by ${audit.recordedBy}`
											: ''}
									</span>
								</p>
								<p
									data-testid="package-security-audit-summary"
									{...css(summaryCss)}
								>
									{audit.summary}
								</p>
								<PackageSecurityAuditReport audit={audit} detail />
								{audit.reauditPrompt ? (
									<details data-testid="package-security-audit-reaudit">
										<summary className={linkButtonClass}>
											Re-audit for the full rubric
										</summary>
										<pre className={promptClass}>{audit.reauditPrompt}</pre>
										<CopyTextButton
											value={audit.reauditPrompt}
											idleLabel="Copy prompt"
											ariaLabel="Copy security audit prompt"
											variant="pill"
											size="sm"
										/>
									</details>
								) : null}
								<div className={dialogActionsClass}>
									<Button
										type="button"
										data-testid="package-security-audit-close"
										variant="secondary"
										onClick={closeDialog}
									>
										Close
									</Button>
								</div>
							</>
						)}
					</div>
				</Dialog>
			)}
		</section>
	)
}

const fieldCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.xs,
	'--padding': spacing.md,
	'--border-radius': radius.md,
	'--border': `1px solid ${colors.border}`,
	'--background-color': colors.surface,
	'--min-width': '0',
}

const fieldLabelCss: TokenamiProperties = {
	'--margin': 0,
	'--font-size': typography.fontSize.sm,
	'--font-weight': typography.fontWeight.semibold,
	'--color': colors.textMuted,
	'--letter-spacing': '0.01em',
}

const fieldValueCss: TokenamiProperties = {
	'--margin': 0,
	'--color': colors.text,
	'--font-size': typography.fontSize.base,
}

const [fieldNoteClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
	'--font-size': 'var(--size_sm)',
})()

const [linkButtonClass] = css.compose({
	'--appearance': 'none',
	'--justify-self': 'start',
	'--padding': 0,
	'--border': 'none',
	'--background': 'none',
	'--font-size': 'var(--size_base)',
	'--font-weight': 'var(--weight_semibold)',
	'--color': 'var(--color_primary-text)',
	'--text-align': 'start',
	'--text-decoration': 'underline',
	'--text-underline-offset': '0.2em',
	'--cursor': 'pointer',
	'--overflow-wrap': 'anywhere',
	'--fine-pointer_hover_color': 'var(--color_primary-hover)',
	'--focus-visible_outline': '2px solid var(--color_primary)',
	'--focus-visible_outline-offset': '2px',
	'--focus-visible_border-radius': 'var(--radius_sm)',
})()

const [auditedRowClass] = css.compose({
	'--margin': 0,
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--min-width': '0',
})()

const dialogBodyCss: TokenamiProperties = {
	'--display': 'grid',
	'--gap': spacing.md,
	'--padding': spacing.lg,
	'--min-width': '0',
}

const [dialogTitleClass] = css.compose({
	'--margin': 0,
	'--font-size': '1.2rem',
	'--font-weight': 720,
	'--letter-spacing': '-0.014em',
	'--line-height': 1.2,
})()

const [dialogTextClass] = css.compose({
	'--margin': 0,
	'--color': 'var(--color_text-muted)',
})()

const [promptClass] = css.compose({
	'--margin': 0,
	'--max-height': 'min(22rem, 45vh)',
	'--overflow': 'auto',
	'--padding': 'var(--space_md)',
	'--border-radius': 'var(--radius_md)',
	'--border': '1px solid var(--color_border)',
	'--background-color': 'var(--color_background)',
	'--font-family': 'var(--font_mono)',
	'--font-size': 'var(--size_sm)',
	'--line-height': 1.5,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
})()

const summaryCss: TokenamiProperties = {
	'--margin': 0,
	'--white-space': 'pre-wrap',
	'--overflow-wrap': 'anywhere',
	'--line-height': 1.55,
}

const [dialogActionsClass] = css.compose({
	'--display': 'flex',
	'--flex-wrap': 'wrap',
	'--gap': 'var(--space_sm)',
	'--align-items': 'center',
})()
