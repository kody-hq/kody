import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import { decidePublishRoute, publishRouteDeps } from './publish-routing.ts'

/**
 * Where a durable publish run builds, decided inside the run so the call that
 * dispatched it never waits on a context build. Returns the id of the build a
 * context sealed, or null when the publish builds on Kody cloud.
 *
 * The run acts as the person who started it, so routing follows that
 * person's flags and chain exactly as it did in their request. A run with no
 * person (a reconciled push nobody is recorded as pushing) builds on cloud.
 */
export const routeDurablePublishBuild = Effect.fn(
	'publish-offload.durable-publish-route.routeDurablePublishBuild',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	ownerUserId: OwnerId
	packageId: string
	packageName: string
	sourceId: string
	commit: string
	requestedContext: string | null
}): Effect.fn.Return<string | null, unknown> {
	const request = input.callerContext.request
	const actor = request?.actor
	if (input.requestedContext === 'cloud' || !request || !actor) return null
	const source = yield* legacy(
		'entity-sources.getEntitySourceByIdForUser',
		() =>
			getEntitySourceByIdForUser(input.env.APP_DB, {
				id: input.sourceId,
				userId: input.ownerUserId,
			}),
	)
	if (!source) return null
	const route = yield* decidePublishRoute({
		requestedContext: input.requestedContext,
		packageRef: input.packageName,
		deps: publishRouteDeps({
			env: input.env,
			callerContext: input.callerContext,
			request,
			personId: actor.userId,
			packageId: input.packageId,
			packageName: input.packageName,
			ownerUserId: input.ownerUserId,
			source,
			commit: input.commit,
		}),
	})
	return route.kind === 'context' ? route.buildId : null
})
