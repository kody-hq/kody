import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { runCli } from '../src/cli.js'
import { readRateLimit } from '../src/rate-limit.js'

const edgeDetails = {
	limit: 600,
	scope: 'ip',
	window_seconds: 60,
	retry_after_seconds: 60,
	policy: 'ip;q=600;w=60',
}

const rateLimit = {
	retry_after_seconds: 60,
	scope: 'ip',
	limit: 600,
	window_seconds: 60,
}

function read(input: {
	status?: number
	retryAfter?: string
	details?: unknown
}) {
	return readRateLimit(
		{
			status: input.status ?? 429,
			headers: new Headers(
				input.retryAfter ? { 'Retry-After': input.retryAfter } : {},
			),
		},
		{ error: { code: 'rate_limited', details: input.details } },
	)
}

test('readRateLimit prefers Retry-After and falls back to the body details', () => {
	assert.deepEqual(read({ retryAfter: '12', details: edgeDetails }), {
		...rateLimit,
		retry_after_seconds: 12,
	})
	assert.deepEqual(read({ details: edgeDetails }), rateLimit)
	assert.deepEqual(
		read({ retryAfter: 'soon', details: edgeDetails }),
		rateLimit,
	)
	assert.deepEqual(read({ details: { retryAfterSeconds: 30, code: 'x' } }), {
		retry_after_seconds: 30,
	})
	assert.deepEqual(read({ retryAfter: '0' }), { retry_after_seconds: 0 })
})

test('readRateLimit is undefined without a 429 or anything to report', () => {
	assert.equal(read({ status: 503, retryAfter: '12' }), undefined)
	assert.equal(read({}), undefined)
	assert.equal(
		readRateLimit({ status: 429, headers: new Headers() }, null),
		undefined,
	)
})

test('--json rate-limit errors carry the retry interval and limit scope', async () => {
	const server = createServer((request, response) => {
		request.resume()
		response.writeHead(429, {
			'content-type': 'application/json',
			'retry-after': '60',
			'ratelimit-policy': edgeDetails.policy,
		})
		response.end(
			JSON.stringify({
				error: {
					code: 'rate_limited',
					message: 'Too many requests.',
					details: { ...edgeDetails, code: 'details_code' },
				},
			}),
		)
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const apiUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
	const run = async (args: Array<string>) => {
		let stdout = ''
		const exitCode = await runCli(
			[...args, '--json', '--token', 'test', '--api-url', apiUrl],
			{
				stdout: (text) => {
					stdout += text
				},
				stderr: () => {},
			},
		)
		assert.equal(exitCode, 1)
		return JSON.parse(stdout)
	}
	try {
		const search = await run(['search', 'foo'])
		const execute = await run([
			'execute',
			'--code',
			'export default async () => 1',
		])
		for (const error of [search, execute.structuredContent.error]) {
			assert.equal(error.code, 'rate_limited')
			assert.equal(error.status, 429)
			assert.deepEqual(
				{
					retry_after_seconds: error.retry_after_seconds,
					scope: error.scope,
					limit: error.limit,
					window_seconds: error.window_seconds,
				},
				rateLimit,
			)
		}
	} finally {
		server.closeAllConnections()
		server.close()
	}
})
