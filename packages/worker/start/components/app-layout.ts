import { css, type TokenamiProperties } from '@tokenami/css'
import type { AppShell } from '../app-shell.ts'
import { spacing, typography } from '#universal/styles/tokens.ts'

export const appFrameCss: TokenamiProperties = {
	'--width': '100%',
	'--min-height': 'var(--app-frame-min-height, 100vh)',
	'--flex': 1,
	'--display': 'flex',
	'--flex-direction': 'column',
	'--font-family': typography.fontFamily,
	'--box-sizing': 'border-box',
	'--overflow-x': 'clip',
}

export function appMainCss(
	shell: AppShell,
	illustratedError: boolean,
): TokenamiProperties {
	const auth = shell.mode === 'auth'
	return css(
		{
			'--width': '100%',
			'--box-sizing': 'border-box',
			'--flex': 1,
		},
		auth
			? { '--display': 'grid' }
			: illustratedError || shell.gutters === 'page'
				? {}
				: mainGutterPaddingCss,
	).style
}

export const mainGutterPaddingCss: TokenamiProperties = {
	'--padding': `${spacing.lg} ${spacing.xl} ${spacing.sm}`,
	'--between-640-1024_padding': `${spacing.sm} ${spacing.sm} 0`,
	'--mobile_padding': `${spacing.md} ${spacing.md} ${spacing.sm}`,
}
