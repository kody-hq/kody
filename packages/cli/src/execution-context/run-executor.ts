import type {
	EcpGrant,
	EcpRunRequestBody,
} from '@kody-internal/shared/execution-context-protocol/index.ts'
import {
	defaultExecutionResponseLimitBytes,
	limitExecutionContextRunResult,
} from '@kody-internal/shared/execution-result-limit.ts'
import { egressPolicyFromGrant, type LocalLanRule } from '../local-egress.js'
import type { EffectiveFs } from './fs-access.js'
import type { HostCommands } from './host-commands.js'
import type { LocalExecuteTiming } from '../local-execute.js'
import type { PackageGraphCache } from './package-graph-cache.js'
import type { LocalWorkerTracker } from './worker-tracker.js'

/**
 * Runs a context run in local workerd through the same path as
 * `kody execute --local`. API calls use the run-scoped signed fetch, so the
 * placeholder token is never sent.
 */
export async function runContextRun(input: {
	request: EcpRunRequestBody
	fetchFn: typeof fetch
	signal: AbortSignal
	apiUrl: string
	workerTracker?: LocalWorkerTracker
	/** The context grant's egress; absent means the default (public only). */
	egress?: EcpGrant['egress']
	/** Local network destinations the machine defines by name (operator's runs only). */
	lan?: ReadonlyArray<LocalLanRule>
	lanStillCovers?: (lan: {
		capability: string
		host: string
		port: number
	}) => Promise<boolean>
	hostFs?: () => EffectiveFs
	hostCommands?: HostCommands
	packageGraphCache?: PackageGraphCache
}) {
	const source = input.request.source
	if (source.kind === 'publish-build') {
		// Not user code: the CLI's own builder, with no credentials, host
		// folders, or host commands. The upload ticket is the only token.
		const { runContextPublishBuild } = await import('../local-publish-build.js')
		try {
			const built = await runContextPublishBuild({
				source,
				userId: input.request.requestedBy.userId,
				apiUrl: input.apiUrl,
			})
			return {
				isError: false,
				content: [
					{
						type: 'text',
						text: `Built ${built.targets} targets at ${built.commit.slice(0, 12)} in ${built.buildMs} ms.`,
					},
				],
				structuredContent: { publishBuild: built },
			}
		} catch (error) {
			return {
				isError: true,
				content: [
					{
						type: 'text',
						text: error instanceof Error ? error.message : String(error),
					},
				],
			}
		}
	}
	const hostCommands = input.hostCommands
	const { runLocalExecute } = await import('../local-execute.js')
	let timing: LocalExecuteTiming | undefined
	const result = await runLocalExecute({
		code: source.code,
		params: input.request.params,
		...(input.request.conversationId
			? { conversationId: input.request.conversationId }
			: {}),
		token: 'execution-context-run',
		apiUrl: input.apiUrl,
		fetchFn: input.fetchFn,
		signal: input.signal,
		...(input.workerTracker ? { workerTracker: input.workerTracker } : {}),
		egress: egressPolicyFromGrant(
			input.egress ?? { mode: 'public' },
			input.lan,
		),
		...(input.lanStillCovers ? { lanStillCovers: input.lanStillCovers } : {}),
		...(input.hostFs ? { hostFs: input.hostFs } : {}),
		...(hostCommands
			? {
					hostCommands: async (call: {
						name: string
						args: unknown
						authorize: (input: Record<string, unknown>) => Promise<void>
					}) =>
						await hostCommands.call(call.name, call.args, {
							runId: input.request.runId,
							requesterUserId: input.request.requestedBy.userId,
							// The run's signal: a cancel or deadline kills a foreground command.
							signal: input.signal,
							authorize: call.authorize,
							...(input.request.sharedRun === true ? { namedOnly: true } : {}),
						}),
				}
			: {}),
		...(input.packageGraphCache
			? {
					packageGraphCache: input.packageGraphCache.slot({
						apiUrl: input.apiUrl,
						userId: input.request.requestedBy.userId,
						orgId: input.request.requestedBy.orgId,
						...(input.request.conversationId
							? { conversationId: input.request.conversationId }
							: {}),
						code: source.code,
					}),
				}
			: {}),
		onTiming: (value) => {
			timing = value
		},
	})
	const responseLimitBytes = Math.min(
		input.request.responseLimit ?? defaultExecutionResponseLimitBytes,
		Math.max(
			defaultExecutionResponseLimitBytes,
			input.request.limits.maxResultBytes,
		),
	)
	return limitExecutionContextRunResult(
		{
			isError: result.isError === true,
			content: Array.isArray(result.content) ? result.content : [],
			...(result.structuredContent &&
			typeof result.structuredContent === 'object'
				? {
						structuredContent: result.structuredContent as Record<
							string,
							unknown
						>,
					}
				: {}),
			...(timing ? { timing } : {}),
		},
		responseLimitBytes,
	)
}
