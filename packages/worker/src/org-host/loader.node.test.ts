import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { JsonAuthFailureRule } from '../integrations/auth-failure-detection-match.ts'
import { OrgHostError } from './error.ts'
import { proxyOrgHost } from './loader.ts'

function createLoader() {
	const identities = new Map<string, string>()
	const redact = vi.fn(
		(_orgId: string, response: Response, _values: Array<string>) => ({
			response,
			url: response.url,
			redirected: response.redirected,
		}),
	)
	const get = vi.fn((id: string, factory: () => WorkerLoaderWorkerCode) => {
		if (!identities.has(id)) {
			const code = factory()
			expect(code.tails).toBeUndefined()
			expect(code.globalOutbound).toBeNull()
			expect(Object.keys(code.env ?? {})).toEqual(['orgId'])
			identities.set(id, code.env.orgId as string)
		}
		return {
			getEntrypoint: () => ({
				identity: () => identities.get(id),
				inspectBatchQueries: (_orgId: string, queries: Array<string | null>) =>
					queries.map((query) => (query === null ? 'invalid' : null)),
				inspectWorkflowParams: (orgId: string, params: object) => {
					expect(identities.get(id)).toBe(orgId)
					return {
						bytes: JSON.stringify(params).length,
						needsNormalization: false,
					}
				},
				selectMcpTool: () => null,
				inspectJsonAuthFailure: (
					_orgId: string,
					response: Response,
					rule: JsonAuthFailureRule,
				) => ({
					response,
					authFailure: rule.values?.includes('private-auth-rule') ?? false,
				}),
				redact,
				serialize: () => null,
			}),
		}
	})
	return { loader: { get } as unknown as WorkerLoader, get, identities, redact }
}

function captureAnalytics() {
	const writeDataPoint = vi.fn<AnalyticsEngineDataset['writeDataPoint']>()
	const expectPoints = (
		expected: ReadonlyArray<readonly [string, string, string]>,
	) => {
		expect(writeDataPoint.mock.calls.map(([point]) => point?.blobs)).toEqual(
			expected.map((fields) => ['org_host', ...fields]),
		)
		for (const [point] of writeDataPoint.mock.calls) {
			expect(point?.indexes).toEqual([point?.blobs?.[1]])
			expect(point?.doubles).toEqual([1, expect.any(Number)])
			expect(point?.doubles?.[1]).toBeGreaterThanOrEqual(0)
		}
	}
	return { analytics: { writeDataPoint }, writeDataPoint, expectPoints }
}

beforeEach(() => vi.stubGlobal('__KODY_ORG_HOST_SOURCE__', 'fixture'))
afterEach(() => vi.unstubAllGlobals())

test('attributes RPC results without recording any request or response data', async () => {
	const { loader } = createLoader()
	const { analytics, expectPoints, writeDataPoint } = captureAnalytics()
	const sensitive = {
		orgId: 'private-org',
		userId: 'private-user',
		packageId: 'private-package',
		secret: 'private-credential',
		url: 'https://private.example/path',
		sql: 'select * from private_table',
		body: 'private-response',
		authRule: 'private-auth-rule',
	}
	const host = (await proxyOrgHost(loader, sensitive.orgId, analytics))!
	const response = Object.defineProperty(new Response(sensitive.body), 'url', {
		value: sensitive.url,
	})
	expect(await host.inspectBatchQueries([sensitive.sql, null])).toEqual([
		null,
		'invalid',
	])
	expect(await host.inspectBatchQueries([])).toEqual([])
	await host.inspectWorkflowParams(sensitive)
	expect(await host.selectMcpTool([], sensitive.packageId, 'tool')).toBeNull()
	expect(
		(
			await host.inspectJsonAuthFailure(response, {
				field: 'error',
				values: [sensitive.authRule],
			})
		).authFailure,
	).toBe(true)
	const redactionInput = new Response(sensitive.body)
	const redacted = await host.redact(redactionInput, [sensitive.secret])
	expect(redacted.status).toBe(200)
	expect(await redacted.text()).toBe(sensitive.body)
	expect(await host.serialize(response)).toBeNull()

	expectPoints([
		['identity', 'ok', 'none'],
		['inspectBatchQueries', 'expected_control_flow', 'validation'],
		['inspectBatchQueries', 'ok', 'none'],
		['inspectWorkflowParams', 'ok', 'none'],
		['selectMcpTool', 'user_error', 'not_found'],
		['inspectJsonAuthFailure', 'expected_control_flow', 'auth_failure'],
		['redact', 'ok', 'none'],
		['serialize', 'expected_control_flow', 'body_too_large'],
	])
	const payload = JSON.stringify(writeDataPoint.mock.calls)
	for (const value of Object.values(sensitive))
		expect(payload).not.toContain(value)
})

test('sanitizes Loader, RPC and identity failures without leaking private data or crossing orgs', async () => {
	const { loader, get, identities, redact } = createLoader()
	const { analytics, expectPoints } = captureAnalytics()
	const nestedCause = new Error('NESTED_CAUSE_CANARY')
	const error = new Error('Private exception data', { cause: nestedCause })
	get.mockImplementationOnce(() => {
		throw error
	})
	const loaderErr = await proxyOrgHost(loader, 'org-a', analytics)!.catch(
		(e) => e,
	)
	expect(loaderErr).toBeInstanceOf(OrgHostError)
	expect(loaderErr).toMatchObject({
		stage: 'identity',
		kind: 'loader_error',
		message: 'Org host identity failed (loader_error).',
	})
	expect(loaderErr.cause).toBeUndefined()
	expect(String(loaderErr)).not.toContain('Private exception data')
	expect(String(loaderErr)).not.toContain('NESTED_CAUSE_CANARY')

	const host = (await proxyOrgHost(loader, 'org-a', analytics))!
	redact.mockImplementationOnce(() => {
		throw error
	})
	const redactErr = await host.redact(new Response(), []).catch((e) => e)
	expect(redactErr).toBeInstanceOf(OrgHostError)
	expect(redactErr).toMatchObject({
		stage: 'redact',
		kind: 'rpc_error',
		message: 'Org host redact failed (rpc_error).',
	})
	expect(redactErr.cause).toBeUndefined()

	identities.set(get.mock.calls[1]![0], 'wrong-org')
	const transfer = async () => {
		const verifiedHost = (await proxyOrgHost(loader, 'org-a', analytics))!
		return verifiedHost.redact(new Response('must not transfer'), ['private'])
	}
	await expect(transfer()).rejects.toMatchObject({
		name: 'OrgHostError',
		stage: 'identity',
		kind: 'identity_mismatch',
		message: 'Org host identity mismatch.',
	})
	expect(redact).toHaveBeenCalledOnce()
	expectPoints([
		['identity', 'infra_error', 'loader_error'],
		['identity', 'ok', 'none'],
		['redact', 'infra_error', 'rpc_error'],
		['identity', 'infra_error', 'identity_mismatch'],
	])
})

test('sanitizes non-Error throws and stream errors even when analytics is absent or throwing', async () => {
	const { loader, redact } = createLoader()
	const throwingAnalytics: AnalyticsEngineDataset = {
		writeDataPoint: () => {
			throw new Error('ANALYTICS_INTERNAL_CANARY')
		},
	}
	for (const analytics of [undefined, throwingAnalytics]) {
		const host = (await proxyOrgHost(loader, 'org-a', analytics))!
		redact.mockImplementationOnce(() => {
			throw 'RAW_STRING_THROW_CANARY'
		})
		const stringErr = await host.redact(new Response('ok'), []).catch((e) => e)
		expect(stringErr).toBeInstanceOf(OrgHostError)
		expect(stringErr).toMatchObject({ stage: 'redact', kind: 'rpc_error' })
		expect(JSON.stringify(stringErr)).not.toContain('RAW_STRING_THROW_CANARY')
		expect(stringErr.message).not.toContain('ANALYTICS_INTERNAL_CANARY')

		redact.mockImplementationOnce(() => {
			throw { detail: 'NON_ERROR_OBJECT_CANARY' }
		})
		const objErr = await host.redact(new Response('ok'), []).catch((e) => e)
		expect(objErr).toBeInstanceOf(OrgHostError)
		expect(objErr).toMatchObject({ stage: 'redact', kind: 'rpc_error' })
		expect(objErr.cause).toBeUndefined()

		// Stream read failure after RPC returns must also be sanitized.
		const failingBody = new ReadableStream<Uint8Array>({
			pull(controller) {
				controller.error(
					new Error('POST_RPC_STREAM_CANARY', {
						cause: new Error('POST_RPC_STREAM_CAUSE_CANARY'),
					}),
				)
			},
		})
		const responseWithFailingStream = await host.redact(
			new Response(failingBody),
			[],
		)
		const streamErr = await responseWithFailingStream.text().catch((e) => e)
		expect(streamErr).toBeInstanceOf(OrgHostError)
		expect(streamErr).toMatchObject({ stage: 'redact', kind: 'rpc_error' })
		expect(streamErr.cause).toBeUndefined()
		expect(String(streamErr)).not.toContain('POST_RPC_STREAM_CANARY')
		expect(String(streamErr)).not.toContain('POST_RPC_STREAM_CAUSE_CANARY')
	}
})

test('records a late body failure separately from the completed RPC', async () => {
	const { loader } = createLoader()
	const { analytics, writeDataPoint } = captureAnalytics()
	const host = (await proxyOrgHost(loader, 'org-a', analytics))!
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			controller.error(new Error('synthetic disconnect'))
		},
	})
	const response = await host.redact(new Response(stream), [])
	await expect(response.text()).rejects.toBeInstanceOf(OrgHostError)
	expect(writeDataPoint.mock.calls.map(([point]) => point?.blobs)).toEqual([
		['org_host', 'identity', 'ok', 'none'],
		['org_host', 'redact', 'ok', 'none'],
		['org_host_body', 'redact', 'infra_error', 'stream_error'],
	])
})

test('cancelling while a response read is pending does not report an RPC failure', async () => {
	const { loader } = createLoader()
	const { analytics, expectPoints } = captureAnalytics()
	const host = (await proxyOrgHost(loader, 'org-a', analytics))!
	const cancel = vi.fn()
	const response = await host.redact(
		new Response(new ReadableStream<Uint8Array>({ cancel })),
		[],
	)
	const reader = response.body!.getReader()
	const pending = reader.read()
	await reader.cancel()
	await expect(pending).resolves.toMatchObject({ done: true })
	expect(cancel).toHaveBeenCalledOnce()
	expectPoints([
		['identity', 'ok', 'none'],
		['redact', 'ok', 'none'],
	])
})

test('is optional and ignores analytics write failures', async () => {
	const { loader } = createLoader()
	for (const analytics of [
		undefined,
		{
			writeDataPoint: () => {
				throw new Error('analytics unavailable')
			},
		},
	]) {
		const host = (await proxyOrgHost(loader, 'org-a', analytics))!
		expect(await host.inspectBatchQueries([])).toEqual([])
	}
	vi.unstubAllGlobals()
	expect(proxyOrgHost(loader, 'org-a')).toBeUndefined()
})

test('keeps telemetry and worker ownership separate during interleaved sync bursts', async () => {
	const { loader, identities } = createLoader()
	let points = 0
	const analytics: AnalyticsEngineDataset = {
		writeDataPoint(point) {
			expect(point?.indexes).toEqual([point?.blobs?.[1]])
			expect(point?.blobs).toEqual([
				'org_host',
				point?.indexes?.[0],
				'ok',
				'none',
			])
			points++
		},
	}
	const sync = async (orgId: string) => {
		const host = (await proxyOrgHost(loader, orgId, analytics))!
		expect(host.orgId).toBe(orgId)
		await host.inspectWorkflowParams({ sync: true })
	}
	for (let i = 0; i < 5; i++)
		await Promise.all([
			...Array.from({ length: 40 }, () => sync('busy-org')),
			sync('quiet-org'),
			...Array.from({ length: 20 }, () => sync('another-org')),
		])
	expect([...identities.values()].sort()).toEqual([
		'another-org',
		'busy-org',
		'quiet-org',
	])
	expect(points).toBe(610)
})
