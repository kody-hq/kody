import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import { chatFlagKey } from '#universal/feature-flags/registry.ts'
import { experimentOffMessage } from '#universal/feature-flags/experiments.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	enabledOrgsForFeature,
	enabledPeopleForFeature,
} from '#worker/feature-flags/service.ts'
import { reportHandledError } from '#worker/outbound/typed-failure.ts'

export function chatAudience(
	db: D1Database,
	orgId: string,
	people: ReadonlyArray<string>,
) {
	return enabledPeopleForFeature(db, chatFlagKey, orgId, people)
}

export async function chatEnabledOrgs(
	db: D1Database,
	userId: string,
	orgIds: ReadonlyArray<string>,
) {
	if (!orgIds.length) return new Set<string>()
	try {
		return await enabledOrgsForFeature(db, chatFlagKey, userId, orgIds)
	} catch (error) {
		reportHandledError('chat-flag-evaluation', error)
		return new Set<string>()
	}
}

export async function chatEnabled(db: D1Database, request: RequestContext) {
	if (!request.actor) return false
	const enabled = await chatEnabledOrgs(db, request.actor.userId, [
		request.org.id,
	])
	return enabled.has(request.org.id)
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
