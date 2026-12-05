import { spawnSync } from 'node:child_process'
import sodium from 'libsodium-wrappers'

const secretPrefix = 'DEPLOY_PROBE_MCP_'
const secretsPath = '/repos/kody-hq/kody/environments/production/secrets'
const oauthTimeout = 15_000

type ProbeOAuthClient = { client_id: string; client_secret: string }

export function requiredProbeSetting(
	env: NodeJS.ProcessEnv,
	name: string,
	kind = 'secret',
) {
	const value = env[name]?.trim()
	if (!value) throw new Error(`Missing production ${kind}: ${name}.`)
	return value
}

export async function exchangeProbeOAuth(
	origin: URL,
	client: ProbeOAuthClient,
	grant: Record<string, string>,
	fetcher: typeof fetch = fetch,
) {
	const response = await fetcher(new URL('/oauth/token', origin), {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			...grant,
			...client,
			resource: new URL('/mcp', origin).href,
		}),
		redirect: 'error',
		signal: AbortSignal.timeout(oauthTimeout),
	}).catch(() => {
		throw new Error('Production MCP OAuth token exchange could not reach Kody.')
	})
	if (!response.ok)
		throw new Error(
			`Production MCP OAuth token exchange failed (HTTP ${response.status}).`,
		)
	const tokens = (await response.json().catch(() => null)) as {
		access_token?: unknown
		refresh_token?: unknown
	} | null
	if (typeof tokens?.access_token !== 'string' || !tokens.access_token)
		throw new Error(
			'Production MCP OAuth response did not contain an access token.',
		)
	return {
		accessToken: tokens.access_token,
		refreshToken:
			typeof tokens.refresh_token === 'string' && tokens.refresh_token
				? tokens.refresh_token
				: undefined,
	}
}

function githubBot(code: string, params: unknown) {
	const result = spawnSync(
		process.execPath,
		[
			'--import',
			'tsx',
			'packages/cli/src/bin.ts',
			'execute',
			'--org',
			'kody',
			'--credential',
			'github=github-kody-bot',
			'--json',
			'--params-file',
			'-',
			'--code',
			code,
		],
		{
			input: JSON.stringify(params),
			env: {
				...process.env,
				...(process.env.DEPLOY_KODY_API_TOKEN
					? { KODY_API_TOKEN: process.env.DEPLOY_KODY_API_TOKEN }
					: {}),
			},
			encoding: 'utf8',
			stdio: ['pipe', 'pipe', 'ignore'],
			timeout: 30_000,
		},
	)
	if (result.status !== 0)
		throw new Error('Production probe secret write via github-kody-bot failed.')
	const payload = JSON.parse(result.stdout) as {
		isError?: boolean
		structuredContent?: { result?: unknown }
	}
	if (payload.isError)
		throw new Error(
			'Production probe secret request via github-kody-bot failed.',
		)
	return payload.structuredContent?.result
}

export async function storeProductionProbeSecret(name: string, value: string) {
	if (!/^DEPLOY_PROBE_[A-Z_]+$/.test(name))
		throw new Error('Only production probe secrets may be written.')
	const key = githubBot(
		`import request from "kody:@kody/github/request";
		export default async ({path}) => {
			const {status, data} = await request({method: "GET", path});
			return status === 200 ? {key: data.key, key_id: data.key_id} : null;
		};`,
		{ path: `${secretsPath}/public-key` },
	) as { key?: string; key_id?: string } | null
	if (!key?.key || !key.key_id)
		throw new Error(
			'Could not read the production environment secret public key.',
		)
	await sodium.ready
	const base64 = sodium.base64_variants.ORIGINAL
	const sealed = sodium.crypto_box_seal(
		value,
		sodium.from_base64(key.key, base64),
	)
	const status = githubBot(
		`import request from "kody:@kody/github/request";
		export default async ({path, body}) => {
			const dryRun = await request({method: "PUT", path, body, dryRun: true});
			if (dryRun.status !== 0 || !dryRun.dryRun) return null;
			const confirmed = await request({method: "PUT", path, body, confirm: true});
			return confirmed.status;
		};`,
		{
			path: `${secretsPath}/${name}`,
			body: {
				key_id: key.key_id,
				encrypted_value: sodium.to_base64(sealed, base64),
			},
		},
	)
	if (status !== 201 && status !== 204)
		throw new Error(
			`Could not persist production secret ${name} via github-kody-bot.`,
		)
}

export async function refreshProductionProbeAccessToken(
	origin: URL,
	env: NodeJS.ProcessEnv,
	{ fetcher = fetch, persist = storeProductionProbeSecret } = {},
) {
	const client_id = requiredProbeSetting(env, `${secretPrefix}CLIENT_ID`)
	const client_secret = requiredProbeSetting(
		env,
		`${secretPrefix}CLIENT_SECRET`,
	)
	const name = `${secretPrefix}REFRESH_TOKEN`
	const refresh_token = requiredProbeSetting(env, name)
	if (persist === storeProductionProbeSecret)
		requiredProbeSetting(env, 'DEPLOY_KODY_API_TOKEN')
	const tokens = await exchangeProbeOAuth(
		origin,
		{ client_id, client_secret },
		{ grant_type: 'refresh_token', refresh_token },
		fetcher,
	)
	if (tokens.refreshToken && tokens.refreshToken !== refresh_token)
		await persist(name, tokens.refreshToken)
	return tokens.accessToken
}
