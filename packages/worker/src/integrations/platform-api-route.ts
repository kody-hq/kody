import { parse } from 'tldts'
import { assertPublicHttpsUrl } from '#mcp/events/ssrf.ts'
import { z } from 'zod'
import { credentialHostsAllow } from '#worker/credentials/credential-request.ts'

// Paths are relative to the approved HTTPS origin. Disallow authority,
// userinfo, query strings, fragments, backslashes and encoded path segments.
export const endpointPath = z
	.string()
	.max(512)
	.regex(
		/^\/(?:[a-zA-Z0-9_~-][a-zA-Z0-9_~.-]*\/)*[a-zA-Z0-9_~-][a-zA-Z0-9_~.-]*\/?$/,
		'Use an absolute path on the selected origin, such as /oauth/revoke.',
	)

function serviceDomain(host: string) {
	if (
		host.length > 253 ||
		!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
	)
		return null
	try {
		if (assertPublicHttpsUrl('https://' + host, 'host').hostname !== host)
			return null
	} catch {
		return null
	}
	const { domain, isIcann, isPrivate } = parse(host, {
		allowPrivateDomains: true,
	})
	return isIcann || isPrivate ? domain : null
}

function domainOfPattern(pattern: string) {
	return serviceDomain(pattern.startsWith('*.') ? pattern.slice(2) : pattern)
}

export const apiRouteSchema = z
	.strictObject({
		field: z
			.string()
			.regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
			.refine(
				(key) =>
					![
						'access_token',
						'refresh_token',
						'id_token',
						'client_secret',
					].includes(key),
			)
			.describe('Top-level host or HTTPS origin field.'),
		hosts: z
			.array(
				z
					.string()
					.max(253)
					.refine((host) => !!domainOfPattern(host)),
			)
			.min(1)
			.max(20)
			.describe('Exact DNS names or one tenant label.'),
		path: z.union([z.literal('/'), endpointPath]),
		refreshOnApiHost: z
			.boolean()
			.optional()
			.describe('Renew on an exact API host only.'),
	})
	.refine(
		(route) =>
			new Set(route.hosts).size === route.hosts.length &&
			(!route.refreshOnApiHost ||
				!route.hosts.some((host) => host.startsWith('*.'))),
		'Use unique hosts. Renewal on an API host requires explicit names.',
	)

type ApiRoute = z.infer<typeof apiRouteSchema>

export function apiRouteMatchesIssuer(route: ApiRoute, tokenUrl: string) {
	if (!URL.canParse(tokenUrl)) return false
	const url = new URL(tokenUrl)
	const domain = serviceDomain(url.hostname)
	return (
		!!domain &&
		url.protocol === 'https:' &&
		!url.username &&
		!url.password &&
		!url.port &&
		!/[?#]/.test(tokenUrl) &&
		route.hosts.every((pattern) => domainOfPattern(pattern) === domain)
	)
}

function approvedHost(route: ApiRoute, host: string) {
	// A private suffix inside a wildcard must not cross a registrable domain.
	const domain = serviceDomain(host)
	return (
		!!domain &&
		domainOfPattern(route.hosts[0] ?? '') === domain &&
		credentialHostsAllow(route.hosts, host)
	)
}

// The response can select a host, never a path, protocol, port or credential.
// Compare the spelling before any URL normalization or hostname reduction.
export function apiRouteHost(
	route: ApiRoute,
	response: Record<string, unknown>,
) {
	if (!Object.hasOwn(response, route.field)) return null
	const raw = response[route.field]
	if (typeof raw !== 'string' || raw.length > 262) return null
	const host = raw.startsWith('https://')
		? raw.slice(8).replace(/\/$/, '')
		: raw
	return approvedHost(route, host) ? host : null
}

// The only persisted route is the connection's single approved resource host.
// Recheck against the current operator policy wherever credentials are used.
export function accountHost(route: ApiRoute, hosts: ReadonlyArray<string>) {
	const [host] = hosts
	return hosts.length === 1 && host && approvedHost(route, host) ? host : null
}

export function apiRouteBaseUrl(route: ApiRoute, hosts: ReadonlyArray<string>) {
	const host = accountHost(route, hosts)
	return host ? 'https://' + host + route.path : null
}

export function apiRouteRefreshUrl(
	route: ApiRoute,
	hosts: ReadonlyArray<string>,
	tokenUrl: string,
) {
	const host = accountHost(route, hosts)
	if (!host || !apiRouteMatchesIssuer(route, tokenUrl)) return null
	if (!route.refreshOnApiHost) return tokenUrl
	// Never send client authentication to a tenant-controlled subdomain.
	if (!route.hosts.includes(host)) return null
	const url = new URL(tokenUrl)
	url.hostname = host
	return url.href
}

export function apiRouteConfirmed(
	route: ApiRoute,
	hosts: ReadonlyArray<string>,
	response: Record<string, unknown>,
) {
	const current = accountHost(route, hosts)
	return (
		!!current &&
		(!Object.hasOwn(response, route.field) ||
			apiRouteHost(route, response) === current)
	)
}

export const routeRefusal =
	'The service did not confirm the approved server for this account. Check your account and sign in again.'
