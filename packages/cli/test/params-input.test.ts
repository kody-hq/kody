import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { runCli } from '../src/cli.js'
import { readParamsFlags } from '../src/params-input.js'

async function withTempDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
	const dir = await mkdtemp(join(tmpdir(), 'kody-cli-params-'))
	try {
		return await run(dir)
	} finally {
		await rm(dir, { recursive: true, force: true, maxRetries: 10 })
	}
}

async function withStdin<T>(text: string, run: () => Promise<T>): Promise<T> {
	const descriptor = Object.getOwnPropertyDescriptor(process, 'stdin')
	Object.defineProperty(process, 'stdin', {
		configurable: true,
		get: () => Readable.from([Buffer.from(text)]),
	})
	try {
		return await run()
	} finally {
		if (descriptor) Object.defineProperty(process, 'stdin', descriptor)
	}
}

test('readParamsFlags reads inline JSON, a file, or stdin', async () => {
	assert.equal(await readParamsFlags({}), undefined)
	assert.deepEqual(await readParamsFlags({ params: '{"query":"email"}' }), {
		query: 'email',
	})
	await withTempDir(async (dir) => {
		const path = join(dir, 'patch.json')
		await writeFile(path, '{"title":"It\'s \\"quoted\\""}\n')
		assert.deepEqual(await readParamsFlags({ 'params-file': path }), {
			title: 'It\'s "quoted"',
		})
	})
	for (const values of [{ params: '-' }, { 'params-file': '-' }]) {
		assert.deepEqual(
			await withStdin('{"piped":true}', () => readParamsFlags(values)),
			{ piped: true },
		)
	}
})

test('readParamsFlags names the source and the JSON problem', async () => {
	await assert.rejects(
		readParamsFlags({ params: '[' }),
		/^Error: --params must be valid JSON \(.+\)\. Pass one JSON object/,
	)
	await assert.rejects(
		readParamsFlags({ params: '[]' }),
		/--params must be a JSON object, e\.g\. \{"query":"email"\} \(got an array\)/,
	)
	await assert.rejects(
		readParamsFlags({ params: '"x"' }),
		/--params must be a JSON object.*\(got string\)/,
	)
	await withTempDir(async (dir) => {
		const path = join(dir, 'broken.json')
		await writeFile(path, '{"a":')
		await assert.rejects(
			readParamsFlags({ 'params-file': path }),
			new RegExp(
				`--params-file ${path.replace(/[\\.]/g, '\\$&')} must be valid JSON \\(.+\\)`,
			),
		)
		const missing = join(dir, 'missing.json')
		await assert.rejects(
			readParamsFlags({ 'params-file': missing }),
			/Could not read --params-file .*missing\.json: ENOENT/,
		)
	})
	await assert.rejects(
		withStdin('null', () => readParamsFlags({ params: '-' })),
		/stdin params must be a JSON object.*\(got null\)/,
	)
	await assert.rejects(
		readParamsFlags({ 'params-file': ' ' }),
		/Pass a path to --params-file, or - to read stdin/,
	)
})

test('readParamsFlags takes one params source per run', async () => {
	await assert.rejects(
		readParamsFlags({ params: '{}', 'params-file': 'patch.json' }),
		/Pass params one way: --params <json> inline, or --params-file <path>/,
	)
})

async function capture(argv: Array<string>) {
	let stdout = ''
	let stderr = ''
	const code = await runCli(argv, {
		stdout: (text) => {
			stdout += text
		},
		stderr: (text) => {
			stderr += text
		},
	})
	return { code, stdout, stderr }
}

test('kody api reports a bad --params-file before any request', async () => {
	await withTempDir(async (dir) => {
		const path = join(dir, 'patch.json')
		await writeFile(path, '[1]')
		const { code, stdout } = await capture([
			'api',
			'pagePatch',
			'--params-file',
			path,
			'--token',
			'kody_at_test_token',
			'--api-url',
			'http://127.0.0.1:9',
			'--json',
		])
		assert.equal(code, 1)
		const body = JSON.parse(stdout) as { error: boolean; message: string }
		assert.equal(body.error, true)
		assert.match(
			body.message,
			/--params-file .*patch\.json must be a JSON object/,
		)
	})
})

test('kody execute rejects stdin for both the module and the params', async () => {
	const { code, stdout } = await capture([
		'execute',
		'--file',
		'-',
		'--params',
		'-',
		'--json',
	])
	assert.equal(code, 1)
	assert.match(
		(JSON.parse(stdout) as { message: string }).message,
		/stdin carries one input per run/,
	)
})
