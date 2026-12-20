import { compactCorners, controlCorners } from './control-corners.ts'
import { css } from '@tokenami/css'
import type { ComponentProps, JSX } from 'react'
import { SiteLink } from './site-link.tsx'
import type { ButtonStyleOptions } from '#universal/styles/style-primitives.ts'

// Extract the reusable variant recipes as well as the common button base.
const [, primary] = css.compose({
	'--background-color': 'var(--color_primary)',
	'--color': 'var(--color_on-primary)',
	'--fine-pointer_enabled-hover_background-color': 'var(--color_primary-hover)',
	'--fine-pointer_enabled-hover_color': 'var(--color_on-primary)',
	'--fine-pointer_enabled-hover_transform': 'translateY(-1px)',
	'--fine-pointer_enabled-hover_box-shadow':
		'0 6px 20px -8px oklch(from var(--color_primary) l c h / 0.6)',
	'--fine-pointer_enabled-active_transform': 'translateY(0) scale(0.97)',
})()

const [, secondary] = css.compose({
	'--background-color': 'transparent',
	'--color': 'var(--color_text)',
	'--box-shadow': 'inset 0 0 0 1.5px var(--color_border)',
	'--fine-pointer_enabled-hover_background-color': 'var(--color_surface)',
	'--fine-pointer_enabled-hover_color': 'var(--color_text)',
	'--fine-pointer_enabled-hover_transform': 'translateY(-1px)',
	'--fine-pointer_enabled-hover_box-shadow':
		'inset 0 0 0 1.5px var(--color_text-muted)',
	'--fine-pointer_enabled-active_transform': 'translateY(0) scale(0.97)',
})()

const [, ghost] = css.compose({
	'--background-color': 'transparent',
	'--color': 'var(--color_text)',
	'--fine-pointer_enabled-hover_background-color':
		'color-mix(in srgb, var(--color_text) 8%, transparent)',
	'--fine-pointer_enabled-hover_color': 'var(--color_text)',
})()

const [, danger] = css.compose({
	'--background-color': 'transparent',
	'--color': 'var(--color_danger)',
	'--box-shadow': 'inset 0 0 0 1.5px var(--color_danger)',
	'--relative-color_box-shadow':
		'inset 0 0 0 1.5px oklch(from var(--color_danger) l c h / 0.45)',
	'--fine-pointer_enabled-hover_background-color':
		'oklch(from var(--color_danger) l c h / 0.12)',
	'--fine-pointer_enabled-hover_transform': 'translateY(-1px)',
	'--fine-pointer_enabled-hover_box-shadow':
		'inset 0 0 0 1.5px var(--color_danger)',
	'--fine-pointer_enabled-active_transform': 'translateY(0) scale(0.97)',
})()

const [, xs] = css.compose({
	'--gap': 1,
	'---button-gap': 'var(--space_xs)',
	'--min-height': '1.75rem',
	'--touch_min-height': '2.25rem',
	'--padding-block': 1.5,
	'--padding-inline': 2,
	'--font': '650 0.75rem/1rem var(--font_display)',
	includes: [compactCorners],
})()

const [, sm] = css.compose({
	'--gap': 1.5,
	'---button-gap': 'calc(var(--space_xs) * 1.5)',
	'--min-height': '2.25rem',
	'--touch_min-height': '2.75rem',
	'--padding-block': 2,
	'--padding-inline': 3.5,
	'--font': '650 0.875rem/1.25rem var(--font_display)',
	includes: [controlCorners],
})()

const [, md] = css.compose({
	'--gap': 2,
	'---button-gap': 'var(--space_sm)',
	'--min-height': '2.5rem',
	'--touch_min-height': '2.75rem',
	'--padding-block': 2.5,
	'--padding-inline': 4.5,
	'--font': '650 1rem/1.25rem var(--font_display)',
	includes: [controlCorners],
})()

const [, lg] = css.compose({
	'--gap': 2,
	'---button-gap': 'var(--space_sm)',
	'--min-height': '3rem',
	'--touch_min-height': '3rem',
	'--padding-block': 4,
	'--padding-inline': 6.8,
	'--font': '650 1rem/1 var(--font_display)',
	includes: [controlCorners],
})()

const button = css.compose({
	'--box-sizing': 'border-box',
	'--display': 'inline-flex',
	'--align-items': 'center',
	'--justify-content': 'center',
	'--margin': 0,
	'--border': 'none',
	'--text-align': 'center',
	'--text-decoration': 'none',
	'--white-space': 'nowrap',
	'--cursor': 'pointer',
	'--transition':
		'background-color var(--transition_fast), color var(--transition_fast), transform var(--transition_fast), box-shadow var(--transition_fast), opacity var(--transition_fast)',
	'--unavailable_cursor': 'not-allowed',
	'--unavailable_opacity': 0.7,
	'--enabled-active_transform': 'translateY(0) scale(0.97)',
	'--reduce-motion_transition':
		'background-color var(--transition_normal), border-color var(--transition_normal), color var(--transition_normal), opacity var(--transition_normal), box-shadow var(--transition_normal)',
	'--reduce-motion_enabled-hover_transform': 'none',
	'--reduce-motion_enabled-active_transform': 'none',
	variants: {
		variant: {
			primary,
			secondary,
			ghost,
			danger,
		},
		size: {
			xs,
			sm,
			md,
			lg,
		},
		iconOnly: {
			true: {
				'--padding': 0,
				'--flex': 'none',
				'--min-width': 'var(--min-height)',
				'--touch_min-width': 'var(--touch_min-height)',
			},
		},
		mobileFullWidth: { true: { '--mobile_width': '100%' } },
	},
})

/** Also used for labels, summaries and Base UI triggers that cannot be a Button. */
export function getButtonCss(
	{
		variant = 'primary',
		size = 'sm',
		iconOnly,
		mobileFullWidth,
	}: ButtonStyleOptions = {},
	props?: Pick<ComponentProps<'button'>, 'className' | 'style'>,
) {
	const [className, style] = button(
		{ variant, size, iconOnly, mobileFullWidth },
		props,
	)
	return { className, style }
}

type ButtonElementProps = ButtonStyleOptions &
	ComponentProps<'button'> & {
		href?: undefined
		pending?: boolean
		pendingLabel?: string
	}

type ButtonLinkProps = ButtonStyleOptions &
	ComponentProps<typeof SiteLink> & { href: string }

export type ButtonProps = ButtonElementProps | ButtonLinkProps

/**
 * The one button. Renders a `<button>`, or a `SiteLink` when given `href`.
 * With `download` or `reloadDocument` it renders a plain `<a>`, so it works
 * outside a router. Callers can pass layout overrides with `{...css(...)}`.
 */
export function Button(props: ButtonLinkProps): JSX.Element
export function Button(props: ButtonElementProps): JSX.Element
export function Button(props: ButtonProps) {
	if (props.href !== undefined) {
		const { variant, size, iconOnly, mobileFullWidth, ...linkProps } = props
		const styles = getButtonCss(
			{ variant, size, iconOnly, mobileFullWidth },
			linkProps,
		)
		if (
			linkProps.reloadDocument ||
			(linkProps.download !== undefined && linkProps.download !== false)
		) {
			const { reloadDocument, preload, resetScroll, children, ...anchorProps } =
				linkProps
			return (
				<a data-button="" {...anchorProps} {...styles}>
					{children}
				</a>
			)
		}
		return <SiteLink data-button="" {...linkProps} {...styles} />
	}
	const {
		variant,
		size,
		iconOnly,
		mobileFullWidth,
		pending = false,
		pendingLabel,
		children,
		...buttonProps
	} = props
	return (
		<button
			data-button=""
			{...buttonProps}
			{...getButtonCss(
				{ variant, size, iconOnly, mobileFullWidth },
				buttonProps,
			)}
			aria-busy={pending ? true : buttonProps['aria-busy']}
			disabled={pending || buttonProps.disabled}
		>
			{pendingLabel === undefined ? (
				children
			) : (
				<span
					{...css({
						'--display': 'inline-grid',
						'--place-items': 'center',
						'--gap': 'var(---button-gap)',
					})}
				>
					<span
						aria-hidden={pending || undefined}
						{...css(buttonLabelCss, {
							'--visibility': pending ? 'hidden' : undefined,
						})}
					>
						{children}
					</span>
					<span
						aria-hidden={!pending || undefined}
						{...css(buttonLabelCss, {
							'--visibility': pending ? undefined : 'hidden',
						})}
					>
						{pendingLabel}
					</span>
				</span>
			)}
		</button>
	)
}

const buttonLabelCss = {
	'--grid-area': '1 / 1',
	'--display': 'inline-flex',
	'--gap': 'var(---button-gap)',
	'--align-items': 'center',
}
