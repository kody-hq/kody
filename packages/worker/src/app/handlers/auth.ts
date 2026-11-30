import { reportHandledError } from '#worker/outbound/typed-failure.ts'
import { authenticateWebsite } from '#worker/identity/auth-operations.ts'
export function createAuthHandler(env: Env) {
	return async ({ request }: { request: Request }) => {
		const url = new URL(request.url)

		let body: Record<string, unknown>
		try {
			body = await request.json()
		} catch (error) {
			reportHandledError('auth-handler-body-read', error)
			return Response.json({ error: 'Invalid JSON payload.' }, { status: 400 })
		}
		const result = await authenticateWebsite({ env, request, url, body })
		return Response.json(result.data, {
			status: result.status,
			headers: result.headers,
		})
	}
}
