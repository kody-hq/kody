import type { TokenamiProperties } from '@tokenami/css'
import { colors } from './tokens.ts'

/** A small elevation step for surfaces inside another card. */
export const nestedSurfaceDarkCss: TokenamiProperties = {
	'--background': `color-mix(in srgb, ${colors.surface} 94%, ${colors.text})`,
	'--border-color': `color-mix(in srgb, ${colors.border} 65%, ${colors.surface})`,
}

/** Shared card material, derived entirely from the active theme. */
export const surfaceCardCss: TokenamiProperties = {
	'--border': `1px solid ${colors.borderSubtle}`,
	'--border-radius': '1rem',
	'--background-color': colors.surface,
	'--background-image': `linear-gradient(145deg, transparent, color-mix(in srgb, ${colors.background} 15%, transparent))`,
	'--box-shadow': `inset 0 1px 0 color-mix(in srgb, ${colors.surface} 80%, transparent), 0 8px 32px color-mix(in srgb, ${colors.text} 4%, transparent)`,
	'--dark_box-shadow': `inset 0 1px 0 color-mix(in srgb, ${colors.text} 5%, transparent), 0 8px 32px color-mix(in srgb, ${colors.background} 40%, transparent)`,
}
