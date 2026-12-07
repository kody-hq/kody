import { expect, test } from 'vitest'
import { portableStartManifest } from './vite-portable-start-manifest.ts'

test('normalizes route paths without rewriting other manifest values', () => {
	const first = portableStartManifest('/first/checkout')
	const second = portableStartManifest('/second/checkout')
	const id = '\0tanstack-start-manifest:v'
	const source = (root: string) =>
		`({routes:{index:{filePath:"${root}/routes/index.tsx",preloads:["/assets/index.js"],other:"/first/checkout/keep"}}})`
	const expected = source('').replace('filePath:"/', 'filePath:"')
	expect(first.transform(source('/first/checkout'), id)?.code).toBe(expected)
	expect(second.transform(source('/second/checkout'), id)?.code).toBe(expected)
	expect(first.transform(source('/first/checkout'), 'other.ts')).toBeUndefined()
})
