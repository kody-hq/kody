import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { startWorkerd } from '../src/dev/workerd-process.js'
import { needsWorkerdAbsoluteImportPrefix } from '../src/local-package-graph.js'
import {
	createRuntimeFlatAliasSource,
	createWorkerdConfig,
	localWorkerModuleNames,
} from '../src/local-runtime-source.js'
import { resolveLocalPackageModules } from '../src/mock-local-deps.js'
import { loadPackageManifest } from '../src/package-manifest.js'
import { ensureWorkerdBinary } from '../src/workerd-binary.js'

test('needsWorkerdAbsoluteImportPrefix covers runtime alias and kody:@ only', () => {
	assert.equal(
		needsWorkerdAbsoluteImportPrefix(localWorkerModuleNames.runtimeFlatAlias),
		true,
	)
	assert.equal(needsWorkerdAbsoluteImportPrefix('kody:@a/b/c'), true)
	assert.equal(needsWorkerdAbsoluteImportPrefix('/kody:@a/b/c'), false)
	assert.equal(
		needsWorkerdAbsoluteImportPrefix(
			`/${localWorkerModuleNames.runtimeFlatAlias}`,
		),
		false,
	)
	assert.equal(needsWorkerdAbsoluteImportPrefix('kody:runtime'), false)
	assert.equal(needsWorkerdAbsoluteImportPrefix('./relative.js'), false)
})

async function writeReproTree(parent: string) {
	const app = join(parent, 'app')
	const leaf = join(parent, 'leaf')
	const mid = join(parent, 'mid')
	await mkdir(join(app, '.kody'), { recursive: true })
	await mkdir(leaf, { recursive: true })
	await mkdir(mid, { recursive: true })

	await writeFile(
		join(leaf, 'package.json'),
		JSON.stringify({
			name: '@repro/leaf',
			type: 'module',
			exports: { './value': './value.ts' },
			kody: { id: 'leaf' },
		}),
	)
	await writeFile(join(leaf, 'value.ts'), `export const value = 'leaf-ok'\n`)

	await writeFile(
		join(mid, 'package.json'),
		JSON.stringify({
			name: '@repro/mid',
			type: 'module',
			exports: { './main': './main.ts' },
			kody: { id: 'mid' },
		}),
	)
	await writeFile(
		join(app, 'package.json'),
		JSON.stringify({
			name: '@repro/app',
			type: 'module',
			exports: { './main': './main.ts' },
			kody: { id: 'app' },
		}),
	)
	await writeFile(
		join(app, '.kody/deps.json'),
		JSON.stringify({
			'@repro/leaf': '../leaf',
			'@repro/mid': '../mid',
		}),
	)
	return { app, mid }
}

test('workerd links both kody:runtime and nested kody:@ imports in a local dependency', async () => {
	const parent = await mkdtemp(join(tmpdir(), 'kody-local-abs-workerd-'))
	const workDir = await mkdtemp(join(tmpdir(), 'kody-local-abs-wd-'))
	let handle: Awaited<ReturnType<typeof startWorkerd>> | undefined
	try {
		const { app, mid } = await writeReproTree(parent)
		await writeFile(
			join(mid, 'main.ts'),
			`import { kody } from 'kody:runtime'\nimport { value } from 'kody:@repro/leaf/value'\nexport const both = { hasKody: typeof kody === 'object', value }\n`,
		)
		const entryCode = `import { both } from 'kody:@repro/mid/main'\nexport default async () => both\n`
		await writeFile(join(app, 'main.ts'), entryCode)
		const resolved = await resolveLocalPackageModules({
			code: entryCode,
			packageRoot: app,
			selfManifest: await loadPackageManifest(app),
		})
		assert.equal(resolved.unresolved.length, 0)

		const workerdPath = await ensureWorkerdBinary()
		await writeFile(
			join(workDir, 'entry.js'),
			`import user from "./main.js";
export default {
  async fetch() {
    const result = await user();
    return new Response(JSON.stringify(result), {
      headers: { "content-type": "application/json" },
    });
  },
};
`,
		)
		await writeFile(
			join(workDir, 'main.js'),
			`import { both } from "kody:@repro/mid/main";\nexport default async () => both;\n`,
		)
		// Minimal kody:runtime stand-in — only typeof checks in the fixture.
		await writeFile(
			join(workDir, 'runtime.js'),
			`export const kody = { mock: true };\nexport default { kody };\n`,
		)
		await writeFile(
			join(workDir, localWorkerModuleNames.runtimeFlatAlias),
			createRuntimeFlatAliasSource(),
		)
		for (const [index, module] of resolved.modules.entries()) {
			const file = `pkg-${index}.js`
			await writeFile(join(workDir, file), module.esModule!)
		}
		const config = createWorkerdConfig({
			bridgePort: 1,
			files: {
				entry: 'entry.js',
				user: 'main.js',
				runtime: 'runtime.js',
			},
			packageModules: resolved.modules.map((module, index) => ({
				name: module.name,
				file: `pkg-${index}.js`,
			})),
		})
		const configPath = join(workDir, 'config.capnp')
		await writeFile(configPath, config)
		handle = await startWorkerd({
			workerdPath,
			configPath,
			cwd: workDir,
			env: { ...process.env, KODY_RUN_SECRET: 'test-secret' },
			onStdoutLine: () => {},
			onStderrLine: () => {},
		})
		const response = await fetch(`http://127.0.0.1:${handle.port}/`, {
			headers: { 'x-kody-run-secret': 'test-secret' },
		})
		// Local execute entry checks the run secret; this minimal entry does not.
		// Just proving modules linked: a 200 with JSON body.
		const body = await response.text()
		assert.equal(response.status, 200, body)
		assert.deepEqual(JSON.parse(body), { hasKody: true, value: 'leaf-ok' })
	} finally {
		await handle?.kill()
		await rm(parent, { recursive: true, force: true, maxRetries: 10 })
		await rm(workDir, { recursive: true, force: true, maxRetries: 10 })
	}
})
