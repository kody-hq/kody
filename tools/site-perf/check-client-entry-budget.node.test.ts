import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, expect, test } from 'vitest'
import { checkClientEntryBudget } from './check-client-entry-budget.ts'

const tempDirs: Array<string> = []

afterEach(async () => {
	await Promise.all(
		tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	)
})

async function createBuildFixture(input: {
	budgetBytes: number
	totalGzipBudgetBytes?: number
	rootPreloads: Array<string>
	rootScripts?: Array<string>
	homePreloads?: Array<string>
	clientFiles: Record<string, string>
}) {
	const dir = await mkdtemp(path.join(tmpdir(), 'kody-client-entry-budget-'))
	tempDirs.push(dir)
	const buildDir = path.join(dir, 'dist')
	const serverAssetsDir = path.join(buildDir, 'server', 'assets')
	const clientAssetsDir = path.join(buildDir, 'client', 'assets')
	await Promise.all([
		mkdir(serverAssetsDir, { recursive: true }),
		mkdir(clientAssetsDir, { recursive: true }),
	])

	const budgetPath = path.join(dir, 'budget.json')
	await writeFile(
		budgetPath,
		JSON.stringify({
			htmlBytes: 220000,
			sameOriginJsBytes: input.budgetBytes,
			homepageJsGzipBytes: input.totalGzipBudgetBytes ?? 600000,
			lcpImageBytes: 40000,
		}),
	)

	const manifest = {
		routes: {
			__root__: {
				preloads: input.rootPreloads,
				scripts: (input.rootScripts ?? []).map((src) => ({ attrs: { src } })),
			},
			'/': {
				preloads: input.homePreloads ?? [],
			},
		},
	}
	await writeFile(
		path.join(serverAssetsDir, '_tanstack-start-manifest_v-test.js'),
		`export const tsrStartManifest = () => (${JSON.stringify(manifest)});\n`,
	)

	await Promise.all(
		Object.entries(input.clientFiles).map(([name, content]) =>
			writeFile(path.join(clientAssetsDir, name), content),
		),
	)

	return { buildDir, budgetPath }
}

test('passes when homepage JS chunks stay within budget and ignores larger non-homepage chunks', async () => {
	const { buildDir, budgetPath } = await createBuildFixture({
		budgetBytes: 500,
		rootPreloads: ['/assets/index-abc.js', '/assets/vendor-abc.js'],
		rootScripts: ['/assets/index-abc.js'],
		homePreloads: ['/assets/home-abc.js'],
		clientFiles: {
			'index-abc.js': 'a'.repeat(400),
			'vendor-abc.js': 'b'.repeat(200),
			'home-abc.js': 'c'.repeat(150),
			'workspace-editor-xyz.js': 'd'.repeat(2000),
		},
	})

	const result = await checkClientEntryBudget({ buildDir, budgetPath })
	expect(result.asset).toBe('/assets/index-abc.js')
	expect(result.bytes).toBe(400)
	expect(result.budgetBytes).toBe(500)
	expect(result.totalGzipBytes).toBe(
		gzipSync('a'.repeat(400)).length +
			gzipSync('b'.repeat(200)).length +
			gzipSync('c'.repeat(150)).length,
	)
})

test('checks total gzip when every individual homepage chunk fits', async () => {
	const build = await createBuildFixture({
		budgetBytes: 500,
		totalGzipBudgetBytes: 40,
		rootPreloads: ['/assets/a.js', '/assets/b.js'],
		clientFiles: { 'a.js': 'a'.repeat(300), 'b.js': 'b'.repeat(300) },
	})
	await expect(checkClientEntryBudget(build)).rejects.toThrow(
		/gzip across 2 assets/,
	)
})

test('fails with largest contributing modules when entry chunk exceeds budget', async () => {
	const bigLine = `const big = "${'x'.repeat(300)}";`
	const smallLine = `const small = "y";`
	const generated = `${bigLine}\n${smallLine}\n`
	// VLQ: AAAA = (0,0,0,0) -> source 0; ACAA = (0,1,0,0) -> source 1.
	const sourceMap = JSON.stringify({
		version: 3,
		sources: [
			'packages/worker/start/components/heavy-dialog.tsx',
			'packages/worker/start/routes/__root.tsx',
		],
		mappings: 'AAAA;ACAA',
	})

	const { buildDir, budgetPath } = await createBuildFixture({
		budgetBytes: 200,
		rootPreloads: ['/assets/index-over.js'],
		clientFiles: {
			'index-over.js': generated,
			'index-over.js.map': sourceMap,
		},
	})

	await expect(
		checkClientEntryBudget({ buildDir, budgetPath }),
	).rejects.toThrow(
		/Homepage client JS chunk \/assets\/index-over\.js is \d+ bytes, exceeding the 200 byte budget.*Largest contributing modules.*heavy-dialog\.tsx/s,
	)
})

test('fails when a / route preload chunk exceeds the shared budget', async () => {
	const { buildDir, budgetPath } = await createBuildFixture({
		budgetBytes: 100,
		rootPreloads: ['/assets/index-ok.js'],
		homePreloads: ['/assets/home-over.js'],
		clientFiles: {
			'index-ok.js': 'a'.repeat(50),
			'home-over.js': 'b'.repeat(150),
		},
	})

	await expect(
		checkClientEntryBudget({ buildDir, budgetPath }),
	).rejects.toThrow(
		/\/assets\/home-over\.js is 150 bytes, exceeding the 100 byte budget/,
	)
})

test('fails clearly when the TanStack Start manifest is missing', async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'kody-client-entry-missing-'))
	tempDirs.push(dir)
	await mkdir(path.join(dir, 'server', 'assets'), { recursive: true })
	await mkdir(path.join(dir, 'client', 'assets'), { recursive: true })

	await expect(checkClientEntryBudget({ buildDir: dir })).rejects.toThrow(
		/Could not find _tanstack-start-manifest_v-\*\.js/,
	)
})
