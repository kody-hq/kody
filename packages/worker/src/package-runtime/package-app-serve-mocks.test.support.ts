import type * as PackageAppCookieHttponlyModule from '#worker/package-runtime/package-app-cookie-httponly.ts'
import type * as PackageAppOauthGrantsModule from '#app/package-app-oauth-grants.ts'
import type * as CredentialClientModule from '#worker/credentials/credential-client.ts'
import type * as CredentialNeedsClosureModule from '#worker/credentials/credential-needs-closure.ts'
import type * as PackageAppAuthorityModule from '#worker/package-runtime/package-app-authority.ts'
import {
	ownerIdFromStored,
	personIdFromStored,
} from '@kody-internal/shared/owner-person-ids.ts'
import { vi } from 'vitest'
import type * as PackageSourceModule from '#worker/package-registry/source.ts'
import type * as CredentialSuppliersFlag from '#worker/credentials/credential-suppliers-flag.ts'
import { servePackageAppRequest } from './package-app-serve.ts'
import {
	createFixture,
	type FixtureOptions,
} from './package-app-serve.test.support.ts'

// Existing serve tests exercise the local construction path (index/platform/
// runtime scripts that export PackageAppRuntimeBridge). Slim-origin forward
// coverage lives in package-app-serve-slim-origin.node.test.ts.
vi.mock('#worker/runtime-worker-service.ts', () => ({
	hasLocalPackageAppRuntimeBridge: () => true,
	getRuntimeWorkerService: () => null,
	requireLocalPackageAppRuntimeBridge: () => {
		throw new Error(
			'requireLocalPackageAppRuntimeBridge should not run in serve unit tests that mock buildPackageAppWorker',
		)
	},
	packageAppRuntimeBridgeMissingMessage: 'bridge-missing',
	packageAppRuntimeForwardUnavailableMessage: 'forward-unavailable',
}))

const mockModule = vi.hoisted(() => ({
	getSavedPackageById: vi.fn(),
	resolveSavedPackageRef: vi.fn(),
	getEntitySourceById: vi.fn(),
	loadPublishedEntityManifest: vi.fn(),
	buildPackageAppWorker: vi.fn(),
	loadPackageSourceBySourceId: vi.fn(),
	loadPublishedBundleArtifactByIdentity: vi.fn(),
	persistPublishedBundleArtifact: vi.fn(),
	createWorker: vi.fn(),
	packageRealtimeConnect: vi.fn(),
	beginRunRecord: vi.fn((..._args: Array<unknown>): unknown => undefined),
	finishRunRecord: vi.fn(async (..._args: Array<unknown>) => true),
	loadPublishedCredentialNeeds: vi.fn(
		async (..._args: Array<unknown>) => [] as Array<unknown>,
	),
	isPackageCredentialSuppliersEnabled: vi.fn(
		async (
			_input: Parameters<
				typeof CredentialSuppliersFlag.isPackageCredentialSuppliersEnabled
			>[0],
		) => false,
	),
	findLivePackageAppOauthGrant: vi.fn(
		async (..._args: Array<unknown>): Promise<unknown> => null,
	),
	createPackageAppVisitorPersonalRequest: vi.fn(
		async (_input: { visitor: unknown }) => null,
	),
	openCredentialClient: vi.fn(async (..._args: Array<unknown>) => ({
		token: 'credential-handle',
	})),
	resolveCachedArtifactSourceHead: vi.fn(
		async (
			..._args: Array<unknown>
		): Promise<{
			branch: string
			commit: string | null
		}> => ({ branch: 'main', commit: 'commit-1' }),
	),
}))

vi.mock('#worker/repo/artifact-head-cache.ts', () => ({
	resolveCachedArtifactSourceHead: (...args: Array<unknown>) =>
		mockModule.resolveCachedArtifactSourceHead(...args),
}))

const cookieWarningMock = vi.hoisted(() => ({
	record: vi.fn(async (..._args: Array<unknown>) => undefined),
}))

vi.mock(
	'#worker/package-runtime/package-app-cookie-httponly.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof PackageAppCookieHttponlyModule>()
		return {
			...actual,
			recordPackageAppCookieFindings: (...args: Array<unknown>) =>
				cookieWarningMock.record(...args),
		}
	},
)

vi.mock('#worker/run-records/service.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	beginRunRecord: (...args: Array<unknown>) =>
		mockModule.beginRunRecord(...args),
	finishRunRecord: (...args: Array<unknown>) =>
		mockModule.finishRunRecord(...args),
}))

vi.mock('#worker/package-registry/source.ts', async () => {
	const actual = await vi.importActual<typeof PackageSourceModule>(
		'#worker/package-registry/source.ts',
	)
	return {
		...actual,
		loadPackageSourceBySourceId: (...args: Array<unknown>) =>
			mockModule.loadPackageSourceBySourceId(...args),
		loadServingPackageSourceBySourceId: (...args: Array<unknown>) =>
			mockModule.loadPackageSourceBySourceId(...args),
	}
})

vi.mock('#worker/package-runtime/realtime-session.ts', () => ({
	packageRealtimeSessionRpc: () => ({
		connect: (...args: Array<unknown>) =>
			mockModule.packageRealtimeConnect(...args),
	}),
}))

vi.mock(
	'#worker/credentials/credential-needs-closure.ts',
	async (importOriginal) => ({
		...(await importOriginal<typeof CredentialNeedsClosureModule>()),
		loadPublishedCredentialNeeds: (...args: Array<unknown>) =>
			mockModule.loadPublishedCredentialNeeds(...args),
	}),
)

vi.mock('#worker/credentials/credential-suppliers-flag.ts', () => ({
	isPackageCredentialSuppliersEnabled: (
		...args: Parameters<
			typeof CredentialSuppliersFlag.isPackageCredentialSuppliersEnabled
		>
	) => mockModule.isPackageCredentialSuppliersEnabled(...args),
}))

vi.mock('#app/package-app-oauth-grants.ts', async (importOriginal) => ({
	...(await importOriginal<typeof PackageAppOauthGrantsModule>()),
	findLivePackageAppOauthGrant: (...args: Array<unknown>) =>
		mockModule.findLivePackageAppOauthGrant(...args),
}))

vi.mock('#worker/credentials/credential-client.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof CredentialClientModule>()
	return {
		...actual,
		openCredentialClient: (...args: Array<unknown>) =>
			mockModule.openCredentialClient(...args),
	}
})

vi.mock(
	'#worker/package-runtime/package-app-authority.ts',
	async (importOriginal) => {
		const actual = await importOriginal<typeof PackageAppAuthorityModule>()
		return {
			...actual,
			createPackageAppVisitorPersonalRequest: (
				...args: Parameters<
					typeof actual.createPackageAppVisitorPersonalRequest
				>
			) => mockModule.createPackageAppVisitorPersonalRequest(...args),
		}
	},
)

vi.mock('#worker/package-runtime/published-bundle-artifacts.ts', async () => {
	const actual = await vi.importActual<Record<string, unknown>>(
		'#worker/package-runtime/published-bundle-artifacts.ts',
	)
	return {
		...actual,
		loadPublishedBundleArtifactByIdentity: (...args: Array<unknown>) =>
			mockModule.loadPublishedBundleArtifactByIdentity(...args),
		persistPublishedBundleArtifact: (...args: Array<unknown>) =>
			mockModule.persistPublishedBundleArtifact(...args),
	}
})

vi.mock('#worker/worker-bundler-modules.ts', () => ({
	importWorkerBundler: async () => ({
		createWorker: (...args: Array<unknown>) => mockModule.createWorker(...args),
	}),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...args),
	resolveSavedPackageRef: (...args: Array<unknown>) =>
		mockModule.resolveSavedPackageRef(...args),
}))

vi.mock('#worker/repo/entity-sources.ts', () => ({
	getEntitySourceById: (...args: Array<unknown>) =>
		mockModule.getEntitySourceById(...args),
}))

vi.mock('#worker/repo/published-source.ts', () => ({
	loadPublishedEntityManifest: (...args: Array<unknown>) =>
		mockModule.loadPublishedEntityManifest(...args),
	loadPublishedEntitySource: vi.fn(),
}))

vi.mock('#worker/package-runtime/package-app.ts', () => ({
	prefetchPackageAppBuild: () => undefined,
	createPackageAppCallerContext: async (input: {
		user: { userId: string; email: string; displayName: string }
	}) => ({
		user: input.user,
	}),
	buildPackageAppWorker: (...args: Array<unknown>) =>
		mockModule.buildPackageAppWorker(...args),
}))

export { mockModule, cookieWarningMock }

export function seedFixture(options?: FixtureOptions) {
	const fixture = createFixture(options)
	mockModule.isPackageCredentialSuppliersEnabled.mockResolvedValue(false)
	mockModule.loadPublishedCredentialNeeds.mockResolvedValue([])
	mockModule.findLivePackageAppOauthGrant.mockResolvedValue(null)
	mockModule.openCredentialClient.mockResolvedValue({
		token: 'credential-handle',
	})
	mockModule.getSavedPackageById.mockResolvedValue(null)
	mockModule.resolveSavedPackageRef.mockImplementation(
		async (_db: unknown, input: { userId: string; ref: string }) =>
			input.userId === fixture.savedPackage.userId &&
			input.ref === fixture.savedPackage.kodyId
				? fixture.savedPackage
				: null,
	)
	mockModule.getEntitySourceById.mockImplementation(
		async (_db: unknown, sourceId: string) =>
			sourceId === fixture.source.id ? fixture.source : null,
	)
	mockModule.loadPublishedEntityManifest.mockImplementation(
		async (input: { sourceId: string }) => {
			if (input.sourceId !== fixture.source.id) {
				throw new Error(`No manifest for ${input.sourceId}`)
			}
			return { source: fixture.source, content: fixture.manifestContent }
		},
	)
	mockModule.buildPackageAppWorker.mockResolvedValue({
		entrypointName: 'PackageAppWorker',
		visit: { ticket: null, nonce: null },
		stub: {
			getEntrypoint: () => ({
				async fetch() {
					return new Response('ok')
				},
			}),
		},
	})
	return fixture
}

/** Accepts the deferred last-opened write a signed-in page visit makes. */
const lastOpenedOnlyDb = {
	prepare: () => ({ bind: () => ({ run: async () => ({}) }) }),
}

export async function serveHelloWorld(input?: {
	kodyId?: string
	restPath?: string
	init?: RequestInit
	dispatch?: { synthetic: true } | { agent: true }
	/** Serve an agent's visit acting as one of the owner's profiles. */
	profileId?: string
	mount?: 'username-path' | 'user-subdomain'
	externalVisitor?: { db: D1Database }
	env?: Partial<Env>
	prewarmCommit?: string
	/** Serve as an internet-visible outsider instead of the owner. */
	outsider?: {
		identity?: {
			userId: ReturnType<typeof personIdFromStored>
			username: string
		} | null
		consentPrincipal?: {
			userId: ReturnType<typeof personIdFromStored>
			username: string
		} | null
	}
}) {
	const kodyId = input?.kodyId ?? 'perf-app'
	const restPath = input?.restPath ?? '/'
	const mount = input?.mount ?? 'username-path'
	const requestPath =
		mount === 'user-subdomain'
			? `/${kodyId}${restPath === '/' ? '' : restPath}`
			: `/@demo-user/packages/${kodyId}${restPath === '/' ? '' : restPath}`
	const requestOrigin =
		mount === 'user-subdomain'
			? 'https://demo-user.kody.run'
			: 'https://example.com'
	return await servePackageAppRequest({
		request: new Request(`${requestOrigin}${requestPath}`, input?.init),
		env: {
			APP_DB: input?.externalVisitor?.db ?? lastOpenedOnlyDb,
			BUNDLE_ARTIFACTS_KV: {},
			...input?.env,
		} as Env,
		owner: {
			userId: ownerIdFromStored('user-1'),
			username: 'demo-user',
			email: 'demo-user@example.com',
			displayName: 'Demo User',
		},
		visitSession: input?.outsider
			? null
			: {
					stableUserId: 'user-1',
					issuedAt: Date.now(),
					expiresAt: Date.now() + 60_000,
					handle: 'demo-user',
					kodyId,
				},
		visitor: input?.outsider
			? null
			: input?.externalVisitor
				? {
						userId: personIdFromStored('outside-visitor'),
						username: 'visitor',
						role: null,
					}
				: {
						userId: personIdFromStored('user-1'),
						username: 'demo-user',
						role: 'owner',
						...(input?.profileId
							? {
									credential: {
										scopes: null,
										profileId: input.profileId,
										profileChain: [input.profileId],
										profileOrgId: ownerIdFromStored('user-1'),
									},
								}
							: {}),
					},
		...(input?.outsider
			? {
					identity: input.outsider.identity ?? null,
					consentPrincipal: input.outsider.consentPrincipal ?? null,
					approvedPublishedCommit: 'commit-1',
				}
			: {}),
		packagePath: {
			username: 'demo-user',
			kodyId,
			restPath,
			mount,
		},
		dispatch: input?.dispatch,
		prewarmCommit: input?.prewarmCommit,
	})
}
