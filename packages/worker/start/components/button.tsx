/** @jsxImportSource @emotion/react */
import type { ComponentProps, JSX } from 'react'
import { SiteLink } from './site-link.tsx'
import type { ButtonStyleOptions } from '#universal/styles/style-primitives.ts'
import { buttonStyles } from './tokenami-primitives.ts'
import { tokenami, tokenamiProps } from './tokenami.ts'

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
 * outside a router. Extra `css` composes after the shared look, for layout
 * only.
 */
export function Button(props: ButtonLinkProps): JSX.Element
export function Button(props: ButtonElementProps): JSX.Element
export function Button(props: ButtonProps) {
	if (props.href !== undefined) {
		const { variant, size, iconOnly, mobileFullWidth, ...linkProps } = props
		const styling = tokenamiProps(
			buttonStyles({ variant, size, iconOnly, mobileFullWidth }),
			linkProps,
		)
		if (
			linkProps.reloadDocument ||
			(linkProps.download !== undefined && linkProps.download !== false)
		) {
			const { reloadDocument, preload, resetScroll, children, ...anchorProps } =
				linkProps
			return (
				<a data-button="" {...anchorProps} {...styling}>
					{children}
				</a>
			)
		}
		return <SiteLink data-button="" {...linkProps} {...styling} />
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
			{...tokenamiProps(
				buttonStyles({ variant, size, iconOnly, mobileFullWidth }),
				buttonProps,
			)}
			aria-busy={pending ? true : buttonProps['aria-busy']}
			disabled={pending || buttonProps.disabled}
		>
			{pendingLabel === undefined ? (
				children
			) : (
				<span
					{...tokenami({
						'--display': 'inline-grid',
						'--place-items': 'center',
						'--gap': 'inherit',
					})}
				>
					<span
						aria-hidden={pending || undefined}
						{...tokenami(buttonLabelCss, {
							'--visibility': pending ? 'hidden' : undefined,
						})}
					>
						{children}
					</span>
					<span
						aria-hidden={!pending || undefined}
						{...tokenami(buttonLabelCss, {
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
	'--gap': 'inherit',
	'--align-items': 'center',
} as const
