import { afterEach, expect, test, vi } from 'vitest'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { packageAppDefinitionSchema } from '#worker/package-registry/types.ts'
import {
	packageAppPrewarmHeader,
	readPackageAppPrewarmRequest,
} from './package-app-prewarm-protocol.ts'
import { prewarmPublishedPackageApp } from './package-app-prewarm.ts'

const loadManifest = vi.hoisted(() => vi.fn())
vi.mock('#worker/package-registry/source.ts', () => ({
	loadServingPackageManifestBySourceId: loadManifest,
}))
vi.mock('#worker/orgs/repo.ts', () => ({
	getOrgById: async () => ({ slug: 'publisher' }),
}))
vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: async () => ({
		name: '@publisher/demo',
		sourceId: 'source',
		hasApp: true,
		isInternetVisible: true,
	}),
}))

const env = {
	COOKIE_SECRET: 'fixture-secret',
	PACKAGE_APP_BASE_URL: 'https://kody.run',
} as Env
const input = {
	env,
	userId: ownerIdFromStored('publisher-id'),
	sourceId: 'source',
	packageId: 'pkg',
	commit: 'current',
}

function serveManifest(prewarm?: boolean, commit = input.commit) {
	loadManifest.mockResolvedValue({
		manifest: {
			kody: {
				app: packageAppDefinitionSchema.parse({ entry: './app.ts', prewarm }),
			},
		},
		source: { published_commit: commit },
	})
}

afterEach(() => {
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

test.each([
	[undefined, 'current'],
	[false, 'current'],
	[true, 'newer'],
] as const)(
	'prewarm %s does not send a request for %s when ineligible',
	async (prewarm, commit) => {
		serveManifest(prewarm, commit)
		const fetch = vi.fn()
		vi.stubGlobal('fetch', fetch)
		await prewarmPublishedPackageApp(input)
		expect(fetch).not.toHaveBeenCalled()
	},
)

test('sends an expiring prewarm for the canonical host without following redirects', async () => {
	vi.useFakeTimers()
	serveManifest(true)
	const fetch = vi.fn(
		async (_url: string, _init: RequestInit) =>
			new Response(null, { status: 204 }),
	)
	vi.stubGlobal('fetch', fetch)
	await prewarmPublishedPackageApp(input)
	expect(fetch).toHaveBeenCalledOnce()
	const [url, init] = fetch.mock.calls[0]!
	expect(url).toBe('https://demo--publisher.kody.run/-/health')
	expect(init.redirect).toBe('manual')
	const request = new Request(url, init)
	expect(await readPackageAppPrewarmRequest(env, request)).toEqual({
		packageId: 'pkg',
		commit: 'current',
	})
	expect(
		await readPackageAppPrewarmRequest(
			env,
			new Request(url.replace('demo--', 'other--'), init),
		),
	).toBeNull()
	const headers = new Headers(init.headers)
	headers.set(
		packageAppPrewarmHeader,
		headers.get(packageAppPrewarmHeader)!.replace('.current.', '.old.'),
	)
	expect(
		await readPackageAppPrewarmRequest(
			env,
			new Request(url, { ...init, headers }),
		),
	).toBeNull()
	vi.setSystemTime(Date.now() + 60_000)
	expect(await readPackageAppPrewarmRequest(env, request)).toBeNull()
})
