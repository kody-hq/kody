import { http, HttpResponse } from 'msw'
import type { ChatNoticeType } from '#universal/chat-protocol.ts'
import { createMswNodeServer } from './msw-node-server.ts'

export function webhooks(onDelivery?: () => void, failFirst = false) {
	const requests: Array<{
		path: string
		headers: Headers
		body: Record<string, unknown>
	}> = []
	const verifications: Array<string> = []
	const server = createMswNodeServer([
		http.post('https://hooks.example.com/:path', async ({ request }) => {
			const body = (await request.json()) as Record<string, unknown>
			const path = new URL(request.url).pathname.slice(1)
			if (body['type'] === 'verification') {
				verifications.push(path)
				return HttpResponse.json({ challenge: body['challenge'] })
			}
			requests.push({ path, headers: request.headers, body })
			onDelivery?.()
			return new HttpResponse(null, {
				status: failFirst && requests.length === 1 ? 503 : 204,
			})
		}),
	])
	return {
		requests,
		verifications,
		paths: () => requests.map(({ path }) => path).sort(),
		[Symbol.dispose]: () => server.close(),
	}
}

export function webhook(
	path: string,
	type: ChatNoticeType,
	args: Record<string, unknown> = {},
) {
	return {
		name: 'chat.' + type,
		arguments: args,
		delivery: {
			mode: 'webhook',
			url: 'https://hooks.example.com/' + path,
			secret: 'whsec_' + Buffer.alloc(32, 3).toString('base64'),
		},
	}
}
