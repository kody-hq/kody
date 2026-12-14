import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import {
	mockupsDir,
	mockupVariants,
	parseMockupArgs,
	resolveMockupTarget,
} from './mockup.ts'

test('parses flags around the target', () => {
	expect(
		parseMockupArgs([
			'examples/not-found',
			'--states',
			'a,b',
			'--only',
			'dark-mobile',
			'--signed-in',
			'--keep-focus',
		]),
	).toEqual({
		target: 'examples/not-found',
		states: ['a', 'b'],
		variants: [mockupVariants[3]],
		signedIn: true,
		keepFocus: true,
	})
	expect(parseMockupArgs(['x']).variants).toEqual(mockupVariants)
})

test('copies outside files into local/', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'mockup-'))
	const file = path.join(dir, 'zz-test-copy.mockup.tsx')
	const copy = path.join(mockupsDir, 'local', 'zz-test-copy.mockup.tsx')
	writeFileSync(file, "export default { title: 'x', states: {} }\n")
	try {
		expect(resolveMockupTarget(file)).toEqual({ name: 'local/zz-test-copy' })
		expect(existsSync(copy)).toBe(true)
		expect(resolveMockupTarget(file)).toEqual({ name: 'local/zz-test-copy' })
	} finally {
		rmSync(dir, { recursive: true, force: true })
		rmSync(copy, { force: true })
	}
})

test('keeps a different local mockup with the same file name', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'mockup-'))
	const file = path.join(dir, 'zz-test-clash.mockup.tsx')
	const copy = path.join(mockupsDir, 'local', 'zz-test-clash.mockup.tsx')
	const local = "export default { title: 'local', states: {} }\n"
	mkdirSync(path.dirname(copy), { recursive: true })
	writeFileSync(copy, local)
	writeFileSync(file, "export default { title: 'outside', states: {} }\n")
	try {
		expect(() => resolveMockupTarget(file)).toThrow(/already exists/)
		expect(readFileSync(copy, 'utf8')).toBe(local)
	} finally {
		rmSync(dir, { recursive: true, force: true })
		rmSync(copy, { force: true })
	}
})
