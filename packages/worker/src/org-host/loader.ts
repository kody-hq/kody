import type { McpToolNames } from './mcp-tools.ts'
import { withLanding } from '../secrets/echo-redaction.ts'
import { createDynamicWorkerCompatibilityOptions } from '../dynamic-worker-compatibility.ts'
import { createStableDynamicWorkerId } from '../mcp/dynamic-worker-id.ts'
import type { JsonAuthFailureRule } from '../integrations/auth-failure-detection-match.ts'
import type { OrgHost } from './worker.ts'

declare const __KODY_ORG_HOST_SOURCE__: string

// A separate namespace from tenant code. Never claim a tenant worker-day
// or attach DynamicWorkerUsageTail to platform work. LOADER caches the
// factory, so only the immutable org identity can live in its environment.
async function loadOrgHost(loader: WorkerLoader, orgId: string) {
	if (!orgId) throw new Error('An authenticated org is required.')
	const mainModule = 'org-host.js'
	const workerOptions = {
		...createDynamicWorkerCompatibilityOptions(),
		mainModule,
		modules: { [mainModule]: __KODY_ORG_HOST_SOURCE__ },
	}
	const id = await createStableDynamicWorkerId({
		userId: orgId,
		storageContext: null,
		workerOptions,
	})
	const worker = loader.get('platform-' + id, () => ({
		...workerOptions,
		globalOutbound: null,
		env: { orgId },
	}))
	const entry = worker.getEntrypoint<OrgHost>('OrgHost')
	// Check the cached factory before transferring a stream or redaction
	// values. A check inside redact alone happens after RPC deserialization.
	if ((await entry.identity()) !== orgId)
		throw new Error('Org host identity mismatch.')
	return {
		orgId,
		inspectBatchQueries: (
			queries: Array<string | null>,
		): Promise<ReturnType<OrgHost['inspectBatchQueries']>> =>
			entry.inspectBatchQueries(orgId, queries),
		inspectWorkflowParams: (
			params: Record<string, unknown>,
		): Promise<ReturnType<OrgHost['inspectWorkflowParams']>> =>
			entry.inspectWorkflowParams(orgId, params),
		selectMcpTool: (
			servers: Array<McpToolNames>,
			serverName: string,
			toolName: string,
		): Promise<ReturnType<OrgHost['selectMcpTool']>> =>
			entry.selectMcpTool(orgId, servers, serverName, toolName),
		inspectJsonAuthFailure: async (
			response: Response,
			rule: JsonAuthFailureRule,
		) => {
			const landing = { url: response.url, redirected: response.redirected }
			const result = await entry.inspectJsonAuthFailure(orgId, response, rule)
			return {
				response: withLanding(result.response, landing),
				authFailure: result.authFailure,
			}
		},
		redact: async (response: Response, values: Array<string>) => {
			const result = await entry.redact(orgId, response, values, {
				url: response.url,
				redirected: response.redirected,
			})
			return withLanding(result.response, result)
		},
		serialize: (response: Response) => entry.serialize(orgId, response),
	}
}

export type OrgHostClient = Awaited<ReturnType<typeof loadOrgHost>>

export function proxyOrgHost(loader: WorkerLoader, orgId: string) {
	// Only the origin Vite build serves the HTTP proxy. Sibling builds
	// also import the registry but do not ship this worker.
	return typeof __KODY_ORG_HOST_SOURCE__ === 'undefined'
		? undefined
		: loadOrgHost(loader, orgId)
}

// A capability result (even a Response) must never become the HTTP response.
// Only the trusted encoder can opt into forwarding pre-serialized JSON.
export class EncodedProxyResult {
	readonly response: Response
	constructor(response: Response) {
		this.response = response
	}
}
