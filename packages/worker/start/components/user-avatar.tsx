import { css, type TokenamiProperties } from '@tokenami/css'
import { colors, radius, typography } from '#universal/styles/tokens.ts'

/** One size, or a pair that switches at the site header's 821px breakpoint. */
export type UserAvatarSize =
	| number
	| {
			narrow: number
			wide: number
	  }

export type UserAvatarProps = {
	displayName: string
	avatarUrl: string | null
	size: UserAvatarSize
	testId?: string
	/** The well adds a surface, hairline ring and display-face initials. */
	variant?: 'plain' | 'well'
}

function intrinsicUserAvatarSize(size: UserAvatarSize) {
	return typeof size === 'number' ? size : size.wide
}

function avatarFaceSizeCss(input: {
	size: UserAvatarSize
	well: boolean
}): TokenamiProperties {
	const fontFactor = input.well ? 0.36 : 0.4
	const minFont = input.well ? 11 : 12
	const fontPx = (px: number) =>
		`${Math.max(minFont, Math.round(px * fontFactor))}px`

	if (typeof input.size === 'number') {
		return {
			'--width': `${input.size}px`,
			'--height': `${input.size}px`,
			'--font-size': fontPx(input.size),
		}
	}

	return {
		'--width': `${input.size.narrow}px`,
		'--height': `${input.size.narrow}px`,
		'--font-size': fontPx(input.size.narrow),
		'--min-821_width': `${input.size.wide}px`,
		'--min-821_height': `${input.size.wide}px`,
		'--min-821_font-size': fontPx(input.size.wide),
	}
}

export function UserAvatar(props: UserAvatarProps) {
	// Props must be read inside the render function so updates (for example
	// the account page swapping the avatar after an upload) re-render.

	const { displayName, avatarUrl, size, testId, variant } = props
	const initial = displayName.trim().charAt(0).toUpperCase() || '?'
	const well = variant === 'well'
	const intrinsic = intrinsicUserAvatarSize(size)
	const sizeStyle = css(
		avatarFaceSizeCss({ size, well }),
		{
			'--border-radius': radius.full,
			'--flex-shrink': '0',
			'--box-sizing': 'border-box',
		},
		well && { '--border': `1px solid ${colors.border}` },
	).style
	const fill = well ? colors.surface : colors.primarySoftest

	return avatarUrl ? (
		<img
			src={avatarUrl}
			alt=""
			width={intrinsic}
			height={intrinsic}
			data-testid={testId}
			{...css(sizeStyle, {
				'--object-fit': 'cover',
				'--display': 'block',
				'--background-color': fill,
			})}
		/>
	) : (
		<span
			aria-hidden="true"
			data-testid={testId}
			{...css(sizeStyle, {
				'--display': 'inline-flex',
				'--align-items': 'center',
				'--justify-content': 'center',
				'--background-color': fill,
				'--color': well ? colors.primaryText : colors.textMuted,
				'--font-family': well ? typography.fontFamilyDisplay : undefined,
				'--font-weight': well ? 700 : typography.fontWeight.semibold,
				'--line-height': 1,
				'--user-select': 'none',
			})}
		>
			{initial}
		</span>
	)
}
