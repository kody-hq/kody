// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { createServerFn } from '@tanstack/react-start'
import { notFound } from '@tanstack/react-router'
import { z } from 'zod'

export const loadSkillsPage = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			skill: z.string().optional(),
			file: z.string().optional(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ createMcpCallerContext },
					catalogTools,
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'#mcp/context.ts',
							() => import('#mcp/context.ts'),
						),
						loadServerModule(
							'#mcp/skills/skills-catalog.ts',
							() => import('#mcp/skills/skills-catalog.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const {
					bindings: env,
					request,
					user,
				} = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'skills',
					returnTo: `/@${data.orgSlug}/-/skills`,
				})
				const callerContext = {
					...createMcpCallerContext({
						baseUrl: new URL(request.url).origin,
						user: user.mcpUser,
						source: { kind: 'session' },
					}),
					request: user.request,
				}
				const catalog = yield* legacy('loadCallerSkillsCatalog', () =>
					catalogTools.loadCallerSkillsCatalog({
						env,
						callerContext,
						failOnError: true,
					}),
				)
				const skills = catalogTools
					.listCatalogSkills(catalog)
					.map(({ package: pkg, skill }) => ({
						uri: skill.uri,
						name: skill.name,
						description: skill.frontmatter.description,
						packageName: pkg.index.kodyId,
						packageId: pkg.packageId,
						commit: pkg.index.publishedCommit,
						files: skill.resources.map((file) => ({
							uri: file.uri,
							path: file.relativePath,
							size: file.size,
						})),
					}))
					.sort(
						(a, b) =>
							a.name.localeCompare(b.name) ||
							a.packageName.localeCompare(b.packageName),
					)
				const selected = data.skill
					? skills.find((skill) => skill.uri === data.skill)
					: null
				if (data.skill && !selected) return yield* Effect.fail(notFound())
				const file = selected?.files.find(
					(file) => file.uri === (data.file ?? selected.uri),
				)
				if (selected && !file) return yield* Effect.fail(notFound())
				const content = file
					? (yield* legacy('readCatalogSkillResource', () =>
							catalogTools.readCatalogSkillResource({
								env,
								callerContext,
								catalog,
								uri: file.uri,
							}),
						)).contents[0]
					: null
				const { issueSkillReadReceipt, catalogReadResource } =
					yield* loadServerModule(
						'#worker/package-registry/skill-read-events.ts',
						() => import('#worker/package-registry/skill-read-events.ts'),
					)
				const match = file
					? catalogTools
							.listCatalogSkillResources(catalog)
							.find(({ resource }) => resource.uri === file.uri)
					: null
				const { actor } = user.request
				const readReceipt =
					match && actor
						? yield* legacy('issueSkillReadReceipt', () =>
								issueSkillReadReceipt(env.COOKIE_SECRET, {
									resource: catalogReadResource(match),
									actorId: actor.userId,
									orgId: user.request.org.id,
									channel: 'skills-page',
								}),
							)
						: null
				const { highlightSnippets, highlightMarkdownFences } =
					yield* loadServerModule(
						'#app/highlight-code.ts',
						() => import('#app/highlight-code.ts'),
					)
				const text =
					content && 'text' in content ? (content.text ?? null) : null
				const { languageFromFilePath } = yield* loadServerModule(
					'#universal/package-files.ts',
					() => import('#universal/package-files.ts'),
				)
				const highlighted =
					text !== null && file
						? ((yield* legacy('highlightSnippets', () =>
								highlightSnippets(env, [
									{
										code: text,
										lang: languageFromFilePath(file.path) ?? 'plaintext',
									},
								]),
							))[0] ?? null)
						: null
				const fences =
					text !== null && file?.path.endsWith('.md')
						? yield* legacy('highlightMarkdownFences', () =>
								highlightMarkdownFences(env, text),
							)
						: []
				const { loadSkillMetrics } = yield* loadServerModule(
					'#app/skill-metrics.ts',
					() => import('#app/skill-metrics.ts'),
				)
				return {
					orgSlug: data.orgSlug,
					readReceipt,
					highlighted,
					fences,
					metrics: yield* legacy('loadSkillMetrics', () =>
						loadSkillMetrics({ env, callerContext, catalog }),
					),
					skills,
					selected: selected ?? null,
					file: file ?? null,
					content: content ?? null,
				}
			}),
		),
	)

/** Explicit acknowledgement of a signed, authorized file response. Never run by preloads. */
export const recordSkillPageRead = createServerFn({ method: 'POST' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			receipt: z.string().max(16000),
			eventId: z.uuid(),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const [
					{ loadScopedCollection },
					{ createMcpCallerContext },
					{ recordSkillRead, verifySkillReadReceipt },
					{ authorize, packageResource },
				] = yield* Effect.all(
					[
						loadServerModule(
							'./collection-context.ts',
							() => import('./collection-context.ts'),
						),
						loadServerModule(
							'#mcp/context.ts',
							() => import('#mcp/context.ts'),
						),
						loadServerModule(
							'#worker/package-registry/skill-read-events.ts',
							() => import('#worker/package-registry/skill-read-events.ts'),
						),
						loadServerModule(
							'#worker/authorization/authorize.ts',
							() => import('#worker/authorization/authorize.ts'),
						),
					],
					{ concurrency: 'unbounded' },
				)
				const {
					bindings: env,
					request,
					user,
				} = yield* loadScopedCollection({
					orgSlug: data.orgSlug,
					section: 'skills',
					returnTo: `/@${data.orgSlug}/-/skills`,
				})
				const receipt = yield* legacy('verifySkillReadReceipt', () =>
					verifySkillReadReceipt(env.COOKIE_SECRET, data.receipt),
				)
				if (
					receipt.orgId !== user.request.org.id ||
					receipt.actorId !== user.request.actor?.userId
				)
					return yield* Effect.fail(notFound())
				const callerContext = {
					...createMcpCallerContext({
						baseUrl: new URL(request.url).origin,
						user: user.mcpUser,
						source: { kind: 'session' },
					}),
					request: user.request,
				}
				const { getSavedPackageById } = yield* loadServerModule(
					'#worker/package-registry/repo.ts',
					() => import('#worker/package-registry/repo.ts'),
				)
				const pkg = yield* legacy('getSavedPackageById', () =>
					getSavedPackageById(env.APP_DB, {
						userId: receipt.resource.packageOwnerId,
						packageId: receipt.resource.packageId,
					}),
				)
				if (!pkg) return yield* Effect.fail(notFound())
				yield* legacy('authorize', () =>
					authorize(
						{ env, request: user.request },
						'package:read',
						packageResource(pkg),
					),
				)
				yield* legacy('recordSkillRead', () =>
					recordSkillRead({
						env,
						callerContext,
						channel: receipt.channel,
						resource: receipt.resource,
						eventId: data.eventId,
					}),
				)
				return { ok: true }
			}),
		),
	)
