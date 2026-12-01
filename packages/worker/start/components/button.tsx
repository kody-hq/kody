/** @jsxImportSource @emotion/react */
import type { ComponentProps, JSX } from 'react'
import { SiteLink } from './site-link.tsx'
import {
	getButtonCss,
	type ButtonStyleOptions,
} from '#universal/styles/style-primitives.ts'

type ButtonElementProps = ButtonStyleOptions &
	ComponentProps<'button'> & { href?: undefined }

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
		const css = getButtonCss({ variant, size, iconOnly, mobileFullWidth })
		if (
			linkProps.reloadDocument ||
			(linkProps.download !== undefined && linkProps.download !== false)
		) {
			const { reloadDocument, preload, resetScroll, children, ...anchorProps } =
				linkProps
			return (
				<a data-button="" css={css} {...anchorProps}>
					{children}
				</a>
			)
		}
		return <SiteLink data-button="" css={css} {...linkProps} />
	}
	const { variant, size, iconOnly, mobileFullWidth, ...buttonProps } = props
	return (
		<button
			data-button=""
			css={getButtonCss({ variant, size, iconOnly, mobileFullWidth })}
			{...buttonProps}
		/>
	)
}
