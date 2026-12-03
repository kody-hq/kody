import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { Metafile } from 'esbuild'
import { buildCli } from '../packages/cli/scripts/build-cli.mjs'
import { buildPublishBuilder } from '../packages/cli/scripts/build-publish-builder.mjs'

const root = resolve(import.meta.dirname, '..')
const cli = resolve(root, 'packages/cli')

function bundleInputs(metafile: Metafile, workingDir: string) {
	return Object.values(metafile.outputs)
		.flatMap((output) => [
			...(output.entryPoint ? [output.entryPoint] : []),
			...Object.entries(output.inputs)
				.filter(([, input]) => input.bytesInOutput > 0)
				.map(([file]) => file),
		])
		.map((file) => relative(root, resolve(workingDir, file)))
		.filter((file) => !isAbsolute(file) && !file.startsWith('..'))
		.map((file) => file.split(sep).join('/'))
		.filter((file) => !file.split('/').includes('node_modules'))
}

export async function collectCliBundleInputs() {
	const [cliBuild, publishBuilder] = await Promise.all([
		buildCli({ write: false, metafile: true }),
		buildPublishBuilder({
			outDir: resolve(cli, 'dist'),
			write: false,
			metafile: true,
		}),
	])
	return new Set([
		...bundleInputs(cliBuild.metafile!, cli),
		...bundleInputs(publishBuilder.metafile!, process.cwd()),
		'packages/worker/package.json',
	])
}
