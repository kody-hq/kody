import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { runPreview } from '../src/preview.js'

test('promote submits and retries only the reviewed digest', async (t) => {
	const id = 'a'.repeat(32)
	const artifactDigest = 'c'.repeat(64)
	let calls = 0
	t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		assert.equal(url.pathname, `/v1/package-previews/${id}/promote`)
		assert.equal(init.method, 'POST')
		assert.deepEqual(JSON.parse(String(init.body)), { artifactDigest })
		return Response.json({
			status: calls++ ? 'published' : 'finish_publishing',
			commit: 'candidate',
		})
	})
	const input = {
		apiUrl: 'https://api.kody.codes',
		token: async () => 'fixture',
	}
	await assert.rejects(
		runPreview({ ...input, args: ['promote', id, 'bad'] }),
		/exact preview artifact digest/,
	)
	const promote = () =>
		runPreview({ ...input, args: ['promote', id, artifactDigest] })
	assert.deepEqual(await promote(), {
		status: 'finish_publishing',
		commit: 'candidate',
	})
	assert.deepEqual(await promote(), {
		status: 'published',
		commit: 'candidate',
	})
})

test('preview share commands bind creation to a revision and revoke by share ID', async (t) => {
	const id = 'a'.repeat(32)
	const shareId = 'b'.repeat(32)
	const artifactDigest = 'c'.repeat(64)
	const shares = `/v1/package-previews/${id}/shares`
	const calls: Array<{ method?: string; path: string; body?: unknown }> = []
	t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		calls.push({
			method: init.method,
			path: url.pathname,
			body: init.body ? JSON.parse(String(init.body)) : undefined,
		})
		return Response.json({})
	})
	const input = {
		apiUrl: 'https://api.kody.codes',
		token: async () => 'fixture',
	}
	await assert.rejects(
		runPreview({ ...input, args: ['share', id, 'create', 'wrong'] }),
		/artifact digest/,
	)
	await runPreview({ ...input, args: ['share', id, 'create', artifactDigest] })
	await runPreview({ ...input, args: ['share', id, 'list'] })
	await runPreview({ ...input, args: ['share', id, 'revoke', shareId] })
	assert.deepEqual(calls, [
		{ method: 'POST', path: shares, body: { artifactDigest } },
		{ method: 'GET', path: shares, body: undefined },
		{ method: 'DELETE', path: `${shares}/${shareId}`, body: undefined },
	])
})

test('preview dispatch sends the selected surface, payload, and flags', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const bodyPath = fileURLToPath(new URL('./preview.test.ts', import.meta.url))
	const requests: Array<Record<string, unknown>> = []
	t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		assert.equal(url.pathname, `/v1/package-previews/${id}/dispatch`)
		assert.equal(init.method, 'POST')
		requests.push(JSON.parse(String(init.body)))
		return Response.json({ status: 'accepted', run_id: 'fixture' })
	})
	const input = {
		apiUrl: 'https://api.kody.codes',
		token: async () => 'fixture',
	}
	await runPreview({ ...input, args: ['seed', id, 'setup'], dryRun: true })
	await runPreview({
		...input,
		args: ['job', id, 'test-job'],
		noWait: true,
		bodyPath,
	})
	assert.deepEqual(requests[0], {
		surface: 'invoke',
		name: 'setup',
		dryRun: true,
	})
	assert.equal(requests[1]?.surface, 'job')
	assert.equal(requests[1]?.name, 'test-job')
	assert.equal(requests[1]?.noWait, true)
	assert.match(String(requests[1]?.body), /import assert/)
})

test('preview logs follow prints runs and polls using the returned cursor', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const stop = new Error('stop polling')
	const cursors: Array<string | null> = []
	const run = { sequence: 12, logs: [{ level: 'log', message: 'preview' }] }
	const lines: Array<string> = []
	t.mock.method(globalThis, 'fetch', async (url: URL) => {
		assert.equal(url.pathname, `/v1/package-previews/${id}/logs`)
		cursors.push(url.searchParams.get('after'))
		if (cursors.length > 1) throw stop
		return Response.json({ runs: [run], next_after: 12 })
	})
	await assert.rejects(
		runPreview({
			args: ['logs', id],
			follow: true,
			write: (line) => lines.push(line),
			apiUrl: 'https://api.kody.codes',
			token: async () => 'fixture',
		}),
		/stop polling/,
	)
	assert.deepEqual(cursors, [null, '12'])
	assert.deepEqual(lines, [`${JSON.stringify(run)}\n`])
})

test('preview logs follow reads every page when runs arrive after an empty poll', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const cursors: Array<string | null> = []
	const runs = Array.from({ length: 12 }, (_, i) => ({ sequence: i + 1 }))
	const lines: Array<string> = []
	t.mock.method(globalThis, 'fetch', async (url: URL) => {
		const after = url.searchParams.get('after')
		cursors.push(after)
		if (cursors.length === 1) return Response.json({ runs: [], next_after: 0 })
		if (cursors.length > 3) throw new Error('stop polling')
		const page =
			after === null
				? runs.slice(-8)
				: runs.slice(Number(after), Number(after) + 8)
		return Response.json({ runs: page, next_after: page.at(-1)?.sequence })
	})
	await assert.rejects(
		runPreview({
			args: ['logs', id],
			follow: true,
			write: (line) => lines.push(line),
			apiUrl: 'https://api.kody.codes',
			token: async () => 'fixture',
		}),
		/stop polling/,
	)
	assert.deepEqual(cursors, [null, '0', '8', '12'])
	assert.deepEqual(
		lines,
		runs.map((run) => `${JSON.stringify(run)}\n`),
	)
})

test('preview refuses an invalid target before resolving credentials', async () => {
	await assert.rejects(
		runPreview({
			args: ['create', 'package-id'],
			target: 'unknown',
			apiUrl: 'https://api.kody.codes',
			token: () => {
				throw new Error('Unexpected credential lookup')
			},
		}),
		/Preview target must be mock or prod/,
	)
})

test('preview review posts a decision for exactly the supplied prod revision', async (t) => {
	const id = 'a'.repeat(32)
	const sourceCommit = 'b'.repeat(40)
	const artifactDigest = 'c'.repeat(64)
	const requests: Array<unknown> = []
	t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		assert.equal(url.pathname, `/v1/package-previews/${id}/approval`)
		assert.equal(init.method, 'POST')
		requests.push(JSON.parse(String(init.body)))
		return Response.json({})
	})
	for (const decision of ['approve', 'reject']) {
		await runPreview({
			args: [decision, id, sourceCommit, artifactDigest],
			apiUrl: 'https://api.kody.codes',
			token: async () => 'fixture',
		})
	}
	assert.deepEqual(
		requests,
		['approve', 'reject'].map((decision) => ({
			target: 'prod',
			sourceCommit,
			artifactDigest,
			decision,
		})),
	)
})

test('preview lists and revokes against the selected API and organization', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const calls: Array<[string, string | undefined, string | undefined | null]> =
		[]
	t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
		calls.push([
			url.href,
			init.method,
			new Headers(init.headers).get('authorization'),
		])
		return Response.json({ ok: true })
	})
	const input = {
		apiUrl: 'https://api.kody.codes',
		org: 'demo',
		token: async () => 'fixture',
	}
	assert.deepEqual(await runPreview({ ...input, args: ['list'] }), { ok: true })
	assert.deepEqual(
		await runPreview({ ...input, args: ['delete', id], yes: true }),
		{
			ok: true,
		},
	)
	assert.deepEqual(calls, [
		[
			'https://api.kody.codes/v1/package-previews?org=demo',
			'GET',
			'Bearer fixture',
		],
		[
			`https://api.kody.codes/v1/package-previews/${id}?org=demo`,
			'DELETE',
			'Bearer fixture',
		],
	])
})

test('preview delete without confirmation never looks up credentials', async () => {
	const id = '1234567890abcdef1234567890abcdef'
	const input = {
		args: ['delete', id],
		apiUrl: 'https://api.kody.codes',
		token: () => {
			throw new Error('Unexpected credential lookup')
		},
	}
	await assert.rejects(runPreview(input), /Use --yes/)
	assert.deepEqual(
		await runPreview({
			...input,
			confirm: async (question, defaultYes) => {
				assert.match(question, new RegExp(id))
				assert.equal(defaultYes, false)
				return false
			},
		}),
		{ id, revoked: false },
	)
})

test('preview storage inspection sends an encoded bucket and cursor to its preview', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const bucket = `preview:${id}:package%3Afixture`
	const fetch = t.mock.method(
		globalThis,
		'fetch',
		async (url: URL, init: RequestInit) => {
			assert.equal(url.pathname, `/v1/package-previews/${id}/storage`)
			assert.equal(url.searchParams.get('bucket'), bucket)
			assert.equal(url.searchParams.get('after'), 'one + two')
			assert.equal(init.method, 'GET')
			return Response.json({ entries: [] })
		},
	)
	assert.deepEqual(
		await runPreview({
			args: ['storage', id, 'inspect', bucket, 'one + two'],
			apiUrl: 'https://api.kody.codes',
			token: async () => 'fixture',
		}),
		{ entries: [] },
	)
	assert.equal(fetch.mock.callCount(), 1)
})

test('preview update cannot reset storage without explicit confirmation', async () => {
	const id = '1234567890abcdef1234567890abcdef'
	const input = {
		args: ['update', id],
		resetStorage: true,
		apiUrl: 'https://api.kody.codes',
		token: () => {
			throw new Error('Unexpected credential lookup')
		},
	}
	await assert.rejects(runPreview(input), /Use --yes/)
	assert.deepEqual(
		await runPreview({
			...input,
			confirm: async (question, defaultYes) => {
				assert.match(question, /Reset storage/)
				assert.equal(defaultYes, false)
				return false
			},
		}),
		{ id, updated: false },
	)
})

test('preview fetch submits the method, preview path, and raw body file', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const fetch = t.mock.method(
		globalThis,
		'fetch',
		async (url: URL, init: RequestInit) => {
			assert.equal(url.pathname, `/v1/package-previews/${id}/fetch`)
			assert.equal(init.method, 'POST')
			assert.match(JSON.parse(init.body as string).body, /^import assert/)
			assert.equal(JSON.parse(init.body as string).headers, undefined)
			assert.deepEqual(JSON.parse(init.body as string).path, '/example?param=1')
			assert.deepEqual(JSON.parse(init.body as string).method, 'PATCH')
			return Response.json({ status: 204 })
		},
	)
	assert.deepEqual(
		await runPreview({
			args: ['fetch', id, '/example?param=1'],
			apiUrl: 'https://api.kody.codes',
			method: 'patch',
			bodyPath: fileURLToPath(import.meta.url),
			token: async () => 'fixture',
		}),
		{ status: 204 },
	)
	assert.equal(fetch.mock.callCount(), 1)
})

test('preview fetch labels JSON bodies without changing the file contents', async (t) => {
	const id = '1234567890abcdef1234567890abcdef'
	const bodyFile = new URL('../package.json', import.meta.url)
	const source = await readFile(bodyFile, 'utf8')
	const fetch = t.mock.method(
		globalThis,
		'fetch',
		async (_url: URL, init: RequestInit) => {
			assert.equal(JSON.parse(init.body as string).body, source)
			assert.deepEqual(JSON.parse(init.body as string).headers, {
				'content-type': 'application/json',
			})
			return Response.json({ status: 204 })
		},
	)
	await runPreview({
		args: ['fetch', id, '/example'],
		apiUrl: 'https://api.kody.codes',
		method: 'post',
		bodyPath: fileURLToPath(bodyFile),
		token: async () => 'fixture',
	})
	assert.equal(fetch.mock.callCount(), 1)
})
