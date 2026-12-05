import { isMainThread } from 'node:worker_threads'
import { basename } from 'node:path'
import { expect, test, vi } from 'vitest'

test('an isolated thread sees fresh globals, environment, and modules', () => {
	expect(isMainThread).toBe(false)
	expect(Reflect.get(globalThis, '__kodyNodeIsolationTest')).toBeUndefined()
	expect(process.env.KODY_NODE_ISOLATION_TEST).toBeUndefined()
	expect(vi.isMockFunction(basename)).toBe(false)
	expect(basename('/test/path')).toBe('path')
})
