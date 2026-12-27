/**
 * The `$` namespaces on `kody.mcp["server"]`: tools, prompts, resources,
 * change polls, tasks and events. `$tools` is built by the proxy from the
 * server's tool list; the rest are built here.
 *
 * The builder runs in two places: in the worker for local execute, and as
 * source text inside the sandbox.
 */
export const kodyMcpServerNamespacesSource = [
	'(operate) => {',
	'  const resume = (options) => ({',
	'    ...(options && options.resume !== undefined ? { resume: options.resume } : {}),',
	'    ...(options && options.responses !== undefined ? { responses: options.responses } : {}),',
	'  });',
	'  return {',
	'    $prompts: {',
	'      list: () => operate({ type: "prompts.list" }),',
	'      get: (name, args, options) =>',
	'        operate({ type: "prompts.get", name, args: args ?? {}, ...resume(options) }),',
	'    },',
	'    $resources: {',
	'      list: (options) => operate({ type: "resources.list", cursor: options?.cursor }),',
	'      templates: () => operate({ type: "resources.templates" }),',
	'      read: (uri, options) => operate({ type: "resources.read", uri, ...resume(options) }),',
	'      watch: (uri, options) => operate({ type: "resources.watch", uri, ttlMs: options?.ttlMs }),',
	'      unwatch: (uri) => operate({ type: "resources.unwatch", uri }),',
	'    },',
	'    $changes: {',
	'      poll: (options) =>',
	'        operate({ type: "changes.poll", cursor: options?.cursor, waitMs: options?.waitMs }),',
	'    },',
	'    $tasks: {',
	'      get: (taskId) => operate({ type: "tasks.get", taskId }),',
	'      wait: (taskId, options) =>',
	'        operate({ type: "tasks.wait", taskId, timeoutMs: options?.timeoutMs }),',
	'      cancel: (taskId) => operate({ type: "tasks.cancel", taskId }),',
	'    },',
	'    $events: {',
	'      list: () => operate({ type: "events.list" }),',
	'      poll: (options) =>',
	'        operate({',
	'          type: "events.poll",',
	'          name: options?.name,',
	'          arguments: options?.arguments,',
	'          cursor: options?.cursor,',
	'        }),',
	'    },',
	'  };',
	'}',
].join('\n')

export const kodyMcpServerNamespaceNames = [
	'$tools',
	'$prompts',
	'$resources',
	'$changes',
	'$tasks',
	'$events',
] as const

type Operate = (operation: Record<string, unknown>) => Promise<unknown>

type ResumeOptions = { resume?: unknown; responses?: unknown } | undefined

/**
 * The worker-side twin of `kodyMcpServerNamespacesSource`. Workers cannot
 * evaluate source text, so it is spelled out here; a test runs both and
 * compares what they send.
 */
export function createKodyMcpServerNamespaces(operate: Operate) {
	const resume = (options: ResumeOptions) => ({
		...(options && options.resume !== undefined
			? { resume: options.resume }
			: {}),
		...(options && options.responses !== undefined
			? { responses: options.responses }
			: {}),
	})
	return {
		$prompts: {
			list: () => operate({ type: 'prompts.list' }),
			get: (name: unknown, args?: unknown, options?: ResumeOptions) =>
				operate({
					type: 'prompts.get',
					name,
					args: args ?? {},
					...resume(options),
				}),
		},
		$resources: {
			list: (options?: { cursor?: unknown }) =>
				operate({ type: 'resources.list', cursor: options?.cursor }),
			templates: () => operate({ type: 'resources.templates' }),
			read: (uri: unknown, options?: ResumeOptions) =>
				operate({ type: 'resources.read', uri, ...resume(options) }),
			watch: (uri: unknown, options?: { ttlMs?: unknown }) =>
				operate({ type: 'resources.watch', uri, ttlMs: options?.ttlMs }),
			unwatch: (uri: unknown) => operate({ type: 'resources.unwatch', uri }),
		},
		$changes: {
			poll: (options?: { cursor?: unknown; waitMs?: unknown }) =>
				operate({
					type: 'changes.poll',
					cursor: options?.cursor,
					waitMs: options?.waitMs,
				}),
		},
		$tasks: {
			get: (taskId: unknown) => operate({ type: 'tasks.get', taskId }),
			wait: (taskId: unknown, options?: { timeoutMs?: unknown }) =>
				operate({
					type: 'tasks.wait',
					taskId,
					timeoutMs: options?.timeoutMs,
				}),
			cancel: (taskId: unknown) => operate({ type: 'tasks.cancel', taskId }),
		},
		$events: {
			list: () => operate({ type: 'events.list' }),
			poll: (options?: {
				name?: unknown
				arguments?: unknown
				cursor?: unknown
			}) =>
				operate({
					type: 'events.poll',
					name: options?.name,
					arguments: options?.arguments,
					cursor: options?.cursor,
				}),
		},
	}
}

/** True when a tool call's second argument asks to resume an earlier call. */
export function isMcpResumeOptions(
	options: unknown,
): options is { resume?: unknown; responses?: unknown } {
	return (
		typeof options === 'object' &&
		options !== null &&
		('resume' in options || 'responses' in options)
	)
}
