import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	findPackageFetchBodyWarnings,
	moduleLoaderForPath,
} from '../src/fetch-body-package-scan.js'
import { formatFetchBodySecretResolutionWarning } from '../src/fetch-body-secret-resolution.js'

const unresolvedBodyFetch =
	"export async function send(body: string) {\n\treturn fetch('https://api.example.com', { method: 'POST', body })\n}\n"

test('only warns on spread headers it cannot verify and on a Headers instance', async () => {
	await withTree(
		{
			'index.js': [
				'export async function post(url, body, init = {}, mode) {',
				"  await fetch(url, { body, headers: { ...init.headers, 'x-kody-secret-resolution': 'headers-only' } })",
				"  await fetch(url, { body, headers: { 'x-kody-secret-resolution': 'headers-only', ...init.headers } })",
				"  await fetch(url, { body, headers: { ...init.headers, 'x-kody-secret-resolution': mode } })",
				"  await fetch(url, { body, headers: { ...init.headers, 'x-kody-secret-resolution': 'on' } })",
				'  const headers = new Headers(init.headers)',
				"  headers.set('x-kody-secret-resolution', 'headers-only')",
				'  return fetch(url, { body, headers })',
				'}',
			].join('\n'),
		},
		async (root) => {
			const hits = await findPackageFetchBodyWarnings({
				entryPath: join(root, 'index.js'),
				packageRoot: root,
			})
			assert.deepEqual(
				hits.map(({ line }) => line),
				[3, 4, 5, 8],
			)
			const warning = formatFetchBodySecretResolutionWarning(hits) ?? ''
			assert.match(warning, /Kody could not verify .*x-kody-secret-resolution/)
			assert.match(warning, /after the last spread in a headers object literal/)
		},
	)
})

test('warns when a type assertion is followed by a different headers value', async () => {
	await withTree(
		{
			'index.ts': [
				'export function post(url: string, body: string, base: Record<string, string>) {',
				"  const safe = { ...base, 'x-kody-secret-resolution': 'headers-only' } as const",
				'  fetch(url, { body, headers: safe })',
				"  const replaced = { ...base, 'x-kody-secret-resolution': 'headers-only' } as Record<string, string> && {}",
				'  return fetch(url, { body, headers: replaced })',
				'}',
			].join('\n'),
		},
		async (root) => {
			const hits = await findPackageFetchBodyWarnings({
				entryPath: join(root, 'index.ts'),
				packageRoot: root,
			})
			assert.deepEqual(hits, [{ path: 'index.ts', line: 5 }])
		},
	)
})

async function withTree(
	files: Record<string, string>,
	fn: (root: string) => Promise<void>,
) {
	const root = await mkdtemp(join(tmpdir(), 'kody-fetch-body-scan-'))
	try {
		for (const [path, content] of Object.entries(files)) {
			await mkdir(join(root, path, '..'), { recursive: true })
			await writeFile(join(root, path), content)
		}
		await fn(root)
	} finally {
		await rm(root, { recursive: true, force: true, maxRetries: 10 })
	}
}

test('moduleLoaderForPath picks the loader by extension', () => {
	assert.equal(moduleLoaderForPath('src/app.ts'), 'ts')
	assert.equal(moduleLoaderForPath('src/app.mts'), 'ts')
	assert.equal(moduleLoaderForPath('src/app.cts'), 'ts')
	assert.equal(moduleLoaderForPath('src/app.tsx'), 'tsx')
	assert.equal(moduleLoaderForPath('src/app.jsx'), 'jsx')
	assert.equal(moduleLoaderForPath('src/app.js'), 'js')
	assert.equal(moduleLoaderForPath('src/app.mjs'), 'js')
})

for (const [label, generic] of [
	['generic arrow', 'const first = <T>(xs: T[]): T | undefined => xs[0]'],
	['generic arrow with trailing comma', 'const first = <T,>(xs: T[]) => xs[0]'],
	['function declaration', 'function first<T>(xs: T[]) { return xs[0] }'],
] as const) {
	test(`follows imports from a .ts entry with a ${label}`, async () => {
		await withTree(
			{
				'src/app.ts': `import { send } from './send.ts'\n${generic}\nexport default { async fetch() { await send(String(first([1]))); return new Response('ok') } }\n`,
				'src/send.ts': unresolvedBodyFetch,
			},
			async (root) => {
				const hits = await findPackageFetchBodyWarnings({
					entryPath: join(root, 'src/app.ts'),
					packageRoot: root,
				})
				assert.deepEqual(hits, [{ path: 'src/send.ts', line: 2 }])
			},
		)
	})
}

test('follows imports from a .tsx entry with JSX', async () => {
	await withTree(
		{
			'src/app.tsx': `import { send } from './send.ts'\nconst view = <main>hi</main>\nexport default { async fetch() { await send(String(view)); return new Response('ok') } }\n`,
			'src/send.ts': unresolvedBodyFetch,
		},
		async (root) => {
			const hits = await findPackageFetchBodyWarnings({
				entryPath: join(root, 'src/app.tsx'),
				packageRoot: root,
			})
			assert.deepEqual(hits, [{ path: 'src/send.ts', line: 2 }])
		},
	)
})

test('skips a shared headers-only const and a browser script string', async () => {
	await withTree(
		{
			'src/app.ts': [
				"import { send } from './send.ts'",
				"const escapeTicks = (text: string) => text.replace(/`/g, '\\\\x60')",
				'const SCRIPT = `<script>',
				"await fetch(record.url, { method: 'POST', body: new URLSearchParams(record.fields) })",
				'</script>`',
				"export default { async fetch() { await send(escapeTicks(SCRIPT)); return new Response('ok') } }",
				'',
			].join('\n'),
			'src/send.ts': [
				'const ROUTER_HEADERS = {',
				"\tAuthorization: 'Bearer {{secret:router}}',",
				"\t'x-kody-secret-resolution': 'headers-only',",
				'}',
				'export async function send(body: string) {',
				"\tawait fetch('https://api.example.com', { method: 'POST', headers: ROUTER_HEADERS, body })",
				"\treturn fetch('https://api.example.com', { method: 'POST', body })",
				'}',
				'',
			].join('\n'),
		},
		async (root) => {
			const hits = await findPackageFetchBodyWarnings({
				entryPath: join(root, 'src/app.ts'),
				packageRoot: root,
			})
			assert.deepEqual(hits, [{ path: 'src/send.ts', line: 7 }])
		},
	)
})
