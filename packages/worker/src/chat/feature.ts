import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { chatFlagKey } from '#universal/feature-flags/registry.ts'
import { experimentOffMessage } from '#universal/feature-flags/experiments.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { enabledPeopleForFeature } from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export function chatAudience(
	db: D1Database,
	orgId: string,
	people: ReadonlyArray<string>,
) {
	return enabledPeopleForFeature(db, chatFlagKey, orgId, people)
}

export async function chatEnabled(db: D1Database, request: RequestContext) {
	if (!request.actor) return false
	const { userId } = request.actor
	try {
		return (await chatAudience(db, request.org.id, [userId])).has(userId)
	} catch (error) {
		reportHandledError('chat-flag-evaluation', error)
		return false
	}
}

export async function requireChatEnabled(
	db: D1Database,
	request: RequestContext,
) {
	if (!(await chatEnabled(db, request)))
		throw new McpCallerError(experimentOffMessage('chat'), {
			code: 'feature_disabled',
		})
}
