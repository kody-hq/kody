import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'
import { z } from 'zod'
import {
	buildKinds,
	buildPeriods,
	buildStates,
	buildsHref,
} from '#universal/builds.ts'

const scope = z.object({ orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/) })
const key = z.string().trim().min(1).max(256)
const build = scope.extend({ id: key })
const cursor = z.string().max(1024).optional()

const history = scope.extend({
	before: cursor,
	after: cursor,
	repo: key.optional(),
	q: key.optional(),
	state: z.enum(buildStates).optional(),
	kind: z.enum(buildKinds).optional(),
	period: z.enum(buildPeriods).optional(),
})
export const listBuilds = createServerFn({ method: 'GET' })
	.validator(history)
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { buildScope }, { waitUntil }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('#worker/app/builds.ts'),
				import('cloudflare:workers'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'repositories',
			returnTo: buildsHref(data.orgSlug, data),
		})
		return (await buildScope(bindings, user.request)).list(data, waitUntil)
	})

export const readBuild = createServerFn({ method: 'GET' })
	.validator(build.extend({ after: z.number().int().nonnegative().optional() }))
	.handler(async ({ data }) => {
		const [{ loadScopedCollection }, { buildScope, BuildNotFoundError }] =
			await Promise.all([
				import('./collection-context.ts'),
				import('#worker/app/builds.ts'),
			])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'repositories',
			returnTo: buildsHref(data.orgSlug, {}, data.id),
		})
		try {
			return await (
				await buildScope(bindings, user.request)
			).read(data.id, data.after)
		} catch (error) {
			if (error instanceof BuildNotFoundError) throw notFound()
			throw error
		}
	})

export const listBuildArtifacts = createServerFn({ method: 'GET' })
	.validator(build)
	.handler(async ({ data }) => {
		const [{ withWebsiteRead }, { buildScope, BuildNotFoundError }] =
			await Promise.all([
				import('./mutation-context.ts'),
				import('#worker/app/builds.ts'),
			])
		return withWebsiteRead({ scope: data }, async ({ env, user }) => {
			try {
				return await (await buildScope(env, user.request)).artifacts(data.id)
			} catch (error) {
				if (error instanceof BuildNotFoundError) throw notFound()
				throw error
			}
		})
	})

export const cancelBuild = createServerFn({ method: 'POST' })
	.validator(build)
	.handler(async ({ data }) => {
		const [{ withWebsiteMutation }, { buildScope }] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/app/builds.ts'),
		])
		return withWebsiteMutation({ scope: data }, async ({ env, user }) =>
			(await buildScope(env, user.request)).cancel(data.id),
		)
	})

export const startBuildCheck = createServerFn({ method: 'POST' })
	.validator(
		scope.extend({
			target: z.union([
				z.object({ id: key }),
				z.object({
					repo: key,
					selection: z
						.object({
							ref: z
								.string()
								.max(1024)
								.regex(/^refs\/(?:tags|heads)\/.+$/),
							commit: z.string().regex(/^[0-9a-f]{40}$/i),
						})
						.optional(),
				}),
			]),
		}),
	)
	.handler(async ({ data }) => {
		const [{ withWebsiteMutation }, { buildScope }] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/app/builds.ts'),
		])
		return withWebsiteMutation({ scope: data }, async ({ env, user }) =>
			(await buildScope(env, user.request)).check(user.mcpUser, data.target),
		)
	})

export const listBuildRepositories = createServerFn({ method: 'GET' })
	.validator(scope)
	.handler(async ({ data }) => {
		const [
			{ withWebsiteRead },
			{ authorizeOrgWide },
			{ listCheckableRepositories },
		] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/authorization/authorize.ts'),
			import('#worker/package-registry/repo.ts'),
		])
		return withWebsiteRead({ scope: data }, async ({ env, user }) => {
			const ctx = { env, request: user.request }
			await authorizeOrgWide(ctx, 'package:read')
			await authorizeOrgWide(ctx, 'package:publish')
			return listCheckableRepositories(env.APP_DB, user.request.org.id)
		})
	})

export const listBuildRefs = createServerFn({ method: 'GET' })
	.validator(scope.extend({ repo: key }))
	.handler(async ({ data }) => {
		const [{ withWebsiteRead }, { buildScope }] = await Promise.all([
			import('./mutation-context.ts'),
			import('#worker/app/builds.ts'),
		])
		return withWebsiteRead({ scope: data }, async ({ env, user }) =>
			(await buildScope(env, user.request)).refs(data.repo),
		)
	})

// Two tabs can subscribe at exactly the same cursor. Browsers can wait
// for a matching GET to finish before sending the second one, even when
// the pending response will say no-store. Each subscription needs its
// own response immediately.
export const watchBuilds = createServerFn({ method: 'POST' })
	.validator(
		z.discriminatedUnion('type', [
			build.extend({
				type: z.literal('detail'),
				after: z.number().int().nonnegative(),
				withOutput: z.boolean(),
				outputRevision: z.number().int().nonnegative().optional(),
			}),
			scope.extend({
				type: z.literal('history'),
				revision: key,
				filters: history.omit({ orgSlug: true }),
			}),
		]),
	)
	.handler(async ({ data }) => {
		const [
			{ loadScopedCollection },
			{ buildScope },
			{ buildFeedResponse },
			{ getRequest },
			{ waitUntil },
		] = await Promise.all([
			import('./collection-context.ts'),
			import('#worker/app/builds.ts'),
			import('#worker/app/build-feed.ts'),
			import('@tanstack/react-start/server'),
			import('cloudflare:workers'),
		])
		const { bindings, user } = await loadScopedCollection({
			orgSlug: data.orgSlug,
			section: 'repositories',
			returnTo:
				data.type === 'detail'
					? buildsHref(data.orgSlug, {}, data.id)
					: buildsHref(data.orgSlug, data.filters),
		})
		return buildFeedResponse(
			await buildScope(bindings, user.request),
			data,
			getRequest().signal,
			waitUntil,
		)
	})
