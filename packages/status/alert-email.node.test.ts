import { expect, test } from 'vitest'
import { sendAlertEmail } from './alert-email.ts'

test('sendAlertEmail defaults Reply-To to support@ when From is kody@ unless overridden', async () => {
	const payloads: Array<Record<string, unknown>> = []
	const fetcher: typeof fetch = async (_input, init) => {
		payloads.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
		return Response.json({ success: true })
	}

	const messages = [
		{ from: 'kody@kody.codes', subject: 'Incident', text: 'App is down' },
		{
			from: 'kody@kody.codes',
			subject: 'Override',
			text: 'Still down',
			replyTo: 'security@kody.codes',
		},
		{ from: 'status@example.com', subject: 'Other sender', text: 'Ok' },
	]
	for (const message of messages) {
		await sendAlertEmail(
			{
				accountId: 'account-123',
				apiToken: 'token-123',
				apiBaseUrl: 'https://api.cloudflare.test',
				fetcher,
			},
			{ ...message, to: 'ops@example.com', html: `<p>${message.text}</p>` },
		)
	}

	expect(payloads).toEqual([
		{
			from: 'kody@kody.codes',
			to: 'ops@example.com',
			subject: 'Incident',
			text: 'App is down',
			html: '<p>App is down</p>',
			reply_to: 'support@kody.codes',
		},
		{
			from: 'kody@kody.codes',
			to: 'ops@example.com',
			subject: 'Override',
			text: 'Still down',
			html: '<p>Still down</p>',
			reply_to: 'security@kody.codes',
		},
		{
			from: 'status@example.com',
			to: 'ops@example.com',
			subject: 'Other sender',
			text: 'Ok',
			html: '<p>Ok</p>',
		},
	])
})
