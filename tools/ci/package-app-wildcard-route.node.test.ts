import { expect, test, vi } from 'vitest'
import {
	frontRouteOwner,
	packageAppWildcard,
	runtimeRouteOwner,
	switchPackageAppWildcard,
} from './package-app-wildcard-route.ts'

const wildcard = {
	id: '1'.repeat(32),
	pattern: packageAppWildcard,
	script: runtimeRouteOwner as string,
}
const apex = {
	id: '2'.repeat(32),
	pattern: 'kody.run/*',
	script: runtimeRouteOwner,
}

function fixture(routes = [{ ...wildcard }, apex]) {
	const calls: Array<[string, { pattern: string; script: string }?]> = []
	async function request<T>(
		path: string,
		body?: { pattern: string; script: string },
	) {
		calls.push([path, body])
		if (!body) return routes.map((route) => ({ ...route })) as T
		const route = routes.find(
			(route) => path === '/workers/routes/' + route.id,
		)!
		Object.assign(route, body)
		return { ...route } as T
	}
	return { request, routes, calls }
}

test('cutover and rollback each update one existing route in place', async () => {
	const { request, routes, calls } = fixture()
	const verify = vi.fn(async () => {})
	await switchPackageAppWildcard({ request, to: frontRouteOwner, verify })
	await switchPackageAppWildcard({ request, to: runtimeRouteOwner, verify })
	expect(verify).toHaveBeenCalledTimes(2)
	expect(calls.filter(([, body]) => Boolean(body))).toEqual([
		[
			'/workers/routes/' + wildcard.id,
			{ pattern: packageAppWildcard, script: frontRouteOwner },
		],
		[
			'/workers/routes/' + wildcard.id,
			{ pattern: packageAppWildcard, script: runtimeRouteOwner },
		],
	])
	expect(routes).toEqual([wildcard, apex])
})

test('a failed canary or an ownership change during verification never writes', async () => {
	const { request, routes, calls } = fixture()
	await expect(
		switchPackageAppWildcard({
			request,
			to: frontRouteOwner,
			verify: async () => {
				throw Error('unhealthy')
			},
		}),
	).rejects.toThrow('unhealthy')
	await expect(
		switchPackageAppWildcard({
			request,
			to: frontRouteOwner,
			verify: async () => {
				routes[0]!.script = frontRouteOwner
			},
		}),
	).rejects.toThrow('changed during verification')
	expect(calls.every(([, body]) => !body)).toBe(true)
})

test.each([
	{ routes: [] },
	{ routes: [{ ...wildcard, script: 'unexpected' }] },
	{ routes: [wildcard, wildcard] },
])(
	'refuses missing, unknown, or ambiguous wildcard routes ($routes)',
	async ({ routes }) => {
		const { request, calls } = fixture(routes)
		const verify = vi.fn(async () => {})
		await expect(
			switchPackageAppWildcard({ request, to: frontRouteOwner, verify }),
		).rejects.toThrow('Expected one')
		expect(verify).not.toHaveBeenCalled()
		expect(calls).toHaveLength(1)
	},
)
