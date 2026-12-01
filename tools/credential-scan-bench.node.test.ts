import { expect, test } from 'vitest'
import { parseModule } from '../packages/worker/src/credentials/module-placeholder-scan.ts'
import { generateServerModule } from './credential-scan-bench.ts'

test('a generated bench module reaches its size and parses', async () => {
	const source = generateServerModule(20 * 1024)
	const bytes = Buffer.byteLength(source)
	expect(bytes).toBeGreaterThanOrEqual(20 * 1024)
	expect(bytes).toBeLessThan(21 * 1024)
	expect(source).toContain('{{secret:api-token-0}}')
	expect(await parseModule(source)).not.toBeNull()
})
