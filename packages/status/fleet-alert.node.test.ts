import { expect, test, vi } from 'vitest'
import {
	deliverFleetAlert,
	handleDeployAlert,
	observeFleet,
	probeFleetCanaries,
	sendFleetDiscord,
} from './fleet-alert.ts'

const origins = {
	primaryOrigin: 'https://origin.example.com',
	platformOrigin: 'https://platform.example.com',
	runtimeOrigin: 'https://runtime.example.com',
}

test.each([
	['healthy', 'a', true, true],
	['mixed', 'b', true, true],
	['legacy', 'b', false, true],
	['unavailable', 'a', true, false],
] as const)(
	'synthetic recognizes a %s Worker tuple',
	async (expected, runtimeSha, versions, available) => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				Response.json({
					ok: true,
					commitSha: 'a'.repeat(40),
					versionId: versions ? 'origin' : undefined,
				}),
			)
			.mockResolvedValueOnce(
				Response.json({
					status: 'ok',
					commitSha: 'a'.repeat(40),
					versionId: versions ? 'platform' : undefined,
				}),
			)
			.mockResolvedValueOnce(
				Response.json(
					{
						status: 'ok',
						commitSha: runtimeSha.repeat(40),
						versionId: versions ? 'runtime' : undefined,
					},
					{ status: available ? 200 : 500 },
				),
			)
		expect(await observeFleet({ ...origins, fetcher })).toBe(expected)
		expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
			'https://origin.example.com/health?format=json',
			'https://platform.example.com/__platform/health',
			'https://runtime.example.com/__runtime/health',
		])
	},
)

test('status canaries use separate scoped tokens and validate both response bodies', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(
			Response.json({
				isError: false,
				structuredContent: { result: 'kody-fleet-canary-ok' },
			}),
		)
		.mockResolvedValueOnce(Response.json({ unexpected: [] }))
	const input = {
		executeToken: 'execute',
		cliToken: 'cli',
		packageImport: 'kody:@test/probe',
	}
	expect(await probeFleetCanaries(input, fetcher)).toEqual(['scoped API token'])
	const [[executeUrl, executeInit], [cliUrl, cliInit]] = fetcher.mock.calls
	expect(String(executeUrl)).toBe('https://api.kody.codes/v1/execute')
	expect(executeInit).toMatchObject({
		method: 'POST',
		headers: { Authorization: 'Bearer execute' },
	})
	expect(JSON.parse(String(executeInit?.body)).code).toContain(
		'from "kody:@test/probe"',
	)
	expect(String(cliUrl)).toBe('https://api.kody.codes/v1/integrations')
	expect(cliInit).toMatchObject({
		method: 'GET',
		headers: { Authorization: 'Bearer cli' },
	})
})

test('retries only the notification channel that failed', async () => {
	const delivered = new Set<string>()
	const discord = vi.fn().mockResolvedValue(true)
	const email = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
	const input = {
		delivered: (channel: string) => delivered.has(channel),
		remember: (channel: string) => {
			delivered.add(channel)
		},
		channels: { discord, email },
	}
	expect(await deliverFleetAlert(input)).toBe(false)
	expect(await deliverFleetAlert(input)).toBe(true)
	expect(await deliverFleetAlert(input)).toBe(true)
	expect(discord).toHaveBeenCalledTimes(1)
	expect(email).toHaveBeenCalledTimes(2)
})

test('deploy alerts require the secret and an exact structured workflow event', async () => {
	const event = { run: '321', attempt: 3, outcome: 'cancelled' }
	const send = vi.fn().mockResolvedValue(true)
	const request = (token: string, body: unknown = event) =>
		new Request('https://status.example.com/__maintenance/deploy-alert', {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}` },
			body: JSON.stringify(body),
		})
	expect(
		(await handleDeployAlert(request('wrong'), 'secret', send)).status,
	).toBe(401)
	expect(
		(
			await handleDeployAlert(
				request('secret', { ...event, run: 'invalid' }),
				'secret',
				send,
			)
		).status,
	).toBe(400)
	expect(
		(await handleDeployAlert(request('secret'), 'secret', send)).status,
	).toBe(204)
	expect(send).toHaveBeenCalledExactlyOnceWith(event)
})

test('Discord delivery disables mentions and refuses other destinations', async () => {
	const fetcher = vi
		.fn<typeof fetch>()
		.mockResolvedValue(new Response(null, { status: 204 }))
	expect(
		await sendFleetDiscord(
			'https://example.com/api/webhooks/123/test',
			'alert',
			fetcher,
		),
	).toBe(false)
	expect(
		await sendFleetDiscord(
			'https://discord.com/api/webhooks/123/test',
			'alert',
			fetcher,
		),
	).toBe(true)
	expect(fetcher).toHaveBeenCalledTimes(1)
	expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
		content: 'alert',
		allowed_mentions: { parse: [] },
	})
})
