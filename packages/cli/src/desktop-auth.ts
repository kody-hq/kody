import { defaultApiUrl, defaultMcpUrl } from './defaults.js'
import { openUrl } from './open-url.js'
import { loadCredentials } from './store.js'

export async function requestDesktopGrant({
	challenge,
	origin = new URL(defaultMcpUrl).origin,
	fetchFn = fetch,
}: {
	challenge: string
	origin?: string
	fetchFn?: typeof fetch
}) {
	if (!/^[A-Za-z0-9_-]{43}$/.test(challenge))
		throw new Error('Invalid challenge.')
	const target = new URL(origin)
	const production = target.origin === new URL(defaultMcpUrl).origin
	if (
		!production &&
		!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
	)
		throw new Error('Invalid desktop sign-in origin.')
	const mcpUrl = new URL('/mcp', target).href
	const apiUrl = production ? defaultApiUrl : target.origin
	const credentials = loadCredentials(mcpUrl, undefined, undefined, { apiUrl })
	if (
		!credentials?.accessToken.startsWith('kody_at_') ||
		credentials.oidc ||
		new URL(credentials.authorizationServerUrl).origin !== target.origin
	)
		throw new Error('Sign in interactively with the Kody CLI first.')
	const response = await fetchFn(new URL('/desktop/cli-grant', target), {
		method: 'POST',
		redirect: 'error',
		headers: {
			'Content-Type': 'application/json',
			Authorization: `Bearer ${credentials.accessToken}`,
		},
		body: JSON.stringify({ challenge }),
		signal: AbortSignal.timeout(15_000),
	})
	if (!response.ok)
		throw new Error('The saved CLI login cannot sign in to Kody desktop.')
	const { code } = (await response.json()) as { code?: unknown }
	if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code))
		throw new Error('Invalid desktop sign-in grant.')
	return code
}

export async function openDesktopApproval(value: string) {
	const origin = new URL(value).origin
	if (origin !== new URL(defaultMcpUrl).origin) return openUrl(value)
	const link = `kody://cli-login/${Buffer.from(value).toString('base64url')}`
	return (await openUrl(link)) || (await openUrl(value))
}
