// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import { toEffectError } from '@kody-internal/shared/effect/failure.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { type Command, rankCommands } from '../commands/model.ts'

const serverFunctionCall = <A>(call: () => PromiseLike<A>) =>
	// effect-check: allow TanStack server functions expose Promise transport boundaries.
	Effect.tryPromise({ try: call, catch: toEffectError })

/** Reuse the page loaders' authorization, project only searchable metadata. */
export const searchCommands = createServerFn({ method: 'GET' })
	.validator(
		z.object({
			orgSlug: z.string().regex(/^[a-zA-Z0-9_-]+$/),
			query: z.string().max(200),
			mode: z.enum(['all', 'resources', 'actions']).default('all'),
			preferredIds: z.array(z.string().max(512)).max(40).default([]),
			kind: z.enum(['repository', 'job', 'credential', 'memory', 'workflow']),
		}),
	)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* (): Effect.fn.Return<
				Array<Omit<Command, 'run'>>,
				unknown
			> {
				const base = `/@${data.orgSlug}/-/`
				let commands: Command[] = []
				if (data.kind === 'repository') {
					const { loadOrgRepositoriesEffect } = yield* loadServerModule(
						'./org-management.ts',
						() => import('./org-management.ts'),
					)
					const result = yield* loadOrgRepositoriesEffect({
						slug: data.orgSlug,
						query: '',
					})
					commands = result.packages
						.filter((item) => item.canOpenDetail !== false)
						.map((item) => ({
							id: `repository:${data.orgSlug}:${item.kodyId}`,
							title: item.name,
							subtitle: item.description,
							keywords: item.tags.join(' '),
							href: `/@${result.profile.username}/${item.kodyId}`,
							kind: 'repository',
							icon: 'box',
						}))
				} else if (data.kind === 'job') {
					const { loadJobsPage } = yield* loadServerModule(
						'./account-collections.ts',
						() => import('./account-collections.ts'),
					)
					const { payload } = yield* serverFunctionCall(() =>
						loadJobsPage({
							data: { orgSlug: data.orgSlug },
						}),
					)
					commands = payload.jobs.map((item) => ({
						id: `job:${data.orgSlug}:${item.id}`,
						title: item.name,
						subtitle: `${item.packageName ?? item.packageId} · ${item.scheduleSummary}`,
						href: `${base}jobs/${encodeURIComponent(item.id)}`,
						kind: 'job',
						icon: 'briefcase',
					}))

					for (const item of payload.jobs) {
						const operation = item.killSwitchEnabled ? 'resume' : 'pause'
						const label = item.killSwitchEnabled ? 'Resume' : 'Pause'
						commands.push(
							...(item.expired
								? []
								: ([
										{
											id: `run-job:${data.orgSlug}:${item.id}`,
											title: `Run ${item.name} now`,
											subtitle: item.packageName ?? item.packageId,
											kind: 'action',
											icon: 'play',
											confirm: `Run ${item.name} now? This executes the job with its saved parameters.`,
											jobAction: {
												id: item.id,
												orgSlug: data.orgSlug,
												operation: 'run',
											},
										},
									] as Command[])),
							{
								id: `toggle-job:${data.orgSlug}:${item.id}`,
								title: `${label} ${item.name}`,
								subtitle: item.packageName ?? item.packageId,
								kind: 'action',
								icon: 'pause',
								confirm: `${label} scheduled runs for ${item.name}?`,
								jobAction: { id: item.id, orgSlug: data.orgSlug, operation },
							},
						)
					}
				} else if (data.kind === 'workflow') {
					const { loadWorkflowsPage } = yield* loadServerModule(
						'./account-collections.ts',
						() => import('./account-collections.ts'),
					)
					const { payload } = yield* serverFunctionCall(() =>
						loadWorkflowsPage({
							data: { orgSlug: data.orgSlug },
						}),
					)
					commands = payload.workflows.map((item) => ({
						id: `workflow:${data.orgSlug}:${item.id}`,
						title: item.workflowName,
						subtitle: item.status ?? 'Pending',
						href: `${base}workflows/${encodeURIComponent(item.id)}`,
						kind: 'workflow',
						icon: 'trending-up',
					}))
				} else if (data.kind === 'credential') {
					const { loadCredentialsPage } = yield* loadServerModule(
						'./credentials.ts',
						() => import('./credentials.ts'),
					)
					const { payload } = yield* serverFunctionCall(() =>
						loadCredentialsPage({
							data: { orgSlug: data.orgSlug, create: false, search: [] },
						}),
					)
					commands = payload.credentials.map((item) => ({
						id: `credential:${data.orgSlug}:${item.id}`,
						title: item.name,
						subtitle: `${item.kind} · ${item.provider ?? item.status}`,
						href: `${base}credentials/${encodeURIComponent(item.id)}`,
						kind: 'credential',
						icon: 'key',
					}))
				} else {
					const { loadCommandMemories } = yield* loadServerModule(
						'./command-memories.ts',
						() => import('./command-memories.ts'),
					)
					const memories = yield* loadCommandMemories(
						data.orgSlug,
						data.query,
						data.preferredIds.map((id) =>
							id.replace(`memory:${data.orgSlug}:`, ''),
						),
					)
					commands = memories.map((item) => ({
						id: `memory:${data.orgSlug}:${item.id}`,
						title: item.subject,
						subtitle: item.category ?? 'Memory',
						keywords: item.tags,
						href: `${base}memories/${encodeURIComponent(item.id)}`,
						kind: 'memory',
						icon: 'book',
					}))
				}
				const ranked = rankCommands(
					commands.filter(
						(command) =>
							data.mode === 'all' ||
							(data.mode === 'actions'
								? command.kind === 'action'
								: command.kind !== 'action'),
					),
					data.query,
					Object.fromEntries(
						data.preferredIds.map((id) => [
							id,
							{ count: 0, lastUsed: 0, pinned: true },
						]),
					),
					undefined,
					{ literal: true },
				)
				if (data.kind === 'job' && data.mode === 'all') {
					const destinations = ranked
						.filter((command) => command.kind === 'job')
						.slice(0, 20)
					const actions = ranked
						.filter((command) => command.kind === 'action')
						.slice(0, 40 - destinations.length)
					const selected = new Set([...destinations, ...actions])
					return ranked.filter((command) => selected.has(command))
				}
				return ranked.slice(0, 40)
			}),
		),
	)
