const outcomes = {
	none: 'ok',
	validation: 'expected_control_flow',
	auth_failure: 'expected_control_flow',
	body_too_large: 'expected_control_flow',
	not_found: 'user_error',
	loader_error: 'infra_error',
	rpc_error: 'infra_error',
	stream_error: 'infra_error',
	identity_mismatch: 'infra_error',
} as const

export type PlatformHostEventKind = keyof typeof outcomes

export function recordPlatformHostEvent(
	analytics: AnalyticsEngineDataset | undefined,
	method: string,
	kind: PlatformHostEventKind,
	startedAt: number,
) {
	try {
		// Only static RPC names and classified outcomes cross into analytics.
		const name = method.slice(0, 64)
		// A returned Response has already counted as one completed RPC.
		const source = kind === 'stream_error' ? 'org_host_body' : 'org_host'
		analytics?.writeDataPoint({
			indexes: [name],
			blobs: [source, name, outcomes[kind], kind],
			doubles: [1, performance.now() - startedAt],
		})
	} catch {
		// Attribution must not change the result of the call.
	}
}
