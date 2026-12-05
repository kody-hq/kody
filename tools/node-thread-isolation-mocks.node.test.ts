import { isMainThread } from 'node:worker_threads'
import { expect, test, vi } from 'vitest'
import { basename } from 'node:path'

vi.mock('node:path', { spy: true })

test('an isolated thread can change globals, environment, and module mocks', () => {
	expect(isMainThread).toBe(false)
	expect(Reflect.get(globalThis, '__kodyNodeIsolationTest')).toBeUndefined()
	expect(process.env.KODY_NODE_ISOLATION_TEST).toBeUndefined()
	Reflect.set(globalThis, '__kodyNodeIsolationTest', true)
	process.env.KODY_NODE_ISOLATION_TEST = 'changed'
	vi.mocked(basename).mockReturnValue('mocked')
	expect(basename('/test/path')).toBe('mocked')
})
