import { expect, test } from 'vitest'
import { createSnapshotFilesWorkspace } from './checks.ts'

test('snapshot workspace ignores inherited object keys', async () => {
	const workspace = createSnapshotFilesWorkspace({ 'package.json': '{}' })
	expect(await workspace.readFile('constructor')).toBeNull()
	expect(await workspace.readFile('package.json')).toBe('{}')
	expect((await workspace.glob()).map((entry) => entry.path)).toEqual([
		'package.json',
	])
})
