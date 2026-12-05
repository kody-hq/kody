import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, vi } from 'vitest'
import { nodeForkTestFiles } from './node-test-pool.ts'

vi.mock('node:fs', { spy: true })

test('fork discovery skips a file that vanishes after globbing', () => {
	const root = import.meta.dirname
	vi.mocked(globSync).mockReturnValueOnce([
		'vanished.node.test.ts',
		'kept.node.test.ts',
	])
	vi.mocked(readFileSync)
		.mockImplementationOnce(() => {
			throw Object.assign(new Error('file vanished'), { code: 'ENOENT' })
		})
		.mockReturnValueOnce('process.chdir(dir)')

	expect(nodeForkTestFiles(root, [])).toEqual(['kept.node.test.ts'])
	expect(readFileSync).toHaveBeenCalledWith(
		resolve(root, 'vanished.node.test.ts'),
		'utf8',
	)
})

test('fork discovery does not swallow other read failures', () => {
	const error = Object.assign(new Error('access denied'), { code: 'EACCES' })
	vi.mocked(globSync).mockReturnValueOnce(['unreadable.node.test.ts'])
	vi.mocked(readFileSync).mockImplementationOnce(() => {
		throw error
	})

	expect(() => nodeForkTestFiles(import.meta.dirname, [])).toThrow(error)
})
