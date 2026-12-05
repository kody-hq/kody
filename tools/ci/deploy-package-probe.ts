import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { readExecuteResult } from '../control-kody/mcp-tool-result.ts'
import { isExecutedDirectly } from '../node-runtime.ts'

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
			fetch: (resource, init) =>
				fetch(resource, {
					...init,
					signal: init?.signal
						? AbortSignal.any([signal, init.signal])
						: signal,
				}),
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
	if (!response.ok) throw new Error(`HTTP ${response.status}`)
	return readExecuteResult(await response.json())
}

export function validatePackageProbeConfig(input: ProbeConfig) {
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
	const failed = (['MCP execute', 'public API execute'] as const).filter(
		(_, index) => {
			const result = outcomes[index]
			return result?.status !== 'fulfilled' || !result.value
		},
	)
	if (failed.length) {
		// Do not log upstream bodies or package names from the synthetic org.
		throw new Error(`Saved-package probe failed: ${failed.join(', ')}.`)
	}
}

export function deployPackageProbeConfigFromEnv() {
	const env = process.env
	return {
		mcpOrigin: env.DEPLOY_PROBE_MCP_ORIGIN ?? '',
		apiOrigin: env.DEPLOY_PROBE_API_ORIGIN ?? '',
		mcpToken: env.DEPLOY_PROBE_MCP_TOKEN ?? '',
		apiToken: env.DEPLOY_PROBE_API_TOKEN ?? '',
		packageImport: env.DEPLOY_PROBE_PACKAGE_IMPORT ?? '',
	}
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
	const config = deployPackageProbeConfigFromEnv()
	if (process.argv[2] === '--measure') {
		validatePackageProbeConfig(config)
		const outcome = await measurePackageProbe(() => runPackageProbes(config))
		console.log(outcome)
		if (outcome === 'failed-twice') process.exitCode = 1
	} else {
		await runPackageProbes(config)
		console.log('MCP and scoped public API package probes passed.')
	}
}
