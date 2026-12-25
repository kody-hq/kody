/** @jsxImportSource @emotion/react */
/** @jsxRuntime automatic */
import type { CSSObject } from '@emotion/react'
import { colors, radius, typography } from '#universal/styles/tokens.ts'

/**
 * Single pixel size, or a pair that this component owns in its own `css()`
 * layer. Caller descendant rules cannot shrink the face , every `css()` class
 * gets `@layer rmx.<class>`, and this component registers after its caller.
 */
export type UserAvatarSize =
	| number
	| {
			narrow: number
			wide: number
			/** Default 821 matches the site-header hamburger / profile stack. */
			wideMinWidth?: number
	  }

export type UserAvatarProps = {
	displayName: string
	avatarUrl: string | null
	size: UserAvatarSize
	testId?: string
	/** Stable collaborator color for initials when no photo is available. */
	tint?: string
	/**
	 * `well` is the redesign's avatar well , page surface behind a hairline
	 * ring, initials in the display face and the accent colour. It has to be a
	 * variant rather than something a caller layers on from a wrapper: every
	 * `css()` class gets its own `@layer rmx.<class>`, and this component's
	 * class is registered after its caller's, so a caller's descendant rule
	 * silently loses to whatever is declared here.
	 */
	variant?: 'plain' | 'well' | 'tile'
	/**
	 * Two letters instead of one when there is no photo. Organization tiles
	 * sit in a column of similar shapes: Overland is OV, Lynxx is LY.
	 */
	twoLetters?: boolean
}

function intrinsicUserAvatarSize(size: UserAvatarSize) {
	return typeof size === 'number' ? size : size.wide
}

function avatarFaceSizeCss(input: {
	size: UserAvatarSize
	well: boolean
}): CSSObject {
	const fontFactor = input.well ? 0.36 : 0.4
	const minFont = input.well ? 11 : 12
	const fontPx = (px: number) =>
		`${Math.max(minFont, Math.round(px * fontFactor))}px`

	if (typeof input.size === 'number') {
		return {
			width: `${input.size}px`,
			height: `${input.size}px`,
			fontSize: fontPx(input.size),
		}
	}

	const minWidth = input.size.wideMinWidth ?? 821
	return {
		width: `${input.size.narrow}px`,
		height: `${input.size.narrow}px`,
		fontSize: fontPx(input.size.narrow),
		[`@media (min-width: ${minWidth}px)`]: {
			width: `${input.size.wide}px`,
			height: `${input.size.wide}px`,
			fontSize: fontPx(input.size.wide),
		},
	}
}

let graphemes: Intl.Segmenter | null | undefined

function splitGraphemes(text: string) {
	// Created on first use. Browsers without Segmenter split by character and
	// its marks.
	if (graphemes === undefined)
		graphemes =
			typeof Intl.Segmenter === 'function'
				? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
				: null
	return graphemes
		? Array.from(graphemes.segment(text), (part) => part.segment)
		: // Keep combining marks with the character before them.
			(text.match(/\P{M}\p{M}*|\p{M}+/gu) ?? [])
}

/**
 * Avatar initials, by whole graphemes so accents and emoji stay intact. One
 * initial is the first character of the name. Two are the first two letters
 * or digits, which tells organization tiles apart: Overland is OV.
 */
export function avatarInitials(name: string, count: 1 | 2) {
	const text = name.trim().normalize('NFC')
	const parts =
		count === 1
			? splitGraphemes(text).slice(0, 1)
			: splitGraphemes(text.replace(/[^\p{L}\p{M}\p{N}]/gu, ''))
					// A mark with no letter before it has nothing to attach to.
					.filter((part) => /^[\p{L}\p{N}]/u.test(part))
					.slice(0, 2)
	return parts.join('').toUpperCase() || '?'
}

export function UserAvatar(props: UserAvatarProps) {
	// Props must be read inside the render function so updates (for example
	// the account page swapping the avatar after an upload) re-render.

	const { displayName, avatarUrl, size, testId, variant } = props
	const well = variant === 'well'
	const tile = variant === 'tile'
	const initial = avatarInitials(displayName, props.twoLetters ? 2 : 1)
	const intrinsic = intrinsicUserAvatarSize(size)
	const sizeStyle = {
		...avatarFaceSizeCss({ size, well }),
		borderRadius: tile ? radius.xl : radius.full,
		flexShrink: '0',
		boxSizing: 'border-box' as const,
		...(well ? { border: `1px solid ${colors.border}` } : {}),
	}
	const fill = well ? colors.surface : colors.primarySoftest
	const tint = props.tint
	const initials = !tint
		? {
				backgroundColor: fill,
				color: well ? colors.primaryText : colors.textMuted,
			}
		: tile
			? {
					backgroundColor: `color-mix(in srgb, ${tint} 86%, ${colors.logoWellInk})`,
					color: colors.onScrim,
				}
			: {
					backgroundColor: `color-mix(in srgb, ${tint} 16%, ${colors.surface})`,
					color: `color-mix(in srgb, ${tint} 45%, ${colors.text})`,
				}

	return avatarUrl ? (
		<img
			src={avatarUrl}
			loading={tile ? 'lazy' : undefined}
			alt=""
			width={intrinsic}
			height={intrinsic}
			data-testid={testId}
			css={{
				...sizeStyle,
				objectFit: 'cover',
				display: 'block',
				backgroundColor: fill,
			}}
		/>
	) : (
		<span
			aria-hidden="true"
			data-testid={testId}
			css={{
				...sizeStyle,
				display: 'inline-flex',
				alignItems: 'center',
				justifyContent: 'center',
				...initials,
				fontFamily: well || tile ? typography.fontFamilyDisplay : undefined,
				fontWeight: well || tile ? 700 : typography.fontWeight.semibold,
				...(props.twoLetters && { fontSize: '13px', letterSpacing: '0.02em' }),
				lineHeight: 1,
				userSelect: 'none',
			}}
		>
			{initial}
		</span>
	)
}
