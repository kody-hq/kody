import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { mock, test } from 'node:test'
import { gzipSync } from 'node:zlib'
import {
	cachedWorkerdPath,
	downloadVerifiedGzip,
	ensureWorkerdBinary,
	userCacheDir,
	WorkerdDownloadNetworkError,
	WorkerdDownloadStalledError,
	workerdAssetUrl,
	workerdTargetFor,
	workerdVersion,
} from '../src/workerd-binary.js'

function serve(body: Buffer) {
	const urls: Array<string> = []
	const fetchFn = (async (input: Parameters<typeof fetch>[0]) => {
		urls.push(String(input))
		return new Response(new Uint8Array(body))
	}) as typeof fetch
	return { fetchFn, urls }
}

test('workerdTargetFor covers Linux, macOS, and Windows on x64/arm64', () => {
	assert.equal(workerdTargetFor('linux', 'x64'), 'linux-64')
	assert.equal(workerdTargetFor('linux', 'arm64'), 'linux-arm64')
	assert.equal(workerdTargetFor('darwin', 'x64'), 'darwin-64')
	assert.equal(workerdTargetFor('darwin', 'arm64'), 'darwin-arm64')
	assert.equal(workerdTargetFor('win32', 'x64'), 'windows-64')
	assert.equal(workerdTargetFor('win32', 'arm64'), 'windows-64')
	assert.throws(
		() => workerdTargetFor('linux', 'ia32'),
		/supports Linux, macOS, and Windows/,
	)
	assert.throws(
		() => workerdTargetFor('freebsd', 'x64'),
		/supports Linux, macOS, and Windows/,
	)
})

test('cachedWorkerdPath names the Windows binary workerd.exe', () => {
	assert.equal(
		cachedWorkerdPath('cache', 'windows-64'),
		join('cache', 'workerd', `${workerdVersion}-windows-64`, 'workerd.exe'),
	)
	assert.equal(
		cachedWorkerdPath('cache', 'linux-64'),
		join('cache', 'workerd', `${workerdVersion}-linux-64`, 'workerd'),
	)
})

test('userCacheDir honors KODY_CACHE_DIR, XDG_CACHE_HOME, and macOS Caches', () => {
	assert.equal(
		userCacheDir({ KODY_CACHE_DIR: '/x/kody' }, 'linux', '/home/u'),
		'/x/kody',
	)
	assert.equal(
		userCacheDir({ XDG_CACHE_HOME: '/xdg' }, 'linux', '/home/u'),
		join('/xdg', 'kody'),
	)
	assert.equal(
		userCacheDir({}, 'linux', '/home/u'),
		join('/home/u', '.cache', 'kody'),
	)
	assert.equal(
		userCacheDir({}, 'darwin', '/Users/u'),
		join('/Users/u', 'Library', 'Caches', 'kody'),
	)
	assert.equal(
		userCacheDir(
			{ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
			'win32',
			'C:\\Users\\u',
		),
		join('C:\\Users\\u\\AppData\\Local', 'kody', 'cache'),
	)
	assert.equal(
		userCacheDir({}, 'win32', 'C:\\Users\\u'),
		join('C:\\Users\\u', 'AppData', 'Local', 'kody', 'cache'),
	)
})

test('ensureWorkerdBinary prefers KODY_WORKERD_PATH without downloading', async () => {
	const { fetchFn, urls } = serve(Buffer.from('unused'))
	const path = await ensureWorkerdBinary({
		env: { KODY_WORKERD_PATH: '/opt/workerd' },
		fetchFn,
	})
	assert.equal(path, '/opt/workerd')
	assert.equal(urls.length, 0)
})

test('ensureWorkerdBinary does not attempt a download offline', async (t) => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-workerd-offline-'))
	const { fetchFn, urls } = serve(Buffer.from('unused'))
	t.after(() => rmSync(cacheDir, { recursive: true, force: true }))
	const options = {
		env: {},
		cacheDir,
		target: 'linux-64' as const,
		offline: true,
		fetchFn,
	}
	await assert.rejects(
		ensureWorkerdBinary(options),
		/cannot be downloaded offline/,
	)
	const cached = cachedWorkerdPath(cacheDir, options.target)
	mkdirSync(dirname(cached), { recursive: true })
	writeFileSync(cached, '')
	assert.equal(await ensureWorkerdBinary(options), cached)
	assert.equal(urls.length, 0)
})

test('ensureWorkerdBinary refuses a download whose digest does not match the pin', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-workerd-'))
	const { fetchFn, urls } = serve(
		gzipSync(Buffer.from('#!/bin/sh\necho tampered\n')),
	)
	await assert.rejects(
		() =>
			ensureWorkerdBinary({ env: {}, cacheDir, target: 'linux-64', fetchFn }),
		/failed verification/,
	)
	assert.deepEqual(urls, [workerdAssetUrl('linux-64')])
	const binaryPath = cachedWorkerdPath(cacheDir, 'linux-64')
	assert.equal(existsSync(binaryPath), false)
	assert.deepEqual(readdirSync(dirname(binaryPath)), [])
})

test('downloadVerifiedGzip writes an executable binary when the digest matches', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-workerd-'))
	const binary = Buffer.from('#!/bin/sh\necho workerd\n')
	const gz = gzipSync(binary)
	const destination = join(cacheDir, 'nested', 'workerd')
	await downloadVerifiedGzip({
		url: 'https://example.test/workerd.gz',
		sha256: createHash('sha256').update(gz).digest('hex'),
		destination,
		fetchFn: serve(gz).fetchFn,
	})
	assert.deepEqual(readFileSync(destination), binary)
	if (process.platform !== 'win32') {
		assert.equal(statSync(destination).mode & 0o111, 0o111)
	}
	assert.deepEqual(readdirSync(dirname(destination)), ['workerd'])
})

/** Sends `head` then stalls until the request is aborted; later calls get `body`. */
function serveStallingThen(head: Buffer, body: Buffer | null) {
	let calls = 0
	const fetchFn = (async (
		_input: Parameters<typeof fetch>[0],
		init?: RequestInit,
	) => {
		calls += 1
		if (calls > 1 && body) return new Response(new Uint8Array(body))
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(head))
				init?.signal?.addEventListener('abort', () =>
					controller.error(init.signal?.reason),
				)
			},
		})
		return new Response(stream)
	}) as typeof fetch
	return { fetchFn, calls: () => calls }
}

/**
 * Streams `body` in `parts` chunks, advancing mocked timers by `gapMs` before
 * each one. The stream is pull-based, so a gap only starts once the previous
 * chunk was read; waiting a macrotask lets it reach the hasher (and reset the
 * idle timer) first, so the result never depends on runner speed.
 */
function serveProgressing(body: Buffer, gapMs: number, parts: number) {
	const size = Math.ceil(body.length / parts)
	const fetchFn = (async () => {
		let offset = 0
		return new Response(
			new ReadableStream<Uint8Array>(
				{
					async pull(controller) {
						await new Promise((resolve) => setImmediate(resolve))
						mock.timers.tick(gapMs)
						if (offset >= body.length) {
							controller.close()
							return
						}
						controller.enqueue(
							new Uint8Array(body.subarray(offset, offset + size)),
						)
						offset += size
					},
				},
				{ highWaterMark: 0 },
			),
		)
	}) as typeof fetch
	return { fetchFn }
}

test('downloadVerifiedGzip keeps going past the idle timeout while bytes keep arriving', async () => {
	const binary = Buffer.from('#!/bin/sh\necho slow but steady\n')
	const gz = gzipSync(binary)
	const destination = join(mkdtempSync(join(tmpdir(), 'kody-wd-')), 'workerd')
	// Six 150ms gaps add up past the 200ms idle limit; no single gap reaches it.
	const { fetchFn } = serveProgressing(gz, 150, 6)
	mock.timers.enable({ apis: ['setTimeout'] })
	try {
		await downloadVerifiedGzip({
			url: 'https://example.com/workerd.gz',
			sha256: createHash('sha256').update(gz).digest('hex'),
			destination,
			fetchFn,
			idleTimeoutMs: 200,
		})
	} finally {
		mock.timers.reset()
	}
	assert.equal(readFileSync(destination, 'utf8'), binary.toString())
})

test('downloadVerifiedGzip aborts with a stall error when bytes stop arriving', async () => {
	const destination = join(mkdtempSync(join(tmpdir(), 'kody-wd-')), 'workerd')
	const server = serveStallingThen(Buffer.from('partial'), null)
	await assert.rejects(
		downloadVerifiedGzip({
			url: 'https://example.com/workerd.gz',
			sha256: 'unused',
			destination,
			fetchFn: server.fetchFn,
			idleTimeoutMs: 50,
		}),
		(error: unknown) =>
			error instanceof WorkerdDownloadStalledError &&
			/no bytes arrived from https:\/\/example\.com\/workerd\.gz/.test(
				error.message,
			),
	)
	assert.deepEqual(readdirSync(dirname(destination)), [])
})

test('ensureWorkerdBinary retries a stalled download', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wd-'))
	const server = serveStallingThen(
		Buffer.from('x'),
		gzipSync(Buffer.from('#!/bin/sh\necho retried\n')),
	)
	const downloads: Array<string> = []
	await assert.rejects(
		ensureWorkerdBinary({
			env: {},
			cacheDir,
			target: 'linux-64',
			fetchFn: server.fetchFn,
			idleTimeoutMs: 50,
			retryDelayMs: 0,
			onDownload: (url) => downloads.push(url),
		}),
		/failed verification/,
	)
	// A slow runner can also stall the retried body past the 50ms idle timeout
	// and retry once more, so only require that a retry happened.
	assert.ok(
		server.calls() >= 2,
		`expected a retry, got ${server.calls()} call(s)`,
	)
	assert.equal(downloads.length, server.calls())
})

test('ensureWorkerdBinary names the download step when every attempt stalls', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wd-'))
	const server = serveStallingThen(Buffer.from('x'), null)
	await assert.rejects(
		ensureWorkerdBinary({
			env: {},
			cacheDir,
			target: 'linux-64',
			fetchFn: server.fetchFn,
			idleTimeoutMs: 50,
			retryDelayMs: 0,
		}),
		/Downloading workerd for local execute failed 5 times: no bytes arrived/,
	)
	assert.equal(server.calls(), 5)
})

test('ensureWorkerdBinary retries resets, HTTP/2 stream errors, and 5xx', async () => {
	const failures: Array<() => Response> = [
		() => {
			throw Object.assign(new TypeError('fetch failed'), {
				cause: Object.assign(new Error('read ECONNRESET'), {
					code: 'ECONNRESET',
				}),
			})
		},
		() => {
			throw Object.assign(new TypeError('fetch failed'), {
				cause: Object.assign(new Error('Stream closed with error code'), {
					code: 'ERR_HTTP2_STREAM_ERROR',
				}),
			})
		},
		() => new Response('busy', { status: 503 }),
	]
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wd-'))
	let calls = 0
	const fetchFn = (async () => {
		calls += 1
		return failures[Math.min(calls, failures.length) - 1]!()
	}) as typeof fetch
	await assert.rejects(
		ensureWorkerdBinary({
			env: {},
			cacheDir,
			target: 'linux-64',
			fetchFn,
			retryDelayMs: 0,
		}),
		(error: unknown) =>
			error instanceof WorkerdDownloadNetworkError &&
			/failed 5 times: Could not download workerd .*HTTP 503/.test(
				error.message,
			),
	)
	assert.equal(calls, 5)

	let recovered = 0
	const recovering = (async () => {
		recovered += 1
		if (recovered === 1) return failures[0]!()
		return new Response(new Uint8Array(gzipSync(Buffer.from('tampered'))))
	}) as typeof fetch
	await assert.rejects(
		ensureWorkerdBinary({
			env: {},
			cacheDir,
			target: 'linux-64',
			fetchFn: recovering,
			retryDelayMs: 0,
		}),
		/failed verification/,
	)
	assert.equal(recovered, 2)
})

test('ensureWorkerdBinary retries a body that breaks off mid-download', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wd-'))
	let calls = 0
	const fetchFn = (async () => {
		calls += 1
		if (calls > 1) {
			return new Response(new Uint8Array(gzipSync(Buffer.from('tampered'))))
		}
		return new Response(
			new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new Uint8Array([0x1f, 0x8b]))
					setImmediate(() =>
						controller.error(
							Object.assign(new Error('read ECONNRESET'), {
								code: 'ECONNRESET',
							}),
						),
					)
				},
			}),
		)
	}) as typeof fetch
	await assert.rejects(
		ensureWorkerdBinary({
			env: {},
			cacheDir,
			target: 'linux-64',
			fetchFn,
			retryDelayMs: 0,
		}),
		/failed verification/,
	)
	assert.equal(calls, 2)
})

test('ensureWorkerdBinary retries a throttled 403 or 429 release download', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wd-'))
	const statuses = [403, 429]
	let calls = 0
	const fetchFn = (async () => {
		calls += 1
		const status = statuses[calls - 1]
		if (status) return new Response('throttled', { status })
		return new Response(new Uint8Array(gzipSync(Buffer.from('tampered'))))
	}) as typeof fetch
	await assert.rejects(
		ensureWorkerdBinary({
			env: {},
			cacheDir,
			target: 'linux-64',
			fetchFn,
			retryDelayMs: 0,
		}),
		/failed verification/,
	)
	assert.equal(calls, 3)
})

test('ensureWorkerdBinary does not retry a 404', async () => {
	const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wd-'))
	let calls = 0
	const fetchFn = (async () => {
		calls += 1
		return new Response('missing', { status: 404 })
	}) as typeof fetch
	await assert.rejects(
		ensureWorkerdBinary({
			env: {},
			cacheDir,
			target: 'linux-64',
			fetchFn,
			retryDelayMs: 0,
		}),
		/HTTP 404/,
	)
	assert.equal(calls, 1)
})

test(
	'ensureWorkerdBinary does not retry a local write failure',
	{
		skip:
			process.platform === 'win32' || process.getuid?.() === 0
				? 'needs POSIX directory permissions'
				: false,
	},
	async () => {
		const cacheDir = mkdtempSync(join(tmpdir(), 'kody-wd-'))
		const binaryPath = cachedWorkerdPath(cacheDir, 'linux-64')
		mkdirSync(dirname(binaryPath), { recursive: true })
		chmodSync(dirname(binaryPath), 0o500)
		const { fetchFn, urls } = serve(gzipSync(Buffer.from('#!/bin/sh\n')))
		await assert.rejects(
			ensureWorkerdBinary({
				env: {},
				cacheDir,
				target: 'linux-64',
				fetchFn,
				retryDelayMs: 0,
			}),
			(error: unknown) =>
				!(error instanceof WorkerdDownloadNetworkError) &&
				(error as { code?: string }).code === 'EACCES',
		)
		assert.equal(urls.length, 1)
		chmodSync(dirname(binaryPath), 0o700)
	},
)
