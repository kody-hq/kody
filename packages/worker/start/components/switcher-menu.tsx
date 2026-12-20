import { css } from '@tokenami/css'
import type { ComponentProps, ReactNode } from 'react'
import { MenuContent, MenuLinkItem } from './menu.tsx'
import { SiteLink } from './site-link.tsx'
import { type IconName, renderIcon } from './icon.tsx'
import { spacing } from '#universal/styles/tokens.ts'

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
			{...css(switcherRowCss)}
		>
			<span {...css(switcherLeadingCss)}>{row.leading}</span>
			<span {...css(switcherRowTextCss)}>
				<span {...css(switcherRowLabelCss)}>{row.label}</span>
				{row.detail ? (
					<span {...css(switcherRowDetailCss)}>{row.detail}</span>
				) : null}
			</span>
			{row.badge ? (
				<span className={switcherCountClass}>{row.badge}</span>
			) : null}
			{row.selected ? (
				<span className={switcherCheckClass}>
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
		<span aria-hidden="true" className={switcherIconWellClass}>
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
			{...css({
				'--display': 'grid',
				'--width': width,
				'--max-height': 'var(--available-height)',
				'--padding': spacing.sm,
			})}
		>
			{children}
		</MenuContent>
	)
}

export const [, switcherEyebrowCss] = css.compose({
	'--margin': 0,
	'--padding': 'var(--space_xs) var(--space_sm) var(--space_xs)',
	'--max-820_padding-inline': 'var(--space_md)',
	'--font-size': 'var(--size_xs)',
	'--font-weight': 650,
	'--letter-spacing': '0.06em',
	'--text-transform': 'uppercase',
	'--color': 'var(--color_text-muted)',
})()

export const [, switcherListCss] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--list-style': 'none',
	'--margin': 0,
	'--padding': 0,
})()

export const [, switcherActionsCss] = css.compose({
	'--display': 'grid',
	'--gap': 'var(--space_xs)',
	'--margin-top': 'var(--space_xs)',
	'--padding-top': 'var(--space_sm)',
	'--border-top': '1px solid var(--color_border)',
})()

// The header folds into the menu below 820px. Give each row a wider touch target.
export const [, switcherRowCss] = css.compose({
	'--display': 'flex',
	'--align-items': 'center',
	'--gap': 'var(--space_sm)',
	'--min-height': '44px',
	'--padding': 'var(--space_sm) var(--space_sm)',
	'--max-820_padding-inline': 'var(--space_md)',
	'--box-sizing': 'border-box',
	'--border-radius': '12px',
	'--color': 'var(--color_text)',
	'--text-decoration': 'none',
	'--transition': 'background-color var(--transition_fast)',
	'--current_background-color': 'var(--color_primary-soft)',
	'--highlighted_background-color': 'var(--color_primary-soft)',
	'--active_background-color': 'var(--color_primary-softest)',
	'--fine-pointer_hover_background-color': 'var(--color_primary-softest)',
	'--fine-pointer_hover_color': 'var(--color_text)',
})()

export const [, switcherLeadingCss] = css.compose({
	'--display': 'inline-flex',
	'--flex-shrink': 0,
	'--line-height': 0,
})()

const [switcherIconWellClass] = css.compose({
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--width': '28px',
	'--height': '28px',
	'--box-sizing': 'border-box',
	'--border-radius': 'var(--radius_full)',
	'--border': '1px dashed var(--color_border)',
	'--color': 'var(--color_text-muted)',
	'--max-820_width': '32px',
	'--max-820_height': '32px',
})()

export const [, switcherRowTextCss] = css.compose({
	'--display': 'grid',
	'--gap': '0.1rem',
	'--min-width': '0',
	'--flex': '1 1 auto',
})()

export const [, switcherRowLabelCss] = css.compose({
	'--font-weight': 600,
	'--font-size': '0.95rem',
	'--line-height': 1.25,
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
	'--max-820_font-size': '1rem',
})()

export const [, switcherRowDetailCss] = css.compose({
	'--font-size': 'var(--size_sm)',
	'--line-height': 1.25,
	'--color': 'var(--color_text-muted)',
	'--overflow': 'hidden',
	'--text-overflow': 'ellipsis',
	'--white-space': 'nowrap',
})()

const [switcherCountClass] = css.compose({
	'--flex-shrink': 0,
	'--min-width': '1.4rem',
	'--padding': '0.1rem var(--space_sm)',
	'--box-sizing': 'border-box',
	'--border-radius': 'var(--radius_full)',
	'--background-color': 'var(--color_primary)',
	'--color': 'var(--color_on-primary)',
	'--font-size': 'var(--size_xs)',
	'--font-weight': 700,
	'--text-align': 'center',
	'--font-variant-numeric': 'tabular-nums',
})()

const [switcherCheckClass] = css.compose({
	'--display': 'inline-flex',
	'--flex-shrink': 0,
	'--color': 'var(--color_primary-text)',
})()
