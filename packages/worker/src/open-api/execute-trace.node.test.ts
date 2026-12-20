import { channel } from 'node:diagnostics_channel'
import { expect, test } from 'vitest'
import { createOpenApiTestHarness } from '#worker/test-support/open-api-http.ts'
import { workloadChannelName } from '#worker/usage/workload-trace.ts'

test('trace only matched execute operations, including early returns and failed parsing', async () => {
	const api = await createOpenApiTestHarness()
	const token = await api.mint(['org:execute'])
	const entries: Array<unknown> = []
	const record = (message: unknown) => entries.push(message)
	const markers = channel(workloadChannelName)
	markers.subscribe(record)
	try {
		await api.call('GET', '/v1/execute', { token })
		await api.call('POST', '/v1/execute/extra', { token })
		expect(entries).toEqual([])
		const path = '/v1//execute/?q=fixture-path'
		const invalid = '{"code":"fixture-☀"'
		expect((await api.call('POST', path, { body: invalid })).status).toBe(401)
		expect(entries[0]).toMatchObject({
			workload: 'api_execute',
			workspaceId: null,
			resourceOwnerId: null,
		})
		expect(entries.at(-1)).toMatchObject({
			executeProgress: {
				executePhase: 'access',
				executeResponseMs: expect.any(Number),
			},
		})
		expect(
			(await api.call('POST', path, { token, body: invalid })).status,
		).toBe(400)
		expect(entries.at(-1)).toMatchObject({
			executeProgress: {
				executePhase: 'parse',
				requestBytes: new TextEncoder().encode(invalid).length,
				executeActiveStart: 1,
				executeResponseMs: expect.any(Number),
			},
		})
		const response = await api.call('POST', path, {
			token,
			body: { params: { value: 'fixture-params' } },
		})
		expect(response).toMatchObject({ status: 200, body: { isError: true } })
		expect(entries.at(-1)).toMatchObject({
			executeProgress: {
				executeActiveStart: 1,
				executeReply: 'error',
				executeSerializeMs: expect.any(Number),
				executeResponseMs: expect.any(Number),
			},
		})
		expect(JSON.stringify(entries)).not.toContain('fixture-')
		expect(JSON.stringify(entries)).not.toContain(token)
	} finally {
		markers.unsubscribe(record)
	}
})
