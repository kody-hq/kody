import { normalizePath, type Plugin } from 'vite'

export function portableStartManifest(root: string) {
	const routeFilePrefix = `filePath:${JSON.stringify(`${normalizePath(root)}/`).slice(0, -1)}`
	return {
		name: 'kody:portable-start-manifest',
		apply: 'build',
		transform: (code: string, id: string) => {
			if (id !== '\0tanstack-start-manifest:v') return
			const portable = code.replaceAll(routeFilePrefix, 'filePath:"')
			if (portable !== code) return { code: portable, map: null }
		},
	} satisfies Plugin
}
