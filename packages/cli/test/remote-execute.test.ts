import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
	formatExecuteCapabilityResult,
	resolveRemoteExecuteCode,
	runRemoteExecuteWithToken,
} from '../src/remote-execute.js'
import {
	isPublishedPackageInvokeSpecifier,
	parseExecuteInvokeSpecifier,
} from '../src/invoke-passthrough.js'

test('parseExecuteInvokeSpecifier normalizes @scope and hash exports', () => {
	assert.equal(
		parseExecuteInvokeSpecifier('kody:@scope/pkg/export'),
		'kody:@scope/pkg/export',
	)
	assert.equal(
		parseExecuteInvokeSpecifier('@scope/pkg#export'),
		'kody:@scope/pkg/export',
	)
	assert.throws(
		() => parseExecuteInvokeSpecifier('https://example.com/x'),
		/Unsupported/,
	)
})

test('isPublishedPackageInvokeSpecifier distinguishes local export keys', () => {
	assert.equal(
		isPublishedPackageInvokeSpecifier('kody:@scope/pkg/export'),
		true,
	)
	assert.equal(isPublishedPackageInvokeSpecifier('@scope/pkg#export'), true)
	assert.equal(isPublishedPackageInvokeSpecifier('@scope/pkg/export'), true)
	assert.equal(isPublishedPackageInvokeSpecifier('./greet'), false)
	assert.equal(isPublishedPackageInvokeSpecifier('.'), false)
	assert.equal(
		isPublishedPackageInvokeSpecifier('https://example.com/x'),
		false,
	)
})

test('resolveRemoteExecuteCode prefers invoke minting and rejects empty input', () => {
	assert.match(
		resolveRemoteExecuteCode({ invoke: '@scope/pkg#go' }),
		/kody:@scope\/pkg\/go/,
	)
	assert.equal(
		resolveRemoteExecuteCode({ code: 'export default () => 1' }),
		'export default () => 1',
	)
	assert.throws(() => resolveRemoteExecuteCode({}), /Provide --invoke, --code/)
	assert.throws(
		() => resolveRemoteExecuteCode({ code: 'a', invoke: 'kody:@x/y' }),
		/--invoke cannot be combined/,
	)
})

test('formatExecuteCapabilityResult maps ok/error envelopes', () => {
	const ok = formatExecuteCapabilityResult({
		ok: true,
		conversationId: 'c1',
		result: { hi: 1 },
		logs: [],
	})
	assert.equal(ok.isError, false)
	assert.match(ok.content[0]?.text ?? '', /"hi": 1/)
	const failed = formatExecuteCapabilityResult({
		ok: false,
		error: 'boom',
		logs: ['[error] boom'],
	})
	assert.equal(failed.isError, true)
	assert.equal(failed.content[0]?.text, 'Error: boom')
})

test('formatExecuteCapabilityResult keeps ranOn and names where it ran', () => {
	const ranOn = {
		kind: 'context',
		id: 'ec_box',
		name: 'build-box',
		yours: true,
		attempts: [{ target: 'ec_box', name: 'build-box', outcome: 'ran' }],
		fellBackToCloud: false,
	}
	const ran = formatExecuteCapabilityResult({
		ok: true,
		result: 1,
		logs: [],
		ranOn,
		executionContext: { id: 'ec_box', name: 'build-box' },
	})
	assert.deepEqual(
		(ran.structuredContent as Record<string, unknown>).ranOn,
		ranOn,
	)
	assert.deepEqual(
		(ran.structuredContent as Record<string, unknown>).executionContext,
		{
			id: 'ec_box',
			name: 'build-box',
		},
	)
	assert.equal(ran.content.at(-1)?.text, 'Ran on build-box (your machine).')
	const cloud = formatExecuteCapabilityResult({
		ok: false,
		error: 'boom',
		logs: [],
		ranOn: { kind: 'cloud', id: 'cloud', name: 'Kody cloud' },
	})
	assert.equal(cloud.content.at(-1)?.text, 'Ran on Kody cloud.')
	assert.ok(!JSON.stringify(ran.content).includes('ec_box'))
	const machine = formatExecuteCapabilityResult({
		ok: true,
		result: 1,
		logs: [],
		ranOn: { ...ranOn, workerUnits: 0 },
	})
	assert.equal(
		machine.content.at(-1)?.text,
		'Ran on build-box (your machine), 0 worker units.',
	)
	const charged = formatExecuteCapabilityResult({
		ok: true,
		result: 1,
		logs: [],
		ranOn: { kind: 'cloud', id: 'cloud', name: 'Kody cloud', workerUnits: 1 },
	})
	assert.equal(
		charged.content.at(-1)?.text,
		'Ran on Kody cloud, 1 worker unit.',
	)
})

test('runRemoteExecuteWithToken surfaces missing-token session 401 clearly', async () => {
	const fetchFn = (async () =>
		new Response(
			JSON.stringify({ error: { code: 'unauthorized', message: 'nope' } }),
			{
				status: 401,
				headers: { 'content-type': 'application/json' },
			},
		)) as typeof fetch
	await assert.rejects(
		() =>
			runRemoteExecuteWithToken({
				code: 'export default () => 1',
				token: 'kody_at_bad',
				apiUrl: 'https://api.kody.codes',
				fetchFn,
			}),
		/rejected the API token[\s\S]*cliCredentialBootstrap[\s\S]*never ask a human to paste a token[\s\S]*unset or replace that rejected value/,
	)
})

test('runRemoteExecuteWithToken preserves execute resource-limit advice from the server', async () => {
	const message =
		'The Kody API ran out of server memory or CPU time before it answered this request. Batch or paginate reads, or use https://kody.codes/docs/local-execute.'
	await assert.rejects(
		runRemoteExecuteWithToken({
			code: 'export default () => 1',
			apiUrl: 'https://api.kody.test',
			token: 'test-token',
			fetchFn: async () =>
				Response.json(
					{
						error: {
							code: 'internal_error',
							message,
							details: { reason: 'origin_resource_limit' },
						},
					},
					{ status: 503 },
				),
		}),
		{ message },
	)
})

test('runRemoteExecuteWithToken refuses to send the token over cleartext http', async () => {
	await assert.rejects(
		() =>
			runRemoteExecuteWithToken({
				code: 'export default () => 1',
				token: 'tok',
				apiUrl: 'http://api.example.com',
			}),
		/Refusing to send the API token|https/,
	)
})

test('runRemoteExecuteWithToken surfaces insufficient_scope on session', async () => {
	const fetchFn = (async () =>
		new Response(
			JSON.stringify({
				error: { code: 'insufficient_scope', message: 'need local-execute' },
			}),
			{ status: 403, headers: { 'content-type': 'application/json' } },
		)) as typeof fetch
	await assert.rejects(
		() =>
			runRemoteExecuteWithToken({
				code: 'export default () => 1',
				token: 'tok',
				apiUrl: 'https://api.kody.codes',
				fetchFn,
			}),
		/insufficient_scope[\s\S]*cliCredentialBootstrap[\s\S]*tokenCreate[\s\S]*local-execute/,
	)
})
