import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
	d1OverloadHeaderValue,
	transientOverloadHeader,
} from '@kody-internal/shared/d1-retry.ts'
import { readExecuteResult } from '../control-kody/mcp-tool-result.ts'
import { isExecutedDirectly } from '../node-runtime.ts'
import {
	refreshProductionProbeAccessToken,
	requiredProbeSetting,
} from './deploy-probe-oauth.ts'

export const deploymentProbeResult = 'kody-deploy-probe-import-ok'
const probeTimeoutMs = 15_000

type ProbeConfig = {
	mcpOrigin: string
	apiOrigin: string
	apiOrg?: string
	mcpToken: string
	apiToken: string
	packageImport: string
}

type ProbeFailure = {
	lane: 'MCP execute' | 'public API execute'
	transientD1Overload: boolean
	retryAfterSeconds?: number
}

export class SavedPackageProbeError extends Error {
	readonly failures: ReadonlyArray<ProbeFailure>

	constructor(failures: ReadonlyArray<ProbeFailure>) {
		super(
			`Saved-package probe failed: ${failures.map(({ lane }) => lane).join(', ')}.`,
		)
		this.failures = failures
	}
}

class TransientD1ProbeError extends Error {
	readonly retryAfterSeconds: number | undefined

	constructor(retryAfterSeconds?: number) {
		super('Saved-package probe encountered transient D1 overload.')
		this.retryAfterSeconds = retryAfterSeconds
	}
}

function checkD1Overload(response: Response) {
	if (
		response.status !== 503 ||
		response.headers.get(transientOverloadHeader) !== d1OverloadHeaderValue
	)
		return
	const retryAfter = response.headers.get('Retry-After')
	const retryAfterSeconds =
		retryAfter && /^\d+$/.test(retryAfter)
			? Math.min(Number(retryAfter), 15)
			: undefined
	void response.body?.cancel().catch(() => {})
	throw new TransientD1ProbeError(retryAfterSeconds)
}

function validateOrigin(origin: string) {
	const resolved = new URL(origin)
	if (resolved.origin !== origin || resolved.protocol !== 'https:') {
		throw new Error(
			'Package probes need an explicitly configured HTTPS origin.',
		)
	}
	return resolved
}

async function readMcpProbe(
	input: ProbeConfig,
	code: string,
	signal: AbortSignal,
) {
	const client = new Client({
		name: 'kody-deploy-package-probe',
		version: '1.0.0',
	})
	const transport = new StreamableHTTPClientTransport(
		new URL('/mcp', input.mcpOrigin),
		{
			requestInit: {
				headers: { authorization: `Bearer ${input.mcpToken}` },
				redirect: 'error',
			},
			fetch: async (resource, init) => {
				const response = await fetch(resource, {
					...init,
					signal: init?.signal
						? AbortSignal.any([signal, init.signal])
						: signal,
				})
				checkD1Overload(response)
				return response
			},
		},
	)
	try {
		await client.connect(transport, { signal, timeout: probeTimeoutMs })
		return readExecuteResult(
			await client.callTool(
				{ name: 'execute', arguments: { code } },
				undefined,
				{ signal, timeout: probeTimeoutMs },
			),
		)
	} finally {
		if (transport.sessionId) {
			await transport.terminateSession().catch(() => {
				console.warn('Could not terminate the deployment probe MCP session.')
			})
		}
		await client.close()
	}
}

async function readApiProbe(
	input: ProbeConfig,
	code: string,
	signal: AbortSignal,
) {
	const url = new URL('/v1/execute', input.apiOrigin)
	if (input.apiOrg) url.searchParams.set('org', input.apiOrg)
	const response = await fetch(url, {
		method: 'POST',
		headers: {
			authorization: `Bearer ${input.apiToken}`,
			'content-type': 'application/json',
		},
		body: JSON.stringify({ code }),
		redirect: 'error',
		signal,
	})
	checkD1Overload(response)
	if (!response.ok) throw new Error(`HTTP ${response.status}`)
	return readExecuteResult(await response.json())
}

function validatePackageProbeConfig(input: ProbeConfig) {
	if (!input.mcpToken || !input.apiToken || input.mcpToken === input.apiToken) {
		throw new Error(
			'Package probes need separate MCP and scoped API credentials.',
		)
	}
	validateOrigin(input.mcpOrigin)
	validateOrigin(input.apiOrigin)
	if (
		!/^kody:@[a-z\d][a-z\d-]*\/[a-z\d][a-z\d-]*(?:\/[a-z\d][a-z\d-]*)*$/i.test(
			input.packageImport,
		)
	) {
		throw new Error('Package probes need a saved package import specifier.')
	}
}

export async function runPackageProbes(
	input: ProbeConfig,
	readers = { mcp: readMcpProbe, api: readApiProbe },
) {
	validatePackageProbeConfig(input)
	const code = `import probe from ${JSON.stringify(input.packageImport)}; export default async () => await probe()`
	const signal = AbortSignal.timeout(probeTimeoutMs)
	const outcomes = await Promise.allSettled(
		(['mcp', 'api'] as const).map(async (lane) => {
			const result = await readers[lane](input, code, signal)
			return result === deploymentProbeResult
		}),
	)
	const failures = (['MCP execute', 'public API execute'] as const).flatMap(
		(lane, index): Array<ProbeFailure> => {
			const result = outcomes[index]
			if (result?.status === 'fulfilled' && result.value) return []
			const overload =
				result?.status === 'rejected' &&
				result.reason instanceof TransientD1ProbeError
					? result.reason
					: undefined
			return [
				{
					lane,
					transientD1Overload: overload !== undefined,
					retryAfterSeconds: overload?.retryAfterSeconds,
				},
			]
		},
	)
	if (failures.length) {
		// Do not log upstream bodies or package names from the synthetic org.
		throw new SavedPackageProbeError(failures)
	}
}

export async function deployPackageProbeConfigFromEnv(
	env = process.env,
	refresh = refreshProductionProbeAccessToken,
) {
	const mcpOrigin = requiredProbeSetting(
		env,
		'DEPLOY_PROBE_MCP_ORIGIN',
		'input',
	)
	const apiOrigin = requiredProbeSetting(
		env,
		'DEPLOY_PROBE_API_ORIGIN',
		'input',
	)
	const apiToken = requiredProbeSetting(env, 'DEPLOY_PROBE_API_TOKEN')
	const packageImport = requiredProbeSetting(env, 'DEPLOY_PROBE_PACKAGE_IMPORT')
	validateOrigin(apiOrigin)
	const config = {
		mcpOrigin,
		apiOrigin,
		apiToken,
		packageImport,
		mcpToken: await refresh(validateOrigin(mcpOrigin), env),
	}
	validatePackageProbeConfig(config)
	return config
}

export async function measurePackageProbe(probe: () => Promise<void>) {
	try {
		await probe()
		return 'pass'
	} catch {
		try {
			await probe()
			return 'passed-on-retry'
		} catch {
			return 'failed-twice'
		}
	}
}

if (isExecutedDirectly(import.meta.url)) {
	const config = await deployPackageProbeConfigFromEnv()
	if (process.argv[2] === '--measure') {
		const outcome = await measurePackageProbe(() => runPackageProbes(config))
		console.log(outcome)
		if (outcome === 'failed-twice') process.exitCode = 1
	} else {
		await runPackageProbes(config)
		console.log('MCP and scoped public API package probes passed.')
	}
}
