import type { Plugin } from 'esbuild'

export function embeddedTypescriptLibMapSource(
	source: string,
	compressed: boolean,
): string
export function embeddedTypescriptLibsPlugin(options: {
	compressed: boolean
}): Plugin
