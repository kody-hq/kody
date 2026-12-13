import type { BuildResult } from 'esbuild'

export function buildPublishBuilder(input: {
	outDir: string
	entryPoint?: string
	write?: boolean
	metafile?: boolean
}): Promise<BuildResult>
