import {
	inspectJsonAuthFailure,
	type JsonAuthFailureRule,
} from '../mcp/execute-modules/kody-runtime-utils.ts'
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
