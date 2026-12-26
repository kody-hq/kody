import type { JsonAuthFailureRule } from '../integrations/auth-failure-detection-match.ts'
import { storageSqlBatchQueryIssue } from '@kody-internal/shared/storage-sql-batch.ts'
import { selectMcpTool, type McpToolNames } from './mcp-tools.ts'
import { inspectJsonAuthFailure } from '../mcp/execute-modules/kody-runtime-utils.ts'
import { WorkerEntrypoint } from 'cloudflare:workers'
import { redactEchoedSecrets, withLanding } from '../secrets/echo-redaction.ts'
import { encodeFetchResult } from './fetch-result.ts'

export class OrgHost extends WorkerEntrypoint<{ orgId: string }> {
	identity() {
		return this.env.orgId
	}

	#check(orgId: string) {
		if (!orgId || this.env.orgId !== orgId)
			throw new Error('Org host identity mismatch.')
	}

	inspectBatchQueries(orgId: string, queries: Array<string | null>) {
		this.#check(orgId)
		return queries.map(storageSqlBatchQueryIssue)
	}

	inspectWorkflowParams(orgId: string, params: Record<string, unknown>) {
		this.#check(orgId)
		// JSON request data is already normalized except for -0 and numeric overflow.
		// In those cases the original normalizer must apply JSON number semantics.
		let needsNormalization = false
		const json = JSON.stringify(params, (_key, value: unknown) => {
			if (
				typeof value === 'number' &&
				(!Number.isFinite(value) || Object.is(value, -0))
			)
				needsNormalization = true
			return value
		})
		return {
			bytes: new TextEncoder().encode(json).byteLength,
			needsNormalization,
		}
	}

	selectMcpTool(
		orgId: string,
		servers: Array<McpToolNames>,
		serverName: string,
		toolName: string,
	) {
		this.#check(orgId)
		return selectMcpTool(servers, serverName, toolName)
	}

	async inspectJsonAuthFailure(
		orgId: string,
		response: Response,
		rule: JsonAuthFailureRule,
	) {
		this.#check(orgId)
		return inspectJsonAuthFailure(response, rule)
	}

	redact(
		orgId: string,
		response: Response,
		values: Array<string>,
		landing: { url: string; redirected: boolean },
	) {
		this.#check(orgId)
		const redacted = redactEchoedSecrets(withLanding(response, landing), values)
		return {
			response: redacted,
			url: redacted.url,
			redirected: redacted.redirected,
		}
	}

	async serialize(orgId: string, response: Response) {
		this.#check(orgId)
		const result = await encodeFetchResult(response)
		return result ? Response.json({ result }) : null
	}
}
