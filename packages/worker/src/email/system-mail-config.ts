export function systemMailConfig(env: Env) {
	return {
		accountId: env.CLOUDFLARE_ACCOUNT_ID,
		apiBaseUrl: env.CLOUDFLARE_API_BASE_URL,
		apiToken: env.CLOUDFLARE_API_TOKEN,
	}
}
