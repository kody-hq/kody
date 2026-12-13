import { expect, test } from 'vitest'
import { buildPublishCommitDiff } from '#app/package-publish-diff.ts'

test('diff filenames visibly distinguish Unicode controls, homoglyphs and literal escapes', async () => {
	const path = 'p\u0430ckage\u202e.json'
	const diff = await buildPublishCommitDiff({}, { [path]: 'x\n' })
	expect(diff.files[0]?.path).toBe(path)
	expect(diff.files[0]?.patch).toContain(
		String.raw`+++ "b/p\\u0430ckage\\u202e.json"`,
	)
	expect(diff.files[0]?.patch).not.toContain(path)
})

test('buildPublishCommitDiff classifies added, removed, and modified files', async () => {
	const diff = await buildPublishCommitDiff(
		{
			'README.md': '# Hello\n',
			'gone.ts': 'export const gone = true\n',
			'same.ts': 'export const same = 1\n',
		},
		{
			'README.md': '# Hello world\n',
			'new.ts': 'export const added = true\n',
			'same.ts': 'export const same = 1\n',
		},
	)

	expect(diff.omittedCount).toBe(0)
	expect(diff.files.map((file) => [file.path, file.status])).toEqual([
		['README.md', 'modified'],
		['gone.ts', 'removed'],
		['new.ts', 'added'],
	])
	expect(diff.files[0]?.patch).toContain('-# Hello')
	expect(diff.files[0]?.patch).toContain('+# Hello world')
	expect(diff.files[1]?.patch).toContain('-export const gone = true')
	expect(diff.files[2]?.patch).toContain('+export const added = true')
})

test('buildPublishCommitDiff omits identical trees and binary or oversized files', async () => {
	expect(
		await buildPublishCommitDiff({ 'a.ts': 'one' }, { 'a.ts': 'one' }),
	).toEqual({
		files: [],
		omittedCount: 0,
	})

	const huge = 'x'.repeat(80_001)
	const binary = 'ok\0nope'
	const diff = await buildPublishCommitDiff(
		{ 'huge.txt': 'old', 'bin.dat': 'plain' },
		{ 'huge.txt': huge, 'bin.dat': binary },
	)
	expect(diff.files).toEqual([
		{
			path: 'bin.dat',
			status: 'modified',
			patch: null,
			binary: {
				before: { sha256: expect.any(String), byteSize: 5, wasm: null },
				after: { sha256: expect.any(String), byteSize: 7, wasm: null },
			},
		},
		{ path: 'huge.txt', status: 'modified', patch: null },
	])

	const iconA = new TextDecoder('latin1').decode(
		Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 1]),
	)
	const iconB = new TextDecoder('latin1').decode(
		Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 2]),
	)
	expect(
		await buildPublishCommitDiff(
			{ 'community-icon.png': iconA },
			{ 'community-icon.png': iconA },
		),
	).toEqual({ files: [], omittedCount: 0 })
	expect(
		(
			await buildPublishCommitDiff(
				{ 'community-icon.png': iconA },
				{ 'community-icon.png': iconB },
			)
		).files,
	).toMatchObject([
		{ path: 'community-icon.png', status: 'modified', patch: null },
	])
})

test('buildPublishCommitDiff uses code-unit path order and own-property reads', async () => {
	const diff = await buildPublishCommitDiff(
		{
			'é.md': 'old accent',
			'z.md': 'old z',
		},
		{
			'A.md': 'new A',
			'é.md': 'new accent',
		},
	)
	expect(diff.files.map((file) => file.path)).toEqual(['A.md', 'z.md', 'é.md'])

	const inheritedName = await buildPublishCommitDiff(
		Object.fromEntries([['toString', 'old']]) as Record<string, string>,
		{},
	)
	expect(inheritedName.files).toEqual([
		{
			path: 'toString',
			status: 'removed',
			patch: expect.stringContaining('-old'),
		},
	])
})

test('buildPublishCommitDiff reports a changed Wasm binary by hash with its imports and exports', async () => {
	const latin1 = (bytes: Array<number>) => String.fromCharCode(...bytes)
	const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]
	// Exports `mul(i32, i32) -> i32`.
	const mul = latin1([
		...header,
		0x01,
		0x07,
		0x01,
		0x60,
		0x02,
		0x7f,
		0x7f,
		0x01,
		0x7f,
		0x03,
		0x02,
		0x01,
		0x00,
		0x07,
		0x07,
		0x01,
		0x03,
		0x6d,
		0x75,
		0x6c,
		0x00,
		0x00,
		0x0a,
		0x09,
		0x01,
		0x07,
		0x00,
		0x20,
		0x00,
		0x20,
		0x01,
		0x6c,
		0x0b,
	])
	const empty = latin1(header)
	const diff = await buildPublishCommitDiff(
		{ 'src/engine.wasm': empty },
		{ 'src/engine.wasm': mul, 'src/new.wasm': empty },
	)
	const [changed, added] = diff.files
	expect(changed).toMatchObject({
		path: 'src/engine.wasm',
		status: 'modified',
		patch: null,
		binary: {
			before: { byteSize: 8, wasm: { imports: [], exports: [] } },
			after: {
				byteSize: 41,
				wasm: { imports: [], exports: ['mul (function)'] },
			},
		},
	})
	expect(changed?.binary?.before?.sha256).toMatch(/^[0-9a-f]{64}$/)
	expect(changed?.binary?.after?.sha256).not.toBe(
		changed?.binary?.before?.sha256,
	)
	expect(added).toMatchObject({
		path: 'src/new.wasm',
		status: 'added',
		binary: {
			before: null,
			after: { sha256: changed?.binary?.before?.sha256 },
		},
	})
})

test('binary file types without NUL bytes still get a hash row, not a text patch', async () => {
	const diff = await buildPublishCommitDiff(
		{ 'docs/spec.pdf': '%PDF-1.7 old' },
		{ 'docs/spec.pdf': '%PDF-1.7 new' },
	)
	const [file] = diff.files
	expect(file?.patch).toBeNull()
	expect(file?.binary?.before?.sha256).not.toBe(file?.binary?.after?.sha256)
	expect(file?.binary?.after?.wasm).toBeNull()
})
