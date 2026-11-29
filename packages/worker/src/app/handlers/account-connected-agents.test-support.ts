import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { readAuthenticatedAppUser } from '#app/authenticated-user.ts'
import { operationResult } from '#app/operation-result.ts'
import {
	loadAccountConnectedAgentsData,
	revokeAccountConnectedAgent,
} from './account-connected-agents.ts'
export * from './account-connected-agents.ts'
export function testAccountConnectedAgentsApiHandler(env: Env) {
	return {
		async execute({ request }: { request: Request }) {
			const user = await runEdge(readAuthenticatedAppUser(request, env))
			if (!user) {
				return operationResult({ ok: false, error: 'Unauthorized.' }, 401)
			}

			if (request.method === 'GET') {
				return operationResult(
					await runEdge(
						loadAccountConnectedAgentsData({
							env,
							requestUrl: request.url,
							user,
						}),
					),
				)
			}

			if (request.method !== 'POST') {
				return operationResult({ ok: false, error: 'Method not allowed.' }, 405)
			}

			const body = await request.json().catch(() => null)
			if (!body || typeof body !== 'object')
				return operationResult(
					{ ok: false, error: 'Invalid request body.' },
					400,
				)
			const fields = body as Record<string, unknown>
			const context = { request, env, user }
			const result =
				fields.intent === 'revoke' && typeof fields.clientId === 'string'
					? await runEdge(
							revokeAccountConnectedAgent({
								...context,
								clientId: fields.clientId.trim(),
							}),
						)
					: operationResult({ ok: false, error: 'Invalid request body.' }, 400)

			return operationResult(result.data, result.status)
		},
	}
}
