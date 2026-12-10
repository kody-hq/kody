/** @jsxImportSource react */
/** @jsxRuntime automatic */
import type { ReactNode } from 'react'
import { iconBrandAssets, iconGlyphs, type IconName } from './icon-glyphs.tsx'
import { publicAsset } from '../public-assets.ts'

export type { IconName } from './icon-glyphs.tsx'

/**
 * Iconic draws in a 24×24 viewBox with ~4.75 units of padding so the 1.5px
 * stroke never clips. That reads small next to type. Crop to the glyph the
 * same way `provider-icons` crops padded brand marks. Glyphs carry their own
 * stroke and fill — do not stamp stroke on the `<svg>` or fill-only marks
 * inherit it and bloat.
 */
const iconicGlyphViewBox = '3.75 3.75 16.5 16.5'

const defaultIconSize = '1em'

function isBrandIcon(name: IconName): name is keyof typeof iconBrandAssets {
	return Object.hasOwn(iconBrandAssets, name)
}

export function renderIcon(
	name: IconName,
	options: { size?: string; title?: string } = {},
): ReactNode {
	const size = options.size ?? defaultIconSize
	const labelled = Boolean(options.title)
	if (isBrandIcon(name)) {
		const asset = publicAsset(`/images/icons/${iconBrandAssets[name]}.svg`)
		return (
			<span
				data-icon={name}
				aria-hidden={labelled ? undefined : 'true'}
				role={labelled ? 'img' : undefined}
				aria-label={options.title}
				style={{
					display: 'inline-block',
					width: size,
					height: size,
					backgroundColor: 'currentColor',
					mask: `url("${asset}") center / contain no-repeat`,
				}}
			/>
		)
	}
	return (
		<svg
			data-icon={name}
			viewBox={iconicGlyphViewBox}
			width={size}
			height={size}
			fill="none"
			aria-hidden={labelled ? undefined : 'true'}
			role={labelled ? 'img' : undefined}
			aria-label={options.title}
			focusable={false}
		>
			{iconGlyphs[name]()}
		</svg>
	)
}
