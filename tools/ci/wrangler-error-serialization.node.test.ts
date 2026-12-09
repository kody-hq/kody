import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from 'vitest'
import { parseJsonc } from './resource-utils.ts'

const repoRoot = path.resolve(import.meta.dirname, '../..')
// Cloudflare turns enhanced_error_serialization on by default from this date.
const defaultOnDate = '2026-04-21'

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
		if (flags.includes('no_enhanced_error_serialization')) missing.push(name)
		else if (
			(config.compatibility_date ?? '') < defaultOnDate &&
			!flags.includes('enhanced_error_serialization')
		)
			missing.push(name)
	}
	expect(missing).toEqual([])
})
