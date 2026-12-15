/** @jsxImportSource @emotion/react */
import type { ComponentProps, ReactNode } from 'react'
import { MenuContent, MenuLinkItem } from './menu.tsx'
import { SiteLink } from './site-link.tsx'
import { type IconName, renderIcon } from './icon.tsx'
import {
	colors,
	radius,
	transitions,
	typography,
	spacing,
} from '#universal/styles/tokens.ts'
import { hoverMq } from '#universal/styles/style-primitives.ts'

/**
 * Below this the site header folds its nav and session corner into the menu
 * panel, so rows grow to phone-sized targets.
 */
const headerNavMq = '@media (max-width: 820px)'

export type SwitcherRow = {
	key: string
	href: string
	label: string
	detail: string | null
	ariaCurrent: 'true' | 'page' | undefined
	/** The current workspace organization; drawn with a check. */
	selected: boolean
	leading: ReactNode
	badge: string | null
}

/**
 * One switcher link. Pass `menu` inside a `SwitcherPopup` so Base UI owns
 * keyboard highlight.
 */
export function renderSwitcherRow(row: SwitcherRow, menu = false) {
	const link = (
		<SiteLink
			key={row.key}
			href={row.href}
			aria-current={row.ariaCurrent}
			data-testid={`org-switcher-${row.key}`}
			data-selected={row.selected ? '' : undefined}
			css={switcherRowCss}
		>
			<span css={switcherLeadingCss}>{row.leading}</span>
			<span css={switcherRowTextCss}>
				<span css={switcherRowLabelCss}>{row.label}</span>
				{row.detail ? (
					<span css={switcherRowDetailCss}>{row.detail}</span>
				) : null}
			</span>
			{row.badge ? <span css={switcherCountCss}>{row.badge}</span> : null}
			{row.selected ? (
				<span css={switcherCheckCss}>
					{renderIcon('check', { size: '1.1rem' })}
				</span>
			) : null}
		</SiteLink>
	)
	return menu ? (
		<MenuLinkItem key={row.key} href={row.href} render={link} />
	) : (
		link
	)
}

export function renderIconWell(name: IconName) {
	return (
		<span aria-hidden="true" css={switcherIconWellCss}>
			{renderIcon(name, { size: '1rem' })}
		</span>
	)
}

/**
 * Account and workspace switcher panel on the shared menu (portal, light
 * dismiss, Escape, and focus return). Callers supply the trigger and rows.
 */
export function SwitcherPopup({
	testId,
	label,
	align,
	width,
	onClickCapture,
	children,
}: {
	testId: string
	label: string
	align: 'start' | 'end'
	width: string
	onClickCapture?: ComponentProps<typeof MenuContent>['onClickCapture']
	children: ReactNode
}) {
	return (
		<MenuContent
			data-testid={testId}
			aria-label={label}
			align={align}
			sideOffset={6}
			onClickCapture={onClickCapture}
			css={{
				display: 'grid',
				width,
				maxHeight: 'var(--available-height)',
				padding: spacing.sm,
			}}
		>
			{children}
		</MenuContent>
	)
}

export const switcherEyebrowCss = {
	margin: 0,
	padding: `${spacing.xs} ${spacing.sm} ${spacing.xs}`,
	[headerNavMq]: { paddingInline: spacing.md },
	fontSize: typography.fontSize.xs,
	fontWeight: 650,
	letterSpacing: '0.06em',
	textTransform: 'uppercase' as const,
	color: colors.textMuted,
}

export const switcherListCss = {
	display: 'grid',
	gap: spacing.xs,
	listStyle: 'none',
	margin: 0,
	padding: 0,
}

export const switcherActionsCss = {
	display: 'grid',
	gap: spacing.xs,
	marginTop: spacing.xs,
	paddingTop: spacing.sm,
	borderTop: `1px solid ${colors.border}`,
}

export const switcherRowCss = {
	display: 'flex',
	alignItems: 'center',
	gap: spacing.sm,
	minHeight: '44px',
	padding: `${spacing.sm} ${spacing.sm}`,
	[headerNavMq]: { paddingInline: spacing.md },
	boxSizing: 'border-box' as const,
	borderRadius: '12px',
	color: colors.text,
	textDecoration: 'none',
	transition: `background-color ${transitions.fast}`,
	'&[aria-current="page"]': { backgroundColor: colors.primarySoft },
	'&[data-highlighted]': { backgroundColor: colors.primarySoft },
	'&:active': { backgroundColor: colors.primarySoftest },
	[hoverMq]: {
		'&:hover': { backgroundColor: colors.primarySoftest, color: colors.text },
	},
}

export const switcherLeadingCss = {
	display: 'inline-flex',
	flexShrink: 0,
	lineHeight: 0,
}

const switcherIconWellCss = {
	display: 'inline-flex',
	alignItems: 'center',
	justifyContent: 'center',
	width: '28px',
	height: '28px',
	boxSizing: 'border-box' as const,
	borderRadius: radius.full,
	border: `1px dashed ${colors.border}`,
	color: colors.textMuted,
	[headerNavMq]: { width: '32px', height: '32px' },
}

export const switcherRowTextCss = {
	display: 'grid',
	gap: '0.1rem',
	minWidth: 0,
	flex: '1 1 auto',
}

export const switcherRowLabelCss = {
	fontWeight: 600,
	fontSize: '0.95rem',
	lineHeight: 1.25,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
	[headerNavMq]: { fontSize: '1rem' },
}

export const switcherRowDetailCss = {
	fontSize: typography.fontSize.sm,
	lineHeight: 1.25,
	color: colors.textMuted,
	overflow: 'hidden',
	textOverflow: 'ellipsis',
	whiteSpace: 'nowrap' as const,
}

const switcherCountCss = {
	flexShrink: 0,
	minWidth: '1.4rem',
	padding: `0.1rem ${spacing.sm}`,
	boxSizing: 'border-box' as const,
	borderRadius: radius.full,
	backgroundColor: colors.primary,
	color: colors.onPrimary,
	fontSize: typography.fontSize.xs,
	fontWeight: 700,
	textAlign: 'center' as const,
	fontVariantNumeric: 'tabular-nums',
}

const switcherCheckCss = {
	display: 'inline-flex',
	flexShrink: 0,
	color: colors.primaryText,
}
