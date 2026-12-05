import { expect, test, vi } from 'vitest'
import { runFleetCanaries } from './worker-fleet-canaries.ts'

const input = {
	apiUrl: 'https://example.com',
	packageImport: 'kody:@canary/probe',
	executeToken: 'test-execute-token',
	cliToken: 'test-cli-token',
}

test('executes a real package import and separately verifies a scoped CLI response', async () => {
	const cli = vi
		.fn()
		.mockResolvedValueOnce({
			isError: false,
			structuredContent: { result: 'kody-fleet-canary-ok' },
		})
		.mockResolvedValueOnce({ integrations: [] })
	await runFleetCanaries(input, cli)
	expect(cli).toHaveBeenNthCalledWith(
		1,
		[
			'execute',
			'--context',
			'cloud',
			'--code',
			expect.stringContaining('from "kody:@canary/probe"'),
			'--api-url',
			input.apiUrl,
			'--json',
		],
		input.executeToken,
	)
	expect(cli).toHaveBeenNthCalledWith(
		2,
		['api', 'integrationList', '--api-url', input.apiUrl, '--json'],
		input.cliToken,
	)
})

test('rejects a successful CLI exit with an incorrect package result', async () => {
	const cli = vi.fn().mockResolvedValue({ isError: false })
	await expect(runFleetCanaries(input, cli)).rejects.toThrow(
		'execute canary failed',
	)
	expect(cli).toHaveBeenCalledTimes(1)
})

test('rejects an API error without logging returned data or credentials', async () => {
	const cli = vi
		.fn()
		.mockResolvedValueOnce({
			isError: false,
			structuredContent: { result: 'kody-fleet-canary-ok' },
		})
		.mockRejectedValueOnce(new Error('private response'))
	await expect(runFleetCanaries(input, cli)).rejects.toThrow(
		/^Fleet scoped API-token CLI canary failed\.$/,
	)
})
