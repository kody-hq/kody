export const ogPalettes = {
	light: {
		primary: '#008819',
		primaryHover: '#007406',
		onPrimary: '#ffffff',
		primaryText: '#006d00',
		background: '#e6e8ea',
		surface: '#f6f7f8',
		text: '#171b20',
		textMuted: '#4e535a',
		textReading: '#3a3f46',
		border: '#c7cbd0',
	},
	dark: {
		primary: '#33c447',
		primaryHover: '#48d858',
		onPrimary: '#031c08',
		primaryText: '#45cd55',
		background: '#111417',
		surface: '#1b1e23',
		text: '#eaedf0',
		textMuted: '#a0a5ab',
		textReading: '#c5c9ce',
		border: '#32363b',
	},
} as const

export type OgTheme = keyof typeof ogPalettes
export type OgPalette = (typeof ogPalettes)[OgTheme]

/** Dark is the default look; `?theme=light` on an OG route asks for the other. */
export const OG_DEFAULT_THEME: OgTheme = 'dark'

export function parseOgTheme(value: string | null): OgTheme {
	return value === 'light' || value === 'dark' ? value : OG_DEFAULT_THEME
}

export function getOgPalette(theme: OgTheme = OG_DEFAULT_THEME) {
	return ogPalettes[theme]
}

export const ogPalette = ogPalettes[OG_DEFAULT_THEME]
