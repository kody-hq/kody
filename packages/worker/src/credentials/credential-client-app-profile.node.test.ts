import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { RequestContext } from '@kody-internal/shared/request-context.ts'
import type * as CloudflareWorkers from 'cloudflare:workers'
import { expect, test, vi } from 'vitest'
import {
	ensurePackageAppProfile,
	replacePackageAppProfileGrants,
} from '#worker/package-runtime/package-app-profile.ts'
import { isProfileDeniedCredentialResult } from '#worker/package-runtime/package-app.ts'
import {
	mappingFixtureNow as now,
	setupPackageCredentialMappingFixture,
} from '#worker/test-support/package-credential-mapping-fixture.ts'
import { normalizeCredentialCallMap } from './credential-call-map.ts'
import {
	openCredentialClient,
	toCredentialClientError,
	type CredentialClientContext,
} from './credential-client.ts'
import type { SavedCredentialNeed } from './credential-needs.ts'

const mocks = vi.hoisted(() => ({ loadPackageManifestBySourceId: vi.fn() }))

vi.mock('cloudflare:workers', async (importOriginal) => ({
	...(await importOriginal<typeof CloudflareWorkers>()),
	waitUntil: (promise: Promise<unknown>) => {
		void promise.catch(() => {})
	},
}))
vi.mock(
	'#worker/test-support/apply-all-migrations.ts',
	async (importOriginal) =>
		(await import('./cached-migrations.test-support.ts')).withCachedMigrations(
			await importOriginal(),
		),
)
vi.mock('#worker/package-registry/source.ts', async () => {
	const { createSubscriptionDiscoverySourceMocks } =
		await import('#worker/test-support/package-subscription-source-mocks.ts')
	return createSubscriptionDiscoverySourceMocks(
		mocks.loadPackageManifestBySourceId,
	)
})

const need: SavedCredentialNeed = {
	key: 'mail',
	kind: 'secret',
	provider: 'resend',
	description: 'Send the digest.',
	multiple: false,
	supplier: 'publisher',
	required: true,
}
const unfilled: SavedCredentialNeed = {
	...need,
	key: 'chat',
	provider: 'slack',
	description: 'Post the digest.',
}
const needs = [need, unfilled]

/**
 * An app whose dependency calls `credential('mail')`: the app acts for its
 * publisher through its own profile (ADR 0104), so the dependency's call
 * opens the credential only once the profile holds it.
 */
async function setup() {
	const t = await setupPackageCredentialMappingFixture({
		loadPackageManifestBySourceId: mocks.loadPackageManifestBySourceId,
	})
	const credentialId = await t.storeKey('digest-mail', 'resend')
	const appPackageId = crypto.randomUUID()
	const { profileId } = await ensurePackageAppProfile({
		db: t.db,
		orgId: t.acmeId,
		packageId: appPackageId,
		publisherId: t.people.bea.personId,
		now,
	})
	// Each run reads access afresh, as a new request does.
	const contextForRun = (): CredentialClientContext => {
		const publisher = t.requestAs('bea', 'owner')
		const request = {
			...publisher,
			credential: {
				...publisher.credential,
				profileId,
				profileChain: [profileId],
				profileOrgId: t.acmeId,
			},
		} as RequestContext
		return {
			env: t.env,
			callerContext: {
				baseUrl: 'https://example.com',
				request,
				user: null,
			} as unknown as McpCallerContext,
			binding: 'run:test',
			packageId: t.savedPackage.id,
			callMap: normalizeCredentialCallMap(undefined),
			runNeeds: async () => new Map(needs.map((item) => [item.key, item])),
			packageAppAuthority: {
				issue: { runsAs: true },
				runsAsRequest: async () => request,
				visitorNeedRequest: async () => null,
				visitorNeedGrant: async () => null,
			},
		}
	}
	const open = async (key = need.key) =>
		await openCredentialClient(contextForRun(), { key }).then(
			(client) => ({ ok: true as const, value: client }),
			(error: unknown) => {
				const structured = toCredentialClientError(error)
				if (!structured) throw error
				return { ok: false as const, error: structured.body }
			},
		)
	const approve = async () =>
		await replacePackageAppProfileGrants({
			db: t.db,
			orgId: t.acmeId,
			profileId,
			publisherId: t.people.bea.personId,
			grants: [
				{
					resourceType: 'credential',
					resourceId: credentialId,
					permissions: ['secret:use'],
				},
			],
			now,
		})
	return { open, approve }
}

test("a dependency's credential() inside an app fails with a clear error until the app's access is approved", async () => {
	const t = await setup()
	const denied = await t.open()
	expect(denied).toMatchObject({
		ok: false,
		error: {
			code: 'credential_denied',
			profileDenied: true,
			message: expect.stringContaining(
				"resolves to a credential this app's access does not include",
			),
		},
	})
	// The app runtime turns this result into the owner's app-call-denied item.
	expect(isProfileDeniedCredentialResult(denied)).toBe(true)

	await t.approve()
	const opened = await t.open()
	expect(opened).toMatchObject({ ok: true, value: { name: 'digest-mail' } })
	expect(isProfileDeniedCredentialResult(opened)).toBe(false)
})

test('a need nobody could fill still says it is unbound, not denied', async () => {
	const t = await setup()
	expect(await t.open(unfilled.key)).toMatchObject({
		ok: false,
		error: { code: 'credential_unbound' },
	})
	expect(isProfileDeniedCredentialResult(await t.open(unfilled.key))).toBe(
		false,
	)
})
