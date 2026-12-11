import { readFileSync } from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export type CloudflareZoneRoute = {
	pattern: string
	script?: string | null
}

export type StatusWorkerConfig = {
	workerName: string
	canonicalDomain: string
	customDomains: Array<string>
}

export type CustomDomainHealthResult = {
	hostname: string
	ok: boolean
	status: number | null
	location: string | null
	commit: string | null
	reason:
		| 'ok'
		| 'redirect-shadowed'
		| 'http-status'
		| 'invalid-json'
		| 'unexpected-body'
		| 'commit-mismatch'
		| 'network-error'
	detail?: string
}

export type ZoneRouteCheckResult =
	| { hostname: string; status: 'ok'; zone: string }
	| { hostname: string; status: 'skipped'; zone: string; reason: string }
	| {
			hostname: string
			status: 'shadowed'
			zone: string
			shadowing: Array<{ pattern: string; script: string | null }>
	  }

/**
 * Strip single-line comments, block comments, and trailing commas from JSONC
 * while preserving strings (including URLs containing `//`).
 */
export function stripJsonc(raw: string): string {
	let out = ''
	let inString = false
	let escaped = false
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i]!
		const next = raw[i + 1]
		if (inString) {
			out += ch
			if (escaped) {
				escaped = false
			} else if (ch === '\\') {
				escaped = true
			} else if (ch === '"') {
				inString = false
			}
			continue
		}
		if (ch === '"') {
			inString = true
			out += ch
			continue
		}
		if (ch === '/' && next === '/') {
			i += 2
			while (i < raw.length && raw[i] !== '\n') i += 1
			if (i < raw.length) out += '\n'
			continue
		}
		if (ch === '/' && next === '*') {
			i += 2
			while (i + 1 < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) {
				i += 1
			}
			i += 1
			continue
		}
		out += ch
	}
	return out.replace(/,(\s*[}\]])/g, '$1')
}

export function parseStatusCustomDomains(rawJsonc: string): StatusWorkerConfig {
	const parsed = JSON.parse(stripJsonc(rawJsonc)) as {
		name?: unknown
		routes?: unknown
		vars?: { STATUS_PAGE_URL?: unknown }
	}
	const workerName = typeof parsed.name === 'string' ? parsed.name.trim() : ''
	if (!workerName) {
		throw new Error('packages/status/wrangler.jsonc is missing worker "name"')
	}
	const routes = Array.isArray(parsed.routes) ? parsed.routes : []
	const customDomains: Array<string> = []
	for (const route of routes) {
		if (!route || typeof route !== 'object') continue
		const entry = route as { pattern?: unknown; custom_domain?: unknown }
		if (entry.custom_domain === true && typeof entry.pattern === 'string') {
			const host = entry.pattern.trim().toLowerCase()
			if (host) customDomains.push(host)
		}
	}
	const rawStatusUrl =
		typeof parsed.vars?.STATUS_PAGE_URL === 'string'
			? parsed.vars.STATUS_PAGE_URL.trim()
			: ''
	const canonicalDomain = rawStatusUrl
		? new URL(rawStatusUrl).hostname.toLowerCase()
		: (customDomains[0] ?? '')
	return { workerName, canonicalDomain, customDomains }
}

function splitRoutePattern(pattern: string): {
	scheme: 'http' | 'https' | null
	hostPattern: string
	pathPattern: string
} {
	const trimmed = pattern.trim()
	let scheme: 'http' | 'https' | null = null
	let rest = trimmed
	if (/^https:\/\//i.test(rest)) {
		scheme = 'https'
		rest = rest.slice('https://'.length)
	} else if (/^http:\/\//i.test(rest)) {
		scheme = 'http'
		rest = rest.slice('http://'.length)
	}
	const slashIndex = rest.indexOf('/')
	if (slashIndex === -1) {
		return {
			scheme,
			hostPattern: rest.toLowerCase(),
			pathPattern: '/',
		}
	}
	return {
		scheme,
		hostPattern: rest.slice(0, slashIndex).toLowerCase(),
		pathPattern: rest.slice(slashIndex),
	}
}

function hostPatternMatches(hostPattern: string, hostname: string): boolean {
	if (hostPattern === hostname) return true
	if (hostPattern.startsWith('*')) {
		const suffix = hostPattern.slice(1)
		return suffix.length > 0 && hostname.endsWith(suffix)
	}
	return false
}

function pathPatternCoversHealth(pathPattern: string): boolean {
	if (
		pathPattern === '/*' ||
		pathPattern === '*' ||
		pathPattern === '/health'
	) {
		return true
	}
	if (pathPattern.endsWith('*')) {
		const prefix = pathPattern.slice(0, -1)
		return '/health'.startsWith(prefix)
	}
	return false
}

/**
 * Detect Cloudflare zone routes that shadow a Worker custom domain.
 *
 * A wildcard zone route (for example `*kody.build/*` -> `kody-domain-redirect`)
 * intercepts requests before Cloudflare invokes a custom domain attached to
 * `kody-status`, unless a more specific exact-host route (`status.kody.build/*`
 * -> `kody-status`) overrides it.
 */
export function findShadowingZoneRoutes(input: {
	hostname: string
	workerName: string
	routes: Array<CloudflareZoneRoute>
}): Array<{ pattern: string; script: string | null }> {
	const hostname = input.hostname.trim().toLowerCase()
	const hasExactWorkerRoute = input.routes.some((route) => {
		const { scheme, hostPattern, pathPattern } = splitRoutePattern(
			route.pattern,
		)
		return (
			scheme !== 'http' &&
			hostPattern === hostname &&
			pathPatternCoversHealth(pathPattern) &&
			route.script === input.workerName
		)
	})
	if (hasExactWorkerRoute) return []

	const shadowing: Array<{ pattern: string; script: string | null }> = []
	for (const route of input.routes) {
		const { scheme, hostPattern, pathPattern } = splitRoutePattern(
			route.pattern,
		)
		if (scheme === 'http') continue
		if (!hostPatternMatches(hostPattern, hostname)) continue
		if (!pathPatternCoversHealth(pathPattern)) continue
		const script = route.script ?? null
		if (script === input.workerName) continue
		shadowing.push({ pattern: route.pattern, script })
	}
	return shadowing
}

export function apexZoneForHostname(hostname: string): string {
	const parts = hostname.trim().toLowerCase().split('.').filter(Boolean)
	if (parts.length <= 2) return parts.join('.')
	return parts.slice(-2).join('.')
}

export async function checkZoneRoutesForDomain(input: {
	hostname: string
	workerName: string
	apiToken: string
	fetchFn?: typeof fetch
}): Promise<ZoneRouteCheckResult> {
	const fetchFn = input.fetchFn ?? fetch
	const zone = apexZoneForHostname(input.hostname)
	const headers = {
		Authorization: `Bearer ${input.apiToken}`,
		Accept: 'application/json',
	}
	try {
		const zonesRes = await fetchFn(
			`https://api.cloudflare.com/client/v4/zones?name=${encodeURIComponent(zone)}`,
			{ headers },
		)
		if (zonesRes.status === 401 || zonesRes.status === 403) {
			return {
				hostname: input.hostname,
				status: 'skipped',
				zone,
				reason: `Cloudflare API token cannot read zone "${zone}" (HTTP ${zonesRes.status})`,
			}
		}
		if (!zonesRes.ok) {
			return {
				hostname: input.hostname,
				status: 'skipped',
				zone,
				reason: `Cloudflare zone lookup failed for "${zone}" (HTTP ${zonesRes.status})`,
			}
		}
		const zonesJson = (await zonesRes.json()) as {
			result?: Array<{ id?: string }>
		}
		const zoneId = zonesJson.result?.[0]?.id
		if (!zoneId) {
			return {
				hostname: input.hostname,
				status: 'skipped',
				zone,
				reason: `Zone "${zone}" not visible to this API token`,
			}
		}

		const routesRes = await fetchFn(
			`https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zoneId)}/workers/routes`,
			{ headers },
		)
		if (routesRes.status === 401 || routesRes.status === 403) {
			return {
				hostname: input.hostname,
				status: 'skipped',
				zone,
				reason: `Cloudflare API token cannot read worker routes for "${zone}" (HTTP ${routesRes.status})`,
			}
		}
		if (!routesRes.ok) {
			return {
				hostname: input.hostname,
				status: 'skipped',
				zone,
				reason: `Cloudflare worker routes lookup failed for "${zone}" (HTTP ${routesRes.status})`,
			}
		}
		const routesJson = (await routesRes.json()) as {
			result?: Array<CloudflareZoneRoute>
		}
		const shadowing = findShadowingZoneRoutes({
			hostname: input.hostname,
			workerName: input.workerName,
			routes: routesJson.result ?? [],
		})
		if (shadowing.length > 0) {
			return { hostname: input.hostname, status: 'shadowed', zone, shadowing }
		}
		return { hostname: input.hostname, status: 'ok', zone }
	} catch (error) {
		return {
			hostname: input.hostname,
			status: 'skipped',
			zone,
			reason: error instanceof Error ? error.message : String(error),
		}
	}
}

type RawHttpResponse = {
	status: number
	location: string | null
	bodyText: string
}

function httpsGetNoRedirect(
	url: string,
	timeoutMs: number,
): Promise<RawHttpResponse> {
	return new Promise((resolve, reject) => {
		const req = https.get(
			url,
			{
				headers: { Accept: 'application/json' },
				timeout: timeoutMs,
			},
			(res) => {
				const chunks: Array<Buffer> = []
				res.on('data', (chunk: Buffer | string) => {
					chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
				})
				res.on('end', () => {
					const rawLocation = res.headers.location
					const location = Array.isArray(rawLocation)
						? (rawLocation[0] ?? null)
						: (rawLocation ?? null)
					resolve({
						status: res.statusCode ?? 0,
						location,
						bodyText: Buffer.concat(chunks).toString('utf8'),
					})
				})
				res.on('error', reject)
			},
		)
		req.on('timeout', () => {
			req.destroy(new Error(`Request timed out after ${timeoutMs}ms`))
		})
		req.on('error', reject)
	})
}

export async function checkCustomDomainHealth(input: {
	hostname: string
	expectedCommit: string
	expectedRedirectTarget?: string
	fetchFn?: typeof fetch
	timeoutMs?: number
}): Promise<CustomDomainHealthResult> {
	const url = `https://${input.hostname}/health`
	const timeoutMs = input.timeoutMs ?? 10_000
	try {
		let status: number
		let location: string | null
		let bodyText: string
		if (input.fetchFn) {
			const response = await input.fetchFn(url, {
				method: 'GET',
				redirect: 'manual',
				headers: { Accept: 'application/json' },
				signal: AbortSignal.timeout(timeoutMs),
			})
			status = response.status
			location = response.headers.get('location')
			bodyText = await response.text()
		} else {
			const raw = await httpsGetNoRedirect(url, timeoutMs)
			status = raw.status
			location = raw.location
			bodyText = raw.bodyText
		}
		if (input.expectedRedirectTarget) {
			if (status === 308 && location === input.expectedRedirectTarget) {
				return {
					hostname: input.hostname,
					ok: true,
					status,
					location,
					commit: null,
					reason: 'ok',
				}
			}
			return {
				hostname: input.hostname,
				ok: false,
				status,
				location,
				commit: null,
				reason:
					status >= 300 && status < 400 ? 'redirect-shadowed' : 'http-status',
				detail: `Expected HTTP 308 redirect to ${input.expectedRedirectTarget}, got HTTP ${status} (Location: ${location ?? 'none'})`,
			}
		}
		if (status >= 300 && status < 400) {
			return {
				hostname: input.hostname,
				ok: false,
				status,
				location,
				commit: null,
				reason: 'redirect-shadowed',
				detail: `Received HTTP ${status} redirect to ${location ?? '(no Location header)'} instead of status worker /health; check for a wildcard Cloudflare zone route shadowing ${input.hostname}`,
			}
		}
		if (status !== 200) {
			return {
				hostname: input.hostname,
				ok: false,
				status,
				location,
				commit: null,
				reason: 'http-status',
				detail: bodyText.slice(0, 300),
			}
		}
		let parsed: unknown
		try {
			parsed = JSON.parse(bodyText)
		} catch {
			return {
				hostname: input.hostname,
				ok: false,
				status,
				location: null,
				commit: null,
				reason: 'invalid-json',
				detail: bodyText.slice(0, 300),
			}
		}
		const record =
			parsed && typeof parsed === 'object'
				? (parsed as { ok?: unknown; commit?: unknown })
				: null
		const commit = typeof record?.commit === 'string' ? record.commit : null
		if (record?.ok !== true) {
			return {
				hostname: input.hostname,
				ok: false,
				status,
				location: null,
				commit,
				reason: 'unexpected-body',
				detail: bodyText.slice(0, 300),
			}
		}
		if (commit !== input.expectedCommit) {
			return {
				hostname: input.hostname,
				ok: false,
				status,
				location: null,
				commit,
				reason: 'commit-mismatch',
				detail: `expected ${input.expectedCommit}, got ${commit ?? 'null'}`,
			}
		}
		return {
			hostname: input.hostname,
			ok: true,
			status,
			location: null,
			commit,
			reason: 'ok',
		}
	} catch (error) {
		return {
			hostname: input.hostname,
			ok: false,
			status: null,
			location: null,
			commit: null,
			reason: 'network-error',
			detail: error instanceof Error ? error.message : String(error),
		}
	}
}

async function sleep(ms: number) {
	await new Promise((resolve) => setTimeout(resolve, ms))
}

async function main() {
	const repoRoot = path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		'..',
		'..',
	)
	const wranglerPath = path.join(repoRoot, 'packages/status/wrangler.jsonc')
	const { workerName, canonicalDomain, customDomains } =
		parseStatusCustomDomains(readFileSync(wranglerPath, 'utf8'))
	if (customDomains.length === 0) {
		throw new Error(
			'No custom_domain routes found in packages/status/wrangler.jsonc',
		)
	}

	const expectedCommit = process.env.EXPECTED_COMMIT_SHA?.trim() ?? ''
	if (!expectedCommit) {
		throw new Error('EXPECTED_COMMIT_SHA is required')
	}

	const apiToken = process.env.CLOUDFLARE_API_TOKEN?.trim()
	if (apiToken) {
		let zoneShadowFound = false
		for (const hostname of customDomains) {
			const zoneResult = await checkZoneRoutesForDomain({
				hostname,
				workerName,
				apiToken,
			})
			if (zoneResult.status === 'shadowed') {
				zoneShadowFound = true
				console.error(
					`status-zone-route-shadowed: ${hostname} (zone ${zoneResult.zone}) is shadowed by ${JSON.stringify(zoneResult.shadowing)}. Add an explicit "${hostname}/*" -> "${workerName}" route.`,
				)
			} else if (zoneResult.status === 'skipped') {
				console.log(
					`status-zone-route-check-skipped: ${hostname} (${zoneResult.reason})`,
				)
			} else {
				console.log(
					`status-zone-route-ok: ${hostname} (zone ${zoneResult.zone})`,
				)
			}
		}
		if (zoneShadowFound) {
			process.exit(1)
		}
	}

	const attempts = Number(process.env.STATUS_HEALTH_ATTEMPTS ?? '20')
	const delaySeconds = Number(process.env.STATUS_HEALTH_DELAY_SECONDS ?? '3')
	const pending = new Set(customDomains)
	const lastResults = new Map<string, CustomDomainHealthResult>()

	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		console.log(
			`Attempt ${attempt}/${attempts} checking ${[...pending].join(', ')}`,
		)
		for (const hostname of [...pending]) {
			const expectedRedirectTarget =
				hostname !== canonicalDomain
					? `https://${canonicalDomain}/health`
					: undefined
			const result = await checkCustomDomainHealth({
				hostname,
				expectedCommit,
				expectedRedirectTarget,
			})
			lastResults.set(hostname, result)
			if (result.ok) {
				console.log(`status-healthcheck-ok: https://${hostname}/health`, {
					commit: result.commit,
				})
				pending.delete(hostname)
			} else {
				console.error(
					`status-healthcheck-retry: https://${hostname}/health`,
					result,
				)
			}
		}
		if (pending.size === 0) {
			return
		}
		if (attempt < attempts) {
			await sleep(delaySeconds * 1000)
		}
	}

	console.error(
		`Status worker custom-domain healthcheck failed after ${attempts} attempts:`,
		Object.fromEntries(lastResults),
	)
	process.exit(1)
}

if (
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	await main()
}
