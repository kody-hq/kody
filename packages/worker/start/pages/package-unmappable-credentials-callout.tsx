/** @jsxImportSource @emotion/react */
import { Popover } from '@base-ui/react/popover'
import type { ReactNode } from 'react'
import { Button } from '../components/button.tsx'
import { renderIcon } from '../components/icon.tsx'
import {
	overlayPopupCss,
	overlayPositionerCss,
} from '../components/overlay-styles.ts'
import { TextLink } from '../components/text-link.tsx'
import { getAccentCalloutCss } from '#universal/styles/style-primitives.ts'
import {
	colors,
	radius,
	spacing,
	typography,
} from '#universal/styles/tokens.ts'

export function PackageUnmappableCredentialsCallout(props: {
	notice: string | undefined
	collaboratorsHref?: string
	hasAllowableGrant?: boolean
}) {
	if (!props.notice) return null
	const paragraphs = splitNoticeParagraphs(props.notice)
	const credentialsUnchecked =
		/has unmappable credentials: its credentials could not be checked just now\./i.test(
			paragraphs[0] ?? '',
		)
	const summaryLead = credentialsUnchecked
		? "This package's credentials could not be checked just now, so only org Owners can change or publish it"
		: 'This package uses unmappable org credentials, so only org Owners can change or publish it'
	return (
		<aside
			data-testid="package-unmappable-credentials-notice"
			css={calloutCss}
			aria-labelledby="package-unmappable-credentials-heading"
		>
			<div css={headerRowCss}>
				<h3 id="package-unmappable-credentials-heading">
					Changes are owner-only
				</h3>
				<Popover.Root>
					<Popover.Trigger
						render={
							<Button
								type="button"
								variant="ghost"
								size="xs"
								iconOnly
								aria-label="More details about owner-only changes"
								data-testid="package-unmappable-credentials-details-trigger"
							/>
						}
					>
						{renderIcon('information', { size: '1.05rem' })}
					</Popover.Trigger>
					<Popover.Portal>
						<Popover.Positioner
							align="start"
							sideOffset={6}
							css={overlayPositionerCss}
						>
							<Popover.Popup
								data-testid="package-unmappable-credentials-details-popover"
								css={popoverCss}
							>
								<Popover.Title css={popoverTitleCss}>
									Why changes are owner-only
								</Popover.Title>
								<div css={popoverBodyCss}>
									{paragraphs.map((paragraph) => (
										<p key={paragraph}>{renderInlineCode(paragraph)}</p>
									))}
								</div>
							</Popover.Popup>
						</Popover.Positioner>
					</Popover.Portal>
				</Popover.Root>
			</div>
			<p>
				{props.collaboratorsHref ? (
					<>
						{summaryLead}.{' '}
						<TextLink tone="prose" href={props.collaboratorsHref}>
							Open Collaborators
						</TextLink>{' '}
						to allow a specific person or team.
					</>
				) : props.hasAllowableGrant ? (
					`${summaryLead} unless allowed on a grant below.`
				) : (
					`${summaryLead}. An org Owner can allow a specific person or team on their grant.`
				)}
			</p>
		</aside>
	)
}

export function splitNoticeParagraphs(notice: string): Array<string> {
	const trimmed = notice.trim()
	if (!trimmed) return []
	return trimmed
		.split(/\.\s+(?=They always act as|An org Owner can allow)/)
		.map((part, index, parts) => (index < parts.length - 1 ? `${part}.` : part))
}

function renderInlineCode(text: string): Array<ReactNode> {
	return text.split(/(`[^`]+`)/g).map((part, index) => {
		if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
			return (
				<code key={index} css={codeCss}>
					{part.slice(1, -1)}
				</code>
			)
		}
		return part
	})
}

const calloutCss = {
	...getAccentCalloutCss(),
	margin: 0,
	display: 'grid',
	gap: spacing.xs,
	maxWidth: '62ch',
	'& h3': {
		margin: 0,
		fontSize: typography.fontSize.base,
		fontWeight: typography.fontWeight.semibold,
		color: colors.text,
	},
	'& p': {
		margin: 0,
		color: colors.text,
	},
}

const headerRowCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.xs,
}

const popoverCss = {
	...overlayPopupCss,
	display: 'grid',
	gap: spacing.sm,
	width: 'min(28rem, calc(100vw - 2rem))',
	maxHeight: 'min(24rem, var(--available-height))',
	padding: spacing.md,
	fontSize: typography.fontSize.sm,
	lineHeight: 1.5,
}

const popoverTitleCss = {
	margin: 0,
	fontSize: typography.fontSize.base,
	fontWeight: typography.fontWeight.semibold,
	color: colors.text,
}

const popoverBodyCss = {
	display: 'grid',
	gap: spacing.sm,
	'& p': {
		margin: 0,
		color: colors.textMuted,
		textWrap: 'pretty' as const,
	},
}

const codeCss = {
	fontFamily: typography.fontFamilyMono,
	fontSize: typography.fontSize.xs,
	color: colors.text,
	backgroundColor: colors.background,
	borderRadius: radius.sm,
	padding: `0 ${spacing.xs}`,
	overflowWrap: 'anywhere' as const,
}
