import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'
import { parseJsonc } from './resource-utils.ts'

const repoRoot = path.resolve(import.meta.dirname, '../..')
// Cloudflare turns enhanced_error_serialization on by default from this date.
const defaultOnDate = '2026-04-21'

test('scripts compiled from the shared Worker source use one compatibility date', async () => {
	const entries = await Promise.all(
		(await readdir(path.join(repoRoot, 'packages'))).map(async (name) => {
			const dir = path.join(repoRoot, 'packages', name)
			const files = (await readdir(dir)).filter((file) =>
				/(?:^|\.)wrangler\.jsonc$/.test(file),
			)
			return Promise.all(
				files.map(async (file) => {
					const config = parseJsonc<{
						main?: string
						compatibility_date?: string
					}>(await readFile(path.join(dir, file), 'utf8'))
					return config.main &&
						path
							.resolve(dir, config.main)
							.startsWith(path.join(repoRoot, 'packages/worker/src/'))
						? [{ name: `${name}/${file}`, date: config.compatibility_date }]
						: []
				}),
			)
		}),
	)
	const workers = entries.flat(2)
	const origin = workers.find(({ name }) => name === 'worker/wrangler.jsonc')
	expect(origin?.date).toBeTruthy()
	expect(workers.filter(({ date }) => date !== origin?.date)).toEqual([])
})

test('every Worker keeps error names across RPC so caller failures stay typed', async () => {
	const packages = await readdir(path.join(repoRoot, 'packages'))
	const missing: Array<string> = []
	for (const name of packages) {
		const configPath = path.join(repoRoot, 'packages', name, 'wrangler.jsonc')
		const content = await readFile(configPath, 'utf8').catch(() => null)
		if (content === null) continue
		const config = parseJsonc<{
			compatibility_date?: string
			compatibility_flags?: Array<string>
		}>(content)
		const flags = config.compatibility_flags ?? []
		if (flags.includes('legacy_error_serialization')) missing.push(name)
		else if (
			(config.compatibility_date ?? '') < defaultOnDate &&
			!flags.includes('enhanced_error_serialization')
		)
			missing.push(name)
	}
	expect(missing).toEqual([])
})
