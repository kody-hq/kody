import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { RoutingAttempt } from '#worker/execution-contexts/routing.ts'
import { getEntitySourceByIdForUser } from '#worker/repo/entity-sources.ts'
import {
	decidePublishRoute,
	prepareBuild,
	publishRouteDeps,
	type PublishRouteVia,
} from './publish-routing.ts'

import { selectBuilder, type RoutedBuild } from './build-contract.ts'
import { buildProvidersEnabled } from './flag.ts'
type DurablePublishCloudRouting = {
	via: PublishRouteVia | 'no_actor' | 'no_source'
	fellBackToCloud: boolean
	reason: string | null
	attempts: Array<RoutingAttempt>
}

type Route =
	| { kind: 'provider'; buildId: string }
	| { kind: 'context'; buildId: string; contextName: string }
	| ({ kind: 'cloud' } & DurablePublishCloudRouting)

export type DurablePublishBuildRoute = Route & { build?: RoutedBuild }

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
	buildWorkflowId?: string
}): Promise<DurablePublishBuildRoute> {
	const request = input.callerContext.request
	const actor = request?.actor
	const enabled = async () =>
		Boolean(
			request &&
			actor &&
			request.org.id === input.ownerUserId &&
			(await buildProvidersEnabled(
				input.env.APP_DB,
				actor.userId,
				request.org.id,
			)),
		)
	const explicitCloud = input.requestedContext === 'cloud'
	if (explicitCloud && !(await enabled())) {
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
	const prepared =
		explicitCloud || (await enabled())
			? await prepareBuild({ ...input, source })
			: undefined
	const selected = (route: Route): DurablePublishBuildRoute =>
		prepared
			? { ...route, build: selectBuilder(prepared.request, route) }
			: route
	if (
		prepared &&
		!input.requestedContext &&
		!prepared.boundContext &&
		source.source_root === '/' &&
		source.manifest_path === 'package.json'
	) {
		const { dispatchProvider } = await import('./provider-dispatch.ts')
		const provider = await dispatchProvider({
			...input,
			baseUrl: input.callerContext.baseUrl,
			request,
			buildRequest: prepared.request,
		})
		if (provider) return selected(provider)
	}
	const route = await decidePublishRoute({
		requestedContext: input.requestedContext,
		packageRef: input.packageName,
		deps: publishRouteDeps({
			...(prepared ? { prepared } : {}),
			...(input.buildWorkflowId
				? { buildWorkflowId: input.buildWorkflowId }
				: {}),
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
		return selected({
			kind: 'context',
			buildId: route.buildId,
			contextName: route.contextName,
		})
	}
	return selected({
		kind: 'cloud',
		via: route.via,
		fellBackToCloud: route.fellBackToCloud,
		reason: route.reason,
		attempts: route.attempts,
	})
}
