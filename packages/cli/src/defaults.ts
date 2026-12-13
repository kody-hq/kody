export const defaultMcpUrl = 'https://kody.codes/mcp'
/** Kody Open API origin; hosts CapabilityProxy for `execute --local`. */
export const defaultApiUrl = 'https://api.kody.codes'
export const apiTokenEnvVar = 'KODY_API_TOKEN'
export const defaultScopes = ['openid', 'profile', 'email'] as const
/**
 * Scopes `execute --local` of saved packages needs together. Mirrors the
 * worker's `localExecuteOrgPermissions` (a worker test keeps them in sync).
 */
export const localExecuteScopes = [
	'app:execute',
	'app:read',
	'email:read',
	'email:send',
	'integration:read',
	'integration:use',
	'job:execute',
	'job:read',
	'memory:read',
	'org:execute',
	'package:execute',
	'package:read',
	'secret:use',
] as const

export const keyringService = 'kody.codes'
/** Long enough to create an account and verify email mid-login. */
export const loginTimeoutMs = 15 * 60 * 1000
export const accessTokenSkewMs = 60_000
export const cliName = '@kodycodes/cli'
/** Fixed loopback port so CIMD can list an exact redirect URI. */
const oauthCallbackPort = 43742
const cliClientIdMetadataPath = '/oauth/cli-client-metadata.json'

export function cliClientMetadataUrl(mcpUrl: string): string {
	return new URL(cliClientIdMetadataPath, mcpUrl).href
}

export function cliRedirectUrl(port: number = oauthCallbackPort): URL {
	return new URL(`http://127.0.0.1:${port}/callback`)
}

const onboardingPath = '/onboarding'

export function onboardingUrl(mcpUrl: string): string {
	return new URL(onboardingPath, mcpUrl).href
}

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function tryParseUrl(value: string): URL | null {
	try {
		return new URL(value)
	} catch {
		return null
	}
}

function isWorkersDevHostname(hostname: string): boolean {
	return hostname.endsWith('.workers.dev')
}

/** Whether a login OAuth bearer may be sent to this API origin. */
export function isPairedApiUrl(
	apiUrl: string = defaultApiUrl,
	mcpUrl: string = defaultMcpUrl,
): boolean {
	const api = tryParseUrl(apiUrl)
	const mcp = tryParseUrl(mcpUrl)
	if (!api || !mcp) return false

	const apiIsLoopback = loopbackHosts.has(api.hostname.toLowerCase())
	const mcpIsLoopback = loopbackHosts.has(mcp.hostname.toLowerCase())
	if (apiIsLoopback && mcpIsLoopback) {
		return (
			['http:', 'https:'].includes(api.protocol) &&
			['http:', 'https:'].includes(mcp.protocol)
		)
	}
	if (api.protocol !== 'https:' || mcp.protocol !== 'https:') return false
	const apiIsWorkersDev = isWorkersDevHostname(api.hostname)
	const mcpIsWorkersDev = isWorkersDevHostname(mcp.hostname)
	if (apiIsWorkersDev || mcpIsWorkersDev) {
		if (!apiIsWorkersDev || !mcpIsWorkersDev) return false
		const apiLabels = api.hostname.toLowerCase().split('.')
		const mcpLabels = mcp.hostname.toLowerCase().split('.')
		return (
			apiLabels.length === mcpLabels.length &&
			apiLabels.slice(1).join('.') === mcpLabels.slice(1).join('.') &&
			apiLabels[0] === `${mcpLabels[0]}-api`
		)
	}
	return api.hostname.toLowerCase() === `api.${mcp.hostname.toLowerCase()}`
}

export function expectedPairedApiOrigin(mcpUrl: string): string {
	const mcp = tryParseUrl(mcpUrl)
	if (!mcp) return 'a paired API origin'
	if (loopbackHosts.has(mcp.hostname.toLowerCase())) {
		return 'a loopback API origin'
	}
	const hostname = mcp.hostname.toLowerCase()
	if (isWorkersDevHostname(hostname)) {
		const labels = hostname.split('.')
		labels[0] = `${labels[0]}-api`
		return `https://${labels.join('.')}`
	}
	return `https://api.${hostname}`
}
