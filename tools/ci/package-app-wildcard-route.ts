import {
	waitForPackageAppFront,
	verifyPackageAppServingFront,
} from './package-app-release.ts'
import { cloudflareApiRequest } from './resource-utils.ts'
import { isExecutedDirectly } from '../node-runtime.ts'

export const packageAppWildcard = '*.kody.run/*'
export const runtimeRouteOwner = 'kody-runtime'
export const frontRouteOwner = 'kody-package-app-front'
const zone = 'kody.run'
type Route = { id: string; pattern: string; script: string }
type RouteOwner = typeof runtimeRouteOwner | typeof frontRouteOwner
type RouteUpdate = { pattern: string; script: string }
type ZoneRequest = <T>(path: string, body?: RouteUpdate) => Promise<T>

export function findPackageAppWildcard(
	routes: Array<Route>,
	allowMissing = false,
) {
	const matches = routes.filter(({ pattern }) => pattern === packageAppWildcard)
	if (matches.length === 0 && allowMissing) return undefined
	const route = matches[0]
	if (
		matches.length !== 1 ||
		!route?.id ||
		!/^[a-f0-9]{32}$/.test(route.id) ||
		(route.script !== runtimeRouteOwner && route.script !== frontRouteOwner)
	)
		throw new Error(
			'Expected one *.kody.run/* route owned by kody-runtime or kody-package-app-front.',
		)
	return route
}

export async function switchPackageAppWildcard(input: {
	request: ZoneRequest
	to: RouteOwner
	verify: () => Promise<void>
}) {
	const read = async () =>
		findPackageAppWildcard(
			await input.request<Array<Route>>('/workers/routes'),
		)!
	const before = await read()
	if (before.script === input.to) {
		console.log(`${packageAppWildcard} already targets ${input.to}.`)
		return
	}
	await input.verify()
	const current = await read()
	if (current.id !== before.id || current.script !== before.script)
		throw new Error(
			'Wildcard route changed during verification; no update attempted.',
		)
	await input.request<Route>('/workers/routes/' + current.id, {
		pattern: packageAppWildcard,
		script: input.to,
	})
	const after = await read()
	if (after.id !== before.id || after.script !== input.to)
		throw new Error(
			'Wildcard route update could not be verified. Check the live route before retrying.',
		)
	console.log(
		`${packageAppWildcard}: ${before.script} → ${after.script} (${after.id}).`,
	)
}

async function main() {
	const operation = process.argv[2]
	const {
		CLOUDFLARE_ACCOUNT_ID: accountId,
		CLOUDFLARE_API_TOKEN: apiToken,
		PACKAGE_APP_ZONE_ID: configuredZoneId,
	} = process.env
	if (!accountId || !apiToken)
		throw new Error(
			'Expected the production Cloudflare account and deploy credential.',
		)
	const api: ZoneRequest = async <T>(path: string, body?: RouteUpdate) => {
		const response = await fetch(
			`https://api.cloudflare.com/client/v4${path}`,
			{
				method: body ? 'PUT' : 'GET',
				headers: {
					Authorization: `Bearer ${apiToken}`,
					...(body ? { 'Content-Type': 'application/json' } : {}),
				},
				body: body ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(20_000),
			},
		)
		const payload = (await response.json()) as {
			success?: boolean
			result?: T
		} | null
		if (
			!response.ok ||
			payload?.success !== true ||
			payload.result === undefined
		)
			throw new Error(
				`Cloudflare zone request failed: ${response.status} ${path}`,
			)
		return payload.result
	}
	type Zone = { id: string; name: string; account?: { id: string } }
	if (configuredZoneId && !/^[a-f0-9]{32}$/.test(configuredZoneId))
		throw new Error('Invalid package-app zone ID.')
	const zones = configuredZoneId
		? [await api<Zone>('/zones/' + configuredZoneId)]
		: await api<Array<Zone>>(
				'/zones?' +
					new URLSearchParams({ name: zone, 'account.id': accountId }),
			)
	const zoneInfo = zones.length === 1 ? zones[0] : undefined
	if (
		zoneInfo?.name !== zone ||
		zoneInfo.account?.id !== accountId ||
		!/^[a-f0-9]{32}$/.test(zoneInfo.id)
	)
		throw new Error('Expected the kody.run zone in the production account.')
	const request: ZoneRequest = (path, body) =>
		api('/zones/' + zoneInfo.id + path, body)

	if (operation === 'read' || operation === 'read-bootstrap') {
		const route = findPackageAppWildcard(
			await request<Array<Route>>('/workers/routes'),
			operation === 'read-bootstrap',
		)
		console.log(route?.script ?? runtimeRouteOwner)
		return
	}
	if (
		operation !== 'route-package-app-front' &&
		operation !== 'rollback-package-app-front-route'
	)
		throw new Error('Unknown package-app route operation.')
	if (
		process.env.GITHUB_ACTIONS !== 'true' ||
		process.env.GITHUB_REF !== 'refs/heads/main' ||
		process.env.PRODUCTION_WORKER_OPERATION !== operation
	)
		throw new Error(
			'Route changes require the approved production Worker operation.',
		)
	const to =
		operation === 'route-package-app-front'
			? frontRouteOwner
			: runtimeRouteOwner
	const account = { accountId, apiToken }
	await switchPackageAppWildcard({
		request,
		to,
		async verify() {
			if (to === runtimeRouteOwner) {
				const routes = await request<Array<Route>>('/workers/routes')
				if (
					!routes.some(
						(route) =>
							route.pattern === 'kody.run/*' &&
							route.script === runtimeRouteOwner,
					)
				)
					throw new Error(
						'Expected the kody.run apex to remain on kody-runtime.',
					)
				return
			}
			const commit = process.env.EXPECTED_PACKAGE_APP_FRONT_COMMIT
			if (
				process.env.KODY_DEPLOY_PACKAGE_APP_FRONT !== 'true' ||
				!commit ||
				commit !== process.env.GITHUB_SHA ||
				!/^[a-f0-9]{40}$/.test(commit)
			)
				throw new Error(
					'Cutover requires the release flag and an explicitly approved canary commit matching current main.',
				)
			const subdomain = await cloudflareApiRequest<{ subdomain: string }>({
				...account,
				pathname: '/workers/subdomain',
			})
			if (
				!subdomain.result?.subdomain ||
				!/^[a-z0-9-]+$/.test(subdomain.result.subdomain)
			)
				throw new Error('Expected a Workers.dev subdomain for the canary.')
			await waitForPackageAppFront(
				`https://kody-package-app-front-canary.${subdomain.result.subdomain}.workers.dev`,
				commit,
				{ checkHealthOnly: true },
			)
			await verifyPackageAppServingFront(account, commit, [
				'COOKIE_SECRET',
				'CLOUDFLARE_API_TOKEN',
			])
		},
	})
}

if (isExecutedDirectly(import.meta.url)) await main()
