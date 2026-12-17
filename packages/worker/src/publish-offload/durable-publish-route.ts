import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RoutingAttempt } from '#worker/execution-contexts/routing.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import {
	decidePublishRoute,
	publishRouteDeps,
	type PublishRouteVia,
} from './publish-routing.ts'

import { buildProvidersEnabled } from './flag.ts'
type DurablePublishCloudRouting = {
	via: PublishRouteVia | 'no_actor' | 'no_source'
	fellBackToCloud: boolean
	reason: string | null
	attempts: Array<RoutingAttempt>
}

export type DurablePublishBuildRoute =
	| { kind: 'provider'; buildId: string }
	| { kind: 'context'; buildId: string; contextName: string }
	| ({ kind: 'cloud' } & DurablePublishCloudRouting)

/**
 * Where a durable publish run builds, decided inside the run so the call that
 * dispatched it never waits on a context build. Returns the id of the build a
 * context sealed, or cloud routing metadata (including any fallback reason).
 *
 * The run acts as the person who started it, so routing follows that
 * person's flags and chain exactly as it did in their request. A run with no
 * person (a reconciled push nobody is recorded as pushing) builds on cloud.
 */
export async function routeDurablePublishBuild(input: {
	env: Env
	callerContext: McpCallerContext
	ownerUserId: OwnerId
	packageId: string
	packageName: string
	sourceId: string
	commit: string
	requestedContext: string | null
}): Promise<DurablePublishBuildRoute> {
	const request = input.callerContext.request
	const actor = request?.actor
	if (input.requestedContext === 'cloud') {
		return {
			kind: 'cloud',
			via: 'requested',
			fellBackToCloud: false,
			reason: 'requested_cloud',
			attempts: [],
		}
	}
	if (!request || !actor) {
		return {
			kind: 'cloud',
			via: 'no_actor',
			fellBackToCloud: false,
			reason: 'no_actor',
			attempts: [],
		}
	}
	const source = await getEntitySourceByIdForUser(input.env.APP_DB, {
		id: input.sourceId,
		userId: input.ownerUserId,
	})
	if (!source) {
		return {
			kind: 'cloud',
			via: 'no_source',
			fellBackToCloud: false,
			reason: 'no_source',
			attempts: [],
		}
	}
	if (
		!input.requestedContext &&
		source.source_root === '/' &&
		source.manifest_path === 'package.json' &&
		request.org.id === input.ownerUserId &&
		(await buildProvidersEnabled(
			input.env.APP_DB,
			actor.userId,
			request.org.id,
		))
	) {
		const { dispatchProvider } = await import('./provider-dispatch.ts')
		const provider = await dispatchProvider({
			...input,
			baseUrl: input.callerContext.baseUrl,
			request,
			repoId: source.repo_id,
		})
		if (provider) return provider
	}
	const route = await decidePublishRoute({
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
	if (route.kind === 'context') {
		return {
			kind: 'context',
			buildId: route.buildId,
			contextName: route.contextName,
		}
	}
	return {
		kind: 'cloud',
		via: route.via,
		fellBackToCloud: route.fellBackToCloud,
		reason: route.reason,
		attempts: route.attempts,
	}
}
