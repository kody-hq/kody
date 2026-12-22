import { kody, credential } from 'kody:runtime'
import * as settings from './settings.ts'
import { forward, type Notice } from './forward.ts'

// Subscription only. The URL credential fixes the destination independently
// of all room input. Never let messages select an endpoint or a tool.
// oxlint-disable-next-line import/no-default-export
export default async function onContext(params?: Record<string, unknown>) {
	if (!params) throw new Error('Missing Chat notice.')
	// contextEvent checks the routing fields, then re-reads the original.
	const notice = params as Notice
	let agent: Awaited<ReturnType<typeof credential>> | undefined
	return forward(kody, settings, notice, async (key, body) => {
		agent ??= await credential('agent')
		if (!agent.fetch) throw new Error('Bind agent to a URL credential.')
		const response = await agent.fetch('', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'idempotency-key': key,
				'x-kody-secret-resolution': 'headers-only',
			},
			body: JSON.stringify(body),
		})
		if (!response.ok)
			throw new Error('Agent inbox returned HTTP ' + response.status + '.')
	})
}
