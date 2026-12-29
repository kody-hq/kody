import { readFile } from 'node:fs/promises'
import { writeGeneratedConfig } from './write-generated-config.ts'
import path from 'node:path'
import { defaultE2eWebServerPort } from './check-stale-local-migrations.ts'
import { parseJsonc } from './ci/resource-utils.ts'

type JsonRecord = Record<string, unknown>

const localOriginDevVarKeys = [
	'FILE_STORAGE_PURCHASES_ENABLED',
	'FILES_INCLUDED_BYTES',
	'FILES_COLLABORATION_ENABLED',
	'WRANGLER_IS_LOCAL_DEV',
	'CLOUDFLARE_API_BASE_URL',
	'CLOUDFLARE_API_TOKEN',
	'CLOUDFLARE_ACCOUNT_ID',
	'CLOUDFLARE_API_SOURCE_SNAPSHOTS',
	'APP_BASE_URL',
	'USER_EMAIL_DOMAIN',
	'SYSTEM_EMAIL_DOMAIN',
] as const

/**
 * Non-secret process-env values Vite's Cloudflare plugin reads from Wrangler
 * `vars`, not from the Vite process environment, so they must be written into
 * `vars` for local `vite serve`. Secrets stay in `packages/worker/.env` /
 * `.dev.vars` next to the generated config.
 */
export function collectLocalOriginDevVars(
	env: NodeJS.ProcessEnv,
	port?: string,
) {
	const vars: Record<string, string> = {
		WRANGLER_IS_LOCAL_DEV: env.WRANGLER_IS_LOCAL_DEV?.trim() || 'true',
	}
	if (!env.APP_BASE_URL?.trim() && port) {
		vars.APP_BASE_URL = `http://localhost:${port}`
	}
	const skipLiveCloudflareToken = env.SKIP_CLOUDFLARE_MOCK?.trim() === '1'
	for (const key of localOriginDevVarKeys) {
		if (key === 'WRANGLER_IS_LOCAL_DEV') continue
		if (key === 'CLOUDFLARE_API_TOKEN' && skipLiveCloudflareToken) continue
		const value = env[key]?.trim()
		if (value) vars[key] = value
	}
	// Only the isolated E2E runner may inject a disposable provider simulator.
	if (
		env.KODY_E2E_WEB_SERVER === '1' &&
		env.CLOUDFLARE_ENV === 'test' &&
		env.KODY_E2E_STRIPE_TOKEN?.startsWith('sk_test_e2e_')
	) {
		const stripe = new URL(env.STRIPE_API_BASE_URL ?? '')
		if (stripe.protocol !== 'http:' || stripe.hostname !== '127.0.0.1')
			throw new Error('E2E Stripe must use loopback')
		vars.STRIPE_API_BASE_URL = stripe.origin
		vars.STRIPE_SECRET_KEY = env.KODY_E2E_STRIPE_TOKEN
		vars.STRIPE_WEBHOOK_SECRET = 'whsec_' + env.KODY_E2E_STRIPE_TOKEN
	}
	// Playwright e2e uses CLOUDFLARE_ENV=test. Keep SENTRY_ENVIRONMENT pinned so
	// a developer .env cannot retag deliberate faults as production; the options
	// builder also drops any DSN when environment is `test`. Empty SENTRY_DSN
	// here loses to .env secrets when that key is set — `.dev.vars.test` and the
	// options guard cover that path.
	if (env.KODY_E2E_WEB_SERVER === '1' && env.CLOUDFLARE_ENV === 'test') {
		vars.SENTRY_ENVIRONMENT = 'test'
		vars.SENTRY_DSN = ''
	}
	return vars
}

function asRecord(value: unknown): JsonRecord {
	return value && typeof value === 'object' ? (value as JsonRecord) : {}
}

/** Default generated config next to the committed wrangler jsonc. */
const localDevGeneratedConfigBasename = 'wrangler-local-dev.generated.json'

function e2ePortSuffix(env: NodeJS.ProcessEnv): string {
	const port = env.PLAYWRIGHT_PORT?.trim()
	if (!port || port === defaultE2eWebServerPort || !/^\d+$/.test(port)) {
		return ''
	}
	return `-${port}`
}

/**
 * E2E webServer writes a separate basename (scoped by `PLAYWRIGHT_PORT` for
 * non-default ports) so concurrent Playwright servers and `dev:ensure` Vite do
 * not overwrite each other's generated bindings (#3731).
 */
export function localGeneratedConfigBasename(
	env: NodeJS.ProcessEnv = process.env,
) {
	return env.KODY_E2E_WEB_SERVER === '1'
		? `wrangler-local-e2e${e2ePortSuffix(env)}.generated.json`
		: localDevGeneratedConfigBasename
}

/**
 * Vite stores its dev-server lock with the dependency cache. Scope the E2E
 * cache dir by `PLAYWRIGHT_PORT` for non-default ports so parallel Playwright
 * servers in the same checkout do not contend on one cache directory.
 */
export function localE2eViteCacheDir(env: NodeJS.ProcessEnv = process.env) {
	return `node_modules/.vite-e2e${e2ePortSuffix(env)}`
}

export async function writeLocalOriginDevConfig({
	originConfigPath,
	envName,
	vars,
	generatedBasename = localDevGeneratedConfigBasename,
	dropAlwaysRemoteBindings = [],
}: {
	originConfigPath: string
	envName: string
	vars: Record<string, string>
	generatedBasename?: string
	/**
	 * Always-remote Wrangler keys to omit from the selected env for local
	 * `vite serve` (same idea as `writeLocalSiblingDevConfig`). Production and
	 * preview deploy configs are untouched; only the generated local file
	 * drops these. Origin `ARTIFACTS` must be dropped so `packageSave` can
	 * fall through to the mock Artifacts REST client instead of failing with
	 * "Binding ARTIFACTS needs to be run remotely".
	 */
	dropAlwaysRemoteBindings?: ReadonlyArray<string>
}) {
	const sourceText = await readFile(originConfigPath, 'utf8')
	const config = parseJsonc<JsonRecord>(sourceText)
	const envs = config.env
	if (!envs || typeof envs !== 'object') {
		throw new Error(`${originConfigPath} is missing "env".`)
	}
	const originEnv = (envs as JsonRecord)[envName]
	if (!originEnv || typeof originEnv !== 'object') {
		throw new Error(`${originConfigPath} is missing "env.${envName}".`)
	}
	const envRecord = originEnv as JsonRecord
	for (const binding of dropAlwaysRemoteBindings) {
		delete envRecord[binding]
	}
	envRecord.vars = {
		...asRecord(envRecord.vars),
		...vars,
	}
	config.vars = {
		...asRecord(config.vars),
		...vars,
	}

	const outputPath = path.join(
		path.dirname(originConfigPath),
		generatedBasename,
	)
	await writeGeneratedConfig(
		outputPath,
		`${JSON.stringify(config, null, '\t')}\n`,
	)
	return outputPath
}
