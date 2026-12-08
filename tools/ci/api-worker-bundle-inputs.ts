import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Metafile } from 'esbuild'
import { isExecutedDirectly } from '../node-runtime.ts'

const root = resolve(import.meta.dirname, '../..')
const worker = resolve(root, 'packages/api-worker')

export function collectApiWorkerBundleInputs(): Array<string> {
	const outdir = mkdtempSync(join(tmpdir(), 'api-worker-metafile-'))
	const metafilePath = join(outdir, 'meta.json')
	try {
		execFileSync(
			process.execPath,
			[
				'wrangler-env.ts',
				'deploy',
				'--config',
				'packages/api-worker/wrangler.jsonc',
				'--name',
				'kody-api',
				'--env',
				'production',
				'--var',
				'APP_COMMIT_SHA:api-edge-bundle-inputs',
				'--dry-run',
				'--outdir',
				outdir,
				'--metafile',
				metafilePath,
			],
			{ cwd: root, stdio: ['ignore', 'pipe', 'inherit'] },
		)
		const metafile = JSON.parse(readFileSync(metafilePath, 'utf8')) as Metafile
		// Wrangler resolves metafile paths relative to the worker's config directory.
		const inputs = Object.keys(metafile.inputs)
			.map((file) => relative(root, resolve(worker, file)))
			.filter((file) => !isAbsolute(file) && !file.startsWith('..'))
			.map((file) => file.split(sep).join('/'))
			.filter((file) => !file.split('/').includes('node_modules'))
		if (inputs.length === 0)
			throw new Error('API worker metafile has no repo inputs')
		return [...new Set(inputs)].sort()
	} finally {
		rmSync(outdir, { recursive: true, force: true })
	}
}

if (isExecutedDirectly(import.meta.url)) {
	console.log(JSON.stringify(collectApiWorkerBundleInputs(), null, '\t'))
}
