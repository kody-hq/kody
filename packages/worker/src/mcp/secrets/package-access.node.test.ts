import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { ownerIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { beforeEach, expect, test, vi } from 'vitest'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	parsePackageAccessRequiredBatchMessage,
	parsePackageAccessRequiredMessage,
} from './errors.ts'

const mockModule = vi.hoisted(() => ({
	getSavedPackageById: vi.fn(),
	getCommunityForkByForkedPackageId: vi.fn(),
	loadPackageManifestBySourceId: vi.fn(),
	findSecret: vi.fn(),
	getOrgById: vi.fn(),
	allowDuringAllowedPackagesSafetyWindow: vi.fn((..._args: Array<unknown>) =>
		Effect.sync(() => false),
	),
	safetyWindowActive: vi.fn((..._args: Array<unknown>) =>
		Effect.sync(() => false),
	),
}))

vi.mock('#worker/credentials/allowed-packages-safety-window.ts', () => ({
	allowDuringAllowedPackagesSafetyWindow: (...args: Array<unknown>) =>
		mockModule.allowDuringAllowedPackagesSafetyWindow(...args),
	isAllowedPackagesSafetyWindowActive: (...args: Array<unknown>) =>
		mockModule.safetyWindowActive(...args),
}))

vi.mock('#worker/package-registry/repo.ts', () => ({
	getSavedPackageById: (...args: Array<unknown>) =>
		mockModule.getSavedPackageById(...args),
}))

vi.mock('#worker/community/repo.ts', () => ({
	getCommunityForkByForkedPackageId: (...args: Array<unknown>) =>
		mockModule.getCommunityForkByForkedPackageId(...args),
}))

vi.mock('#worker/package-registry/source.ts', () => ({
	loadPackageManifestBySourceId: (...args: Array<unknown>) =>
		mockModule.loadPackageManifestBySourceId(...args),
	loadServingPackageManifestBySourceId: (...args: Array<unknown>) =>
		mockModule.loadPackageManifestBySourceId(...args),
}))

vi.mock('./service.ts', () => ({
	findSecret: (...args: Array<unknown>) =>
		Effect.tryPromise(() => mockModule.findSecret(...args)),
}))

vi.mock('#worker/orgs/repo.ts', () => ({
	getOrgById: (...args: Array<unknown>) => mockModule.getOrgById(...args),
}))

beforeEach(() => {
	mockModule.getOrgById.mockReturnValue(Effect.succeed(null))
})

const {
	assertCanSetSecrets: assertCanSetSecretsEffect,
	assertPackageCanAccessResolvedSecret:
		assertPackageCanAccessResolvedSecretEffect,
	buildPackageApprovalErrorForMounts,
	findMissingPackageApprovals: findMissingPackageApprovalsEffect,
	PackageSecretAccessDeniedError,
	resolveSecretPageOrgSlug: resolveSecretPageOrgSlugEffect,
} = await import('./package-access.ts')

const assertCanSetSecrets = (
	...args: Parameters<typeof assertCanSetSecretsEffect>
) => runEdge(assertCanSetSecretsEffect(...args))
const assertPackageCanAccessResolvedSecret = (
	...args: Parameters<typeof assertPackageCanAccessResolvedSecretEffect>
) => runEdge(assertPackageCanAccessResolvedSecretEffect(...args))
const findMissingPackageApprovals = (
	...args: Parameters<typeof findMissingPackageApprovalsEffect>
) => runEdge(findMissingPackageApprovalsEffect(...args))
const resolveSecretPageOrgSlug = (
	...args: Parameters<typeof resolveSecretPageOrgSlugEffect>
) => runEdge(resolveSecretPageOrgSlugEffect(...args))

const env = { APP_DB: {} as D1Database } as Env
const savedPackage = {
	id: 'pkg-1',
	kodyId: 'discord-gateway',
	name: '@kentcdodds/discord-gateway',
	sourceId: 'source-1',
}
const communityFork = {
	id: 'fork-1',
	listingId: 'listing-1',
	forkerUserId: 'user-1',
	originCommit: 'abc123',
	forkedPackageId: 'pkg-1',
	forkedSourceId: 'source-1',
	targetKodyId: 'discord-gateway',
	createdAt: '2026-01-01T00:00:00.000Z',
	adoptedAt: null,
	adoptionNote: null,
}
const adoptedFork = {
	...communityFork,
	adoptedAt: '2026-07-01T00:00:00.000Z',
	adoptionNote: 'Reviewed source; trusted for my use.',
}
const userSecretResolved = {
	credentialId: 'cred-user-token',
	found: true as const,
	value: 'secret',
	scope: 'user' as const,
	allowedHosts: [] as Array<string>,
	allowedPackages: [] as Array<string>,
	placement: null,
}
const grantedToPkg1 = { ...userSecretResolved, allowedPackages: ['pkg-1'] }
const discordMount = {
	discordBotToken: {
		name: 'discordBotTokenKentPersonalAutomation',
		scope: 'user' as const,
	},
}

function accessInput(
	overrides: Partial<
		Parameters<typeof assertPackageCanAccessResolvedSecret>[0]
	> = {},
) {
	return {
		env: { APP_DB: {} as D1Database },
		baseUrl: 'https://example.com',
		orgSlug: 'ada',
		userId: ownerIdFromStored('user-1'),
		storageContext: { sessionId: null, packageId: 'pkg-1' },
		secretName: 'userToken',
		resolved: userSecretResolved,
		...overrides,
	}
}

function expectAccessDenied(error: unknown) {
	expect(error).toBeInstanceOf(PackageSecretAccessDeniedError)
	expect(error).toBeInstanceOf(McpCallerError)
	expect(parsePackageAccessRequiredMessage((error as Error).message)).toEqual({
		secretName: 'userToken',
		packageName: 'discord-gateway',
	})
	return true
}

function lookups(
	pkg: unknown,
	fork: unknown,
	options?: { packageLoads?: number },
) {
	// `use` intent goes through packageHasImplicitUserSecretReadAccess first
	// (one package load). Denied paths load the package again for the approval
	// URL, so pass packageLoads: 2.
	const packageLoads = options?.packageLoads ?? 1
	for (let i = 0; i < packageLoads; i++) {
		mockModule.getSavedPackageById.mockReturnValueOnce(Effect.succeed(pkg))
	}
	mockModule.getCommunityForkByForkedPackageId.mockReturnValueOnce(
		Effect.succeed(fork),
	)
}

function clearLookups() {
	mockModule.getSavedPackageById.mockClear()
	mockModule.getCommunityForkByForkedPackageId.mockClear()
}

test('package secret access grants cover owned, self-authored, forked, adopted, and mutate intents', async () => {
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({
				secretName: 'packageToken',
				resolved: { ...userSecretResolved, scope: 'package' },
			}),
		),
	).resolves.toBeUndefined()
	expect(mockModule.getSavedPackageById).not.toHaveBeenCalled()

	lookups(savedPackage, null)
	await expect(
		assertPackageCanAccessResolvedSecret(accessInput()),
	).resolves.toBeUndefined()
	expect(mockModule.getCommunityForkByForkedPackageId).toHaveBeenCalledWith(
		expect.anything(),
		{ forkerUserId: 'user-1', forkedPackageId: 'pkg-1' },
	)

	lookups(savedPackage, communityFork, { packageLoads: 2 })
	await expect(
		assertPackageCanAccessResolvedSecret(accessInput()),
	).rejects.toSatisfy(expectAccessDenied)

	clearLookups()
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({ resolved: grantedToPkg1 }),
		),
	).resolves.toBeUndefined()
	expect(mockModule.getSavedPackageById).not.toHaveBeenCalled()
	expect(mockModule.getCommunityForkByForkedPackageId).not.toHaveBeenCalled()

	lookups(savedPackage, adoptedFork)
	await expect(
		assertPackageCanAccessResolvedSecret(accessInput()),
	).resolves.toBeUndefined()

	// Mutate always needs an allowed-packages grant (self-authored and adopted
	// forks alike); the fork lookup is skipped for mutate.
	clearLookups()
	mockModule.getSavedPackageById.mockReturnValueOnce(
		Effect.succeed(savedPackage),
	)
	await expect(
		assertPackageCanAccessResolvedSecret(accessInput({ intent: 'mutate' })),
	).rejects.toSatisfy(expectAccessDenied)
	expect(mockModule.getSavedPackageById).toHaveBeenCalledTimes(1)
	expect(mockModule.getCommunityForkByForkedPackageId).not.toHaveBeenCalled()

	mockModule.getSavedPackageById.mockClear()
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({ intent: 'mutate', resolved: grantedToPkg1 }),
		),
	).resolves.toBeUndefined()
	// Grant short-circuits before package/fork lookups.
	expect(mockModule.getSavedPackageById).not.toHaveBeenCalled()
	expect(mockModule.getCommunityForkByForkedPackageId).not.toHaveBeenCalled()
})

test('package secret access authorizes the stamp package, not the importing run', async () => {
	lookups(
		{
			...savedPackage,
			id: 'pkg-2',
			kodyId: 'importer',
			name: '@user/importer',
		},
		{ ...communityFork, forkedPackageId: 'pkg-2', targetKodyId: 'importer' },
		{ packageLoads: 2 },
	)
	const importerRun = { sessionId: null, packageId: 'pkg-2' }
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({ storageContext: importerRun, resolved: grantedToPkg1 }),
		),
	).rejects.toBeInstanceOf(PackageSecretAccessDeniedError)
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({
				storageContext: importerRun,
				authorityPackageId: 'pkg-1',
				resolved: grantedToPkg1,
			}),
		),
	).resolves.toBeUndefined()
})

test("package secret access does not resolve another org's package", async () => {
	const otherOrgPackageId = '91d7d9e4-6b88-44da-ab19-01fe26845ac5'
	// Implicit-access probe + not-found path each call getSavedPackageById.
	mockModule.getSavedPackageById.mockReturnValue(Effect.succeed(null))
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({
				storageContext: { sessionId: null, packageId: otherOrgPackageId },
			}),
		),
	).rejects.toSatisfy((error: unknown) => {
		expect(error).toBeInstanceOf(PackageSecretAccessDeniedError)
		expect((error as Error).message).toBe(
			`Package "${otherOrgPackageId}" was not found for secret access.`,
		)
		return true
	})
	expect(mockModule.getCommunityForkByForkedPackageId).not.toHaveBeenCalled()

	mockModule.getSavedPackageById.mockReset()
	lookups(savedPackage, null)
	await expect(
		assertPackageCanAccessResolvedSecret(accessInput()),
	).resolves.toBeUndefined()
})

test('package secret access shares one package load across concurrent use checks (KODY-9K)', async () => {
	clearLookups()
	mockModule.getSavedPackageById.mockReturnValue(
		Effect.promise(async () => savedPackage),
	)
	mockModule.getCommunityForkByForkedPackageId.mockReturnValue(
		Effect.succeed(null),
	)
	// WeakMap inflight is keyed by APP_DB identity — share one handle.
	const sharedEnv = { APP_DB: {} as D1Database }

	await Promise.all([
		assertPackageCanAccessResolvedSecret(
			accessInput({ env: sharedEnv, secretName: 'a' }),
		),
		assertPackageCanAccessResolvedSecret(
			accessInput({ env: sharedEnv, secretName: 'b' }),
		),
		assertPackageCanAccessResolvedSecret(
			accessInput({ env: sharedEnv, secretName: 'c' }),
		),
	])

	expect(mockModule.getSavedPackageById).toHaveBeenCalledTimes(1)
	expect(mockModule.getCommunityForkByForkedPackageId).toHaveBeenCalledTimes(1)
})

test('assertCanSetSecrets fails closed for mutate grants before any provider work', async () => {
	mockModule.getSavedPackageById.mockReturnValue(Effect.succeed(savedPackage))
	mockModule.getCommunityForkByForkedPackageId.mockReturnValue(
		Effect.succeed(null),
	)
	mockModule.findSecret.mockResolvedValue(userSecretResolved)
	await expect(
		assertCanSetSecrets({
			env: {
				APP_DB: {} as D1Database,
				SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
			},
			userId: ownerIdFromStored('user-1'),
			baseUrl: 'https://example.com',
			orgSlug: 'ada',
			secrets: [
				{ name: 'xRefreshToken', scope: 'user' },
				{ name: 'xAccessToken', scope: 'user' },
			],
			storageContext: { sessionId: null, appId: null, packageId: 'pkg-1' },
		}),
	).rejects.toBeInstanceOf(PackageSecretAccessDeniedError)
	expect(mockModule.findSecret).toHaveBeenCalled()
})

test('package approval helpers parse structured messages and skip trusted packages', async () => {
	expect(buildPackageApprovalErrorForMounts({ entries: [] })).toBeNull()
	const approvalMessage = buildPackageApprovalErrorForMounts({
		entries: [
			{
				secretName: 'discordBotTokenKentPersonalAutomation',
				packageId: 'pkg-1',
				kodyId: 'discord-gateway',
				approvalUrl: 'https://example.com/@ada/-/secrets/user/discordBotToken',
			},
		],
	})
	expect(parsePackageAccessRequiredMessage(approvalMessage ?? '')).toEqual({
		secretName: 'discordBotTokenKentPersonalAutomation',
		packageName: 'discord-gateway',
	})

	const batchNames = ['discordBotToken', 'xAccessToken']
	const batchMessage = buildPackageApprovalErrorForMounts({
		baseUrl: 'https://example.com',
		entries: batchNames.map((secretName) => ({
			secretName,
			packageId: 'pkg-1',
			kodyId: 'release',
			approvalUrl: `https://example.com/@ada/-/secrets/user/${secretName}?package_id=pkg-1`,
		})),
	})
	const batchParsed = parsePackageAccessRequiredBatchMessage(batchMessage ?? '')
	expect(batchParsed?.entries).toEqual(
		batchNames.map((secretName) =>
			expect.objectContaining({
				secretName,
				packageId: 'pkg-1',
				kodyId: 'release',
			}),
		),
	)
	expect(batchParsed?.bulkApprovalUrl).toContain('/@ada/-/secrets/approve?')

	const approvalsInput = {
		env,
		baseUrl: 'https://example.com',
		orgSlug: 'ada',
		userId: ownerIdFromStored('user-1'),
		packageId: 'pkg-1',
		mounts: discordMount,
		storageContext: {
			sessionId: null,
			appId: null,
			packageId: 'pkg-1',
			storageId: 'pkg-1',
		},
	}
	// Self-authored and adopted packages need approval only on a non-empty list
	// that excludes them, and not while the safety window is open (#4129).
	const cases = [
		{ allowedPackages: [], windowActive: false, expected: 0 },
		{ allowedPackages: ['pkg-other'], windowActive: true, expected: 0 },
		{ allowedPackages: ['pkg-other'], windowActive: false, expected: 1 },
	]
	for (const trustedFork of [null, adoptedFork]) {
		for (const { allowedPackages, windowActive, expected } of cases) {
			lookups(savedPackage, trustedFork)
			mockModule.safetyWindowActive.mockReturnValueOnce(
				Effect.succeed(windowActive),
			)
			mockModule.findSecret.mockResolvedValueOnce({
				found: true,
				value: 'bot-token',
				scope: 'user',
				allowedPackages,
				placement: null,
			})
			await expect(
				findMissingPackageApprovals(approvalsInput),
			).resolves.toHaveLength(expected)
		}
	}
	mockModule.findSecret.mockClear()

	lookups(savedPackage, communityFork)
	mockModule.findSecret.mockResolvedValueOnce({
		found: true,
		value: 'bot-token',
		scope: 'user',
		allowedPackages: [],
		placement: null,
	})
	const entries = await findMissingPackageApprovals(approvalsInput)
	expect(entries).toHaveLength(1)
	expect(entries[0]).toMatchObject({
		secretName: 'discordBotTokenKentPersonalAutomation',
		packageId: 'pkg-1',
		kodyId: 'discord-gateway',
	})
	expect(mockModule.loadPackageManifestBySourceId).not.toHaveBeenCalled()
})

test('resolveSecretPageOrgSlug prefers the org row over a renamed username', async () => {
	mockModule.getOrgById.mockReturnValueOnce(Effect.succeed({ slug: 'ada' }))
	await expect(
		resolveSecretPageOrgSlug({
			db: {} as D1Database,
			userId: ownerIdFromStored('user-1'),
			orgSlug: 'ada2',
			caller: {
				request: { org: { slug: 'ada2' } },
				user: { username: 'ada2' },
			},
		}),
	).resolves.toBe('ada')
	expect(mockModule.getOrgById).toHaveBeenCalledWith(
		{},
		ownerIdFromStored('user-1'),
	)
})

test('findMissingPackageApprovals uses the team org slug and keeps empty links safe', async () => {
	lookups(savedPackage, communityFork)
	mockModule.findSecret.mockResolvedValueOnce({
		found: true,
		value: 'bot-token',
		scope: 'user',
		allowedPackages: [],
		placement: null,
	})
	mockModule.getOrgById.mockReturnValueOnce(Effect.succeed({ slug: 'acme' }))
	const teamEntries = await findMissingPackageApprovals({
		env,
		baseUrl: 'https://example.com',
		userId: ownerIdFromStored('org-acme'),
		packageId: 'pkg-1',
		mounts: discordMount,
		storageContext: {
			sessionId: null,
			appId: null,
			packageId: 'pkg-1',
			storageId: 'pkg-1',
		},
	})
	expect(teamEntries[0]?.approvalUrl).toBe(
		'https://example.com/@acme/-/secrets/user/discordBotTokenKentPersonalAutomation?package_id=pkg-1&package=discord-gateway',
	)

	lookups(savedPackage, communityFork)
	mockModule.findSecret.mockResolvedValueOnce({
		found: true,
		value: 'bot-token',
		scope: 'user',
		allowedPackages: [],
		placement: null,
	})
	mockModule.getOrgById.mockReturnValueOnce(Effect.succeed(null))
	const unresolved = await findMissingPackageApprovals({
		env,
		baseUrl: 'https://example.com',
		userId: ownerIdFromStored('org-acme'),
		packageId: 'pkg-1',
		mounts: discordMount,
		storageContext: {
			sessionId: null,
			appId: null,
			packageId: 'pkg-1',
			storageId: 'pkg-1',
		},
	})
	expect(unresolved[0]?.approvalUrl).toBe('')
})

test('a non-empty allowed list is enforced for self-authored and adopted packages (#4129)', async () => {
	const lockedToOther = {
		...userSecretResolved,
		allowedPackages: ['pkg-other'],
	}
	const expectNotOnList = (error: unknown) => {
		expectAccessDenied(error)
		const message = (error as Error).message
		expect(message).toContain(
			"the credential's allowed-packages list does not include this package",
		)
		expect(message).toContain('including ones you authored or adopted')
		expect(message).toContain('Approval link: https://example.com/')
		return true
	}

	const datedPackage = {
		...savedPackage,
		createdAt: '2026-01-01T00:00:00.000Z',
	}

	// Self-authored: no implicit shortcut once the list is non-empty.
	clearLookups()
	lookups(datedPackage, null, { packageLoads: 2 })
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({ resolved: lockedToOther }),
		),
	).rejects.toSatisfy(expectNotOnList)
	expect(
		mockModule.allowDuringAllowedPackagesSafetyWindow,
	).toHaveBeenCalledWith(
		expect.objectContaining({
			credentialId: 'cred-user-token',
			packageId: 'pkg-1',
			accessKind: 'self_authored',
		}),
	)

	// Adopted fork: same; adoption cannot widen a non-empty list.
	clearLookups()
	lookups(datedPackage, adoptedFork, { packageLoads: 2 })
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({ resolved: lockedToOther }),
		),
	).rejects.toSatisfy(expectNotOnList)

	// Safety window allows the pair without touching the list.
	clearLookups()
	lookups(datedPackage, null, { packageLoads: 2 })
	mockModule.allowDuringAllowedPackagesSafetyWindow.mockReturnValueOnce(
		Effect.succeed(true),
	)
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({ resolved: lockedToOther }),
		),
	).resolves.toBeUndefined()
	mockModule.getSavedPackageById.mockReset()
	mockModule.getCommunityForkByForkedPackageId.mockReset()

	// Nested self-authored authority under its own run: still denied.
	clearLookups()
	mockModule.getSavedPackageById.mockReturnValue(Effect.succeed(savedPackage))
	mockModule.getCommunityForkByForkedPackageId.mockReturnValue(
		Effect.succeed(null),
	)
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({
				resolved: lockedToOther,
				authorityPackageId: 'pkg-1',
				runContextPackageId: null,
			}),
		),
	).rejects.toSatisfy(expectNotOnList)
	mockModule.getSavedPackageById.mockReset()
	mockModule.getCommunityForkByForkedPackageId.mockReset()

	// Empty list keeps implicit read for self-authored packages.
	lookups(savedPackage, null)
	await expect(
		assertPackageCanAccessResolvedSecret(accessInput()),
	).resolves.toBeUndefined()

	// Package on the list is allowed without any lookups.
	clearLookups()
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({
				resolved: {
					...userSecretResolved,
					allowedPackages: ['pkg-other', 'pkg-1'],
				},
			}),
		),
	).resolves.toBeUndefined()
	expect(mockModule.getSavedPackageById).not.toHaveBeenCalled()
})

test('nested use needs the run package trusted too, and a blank run id counts as a top-level run (GHSA-5fv3)', async () => {
	const packages: Record<string, unknown> = {
		'pkg-1': savedPackage,
		'pkg-run': { ...savedPackage, id: 'pkg-run', kodyId: 'runner' },
		'pkg-fork': { ...savedPackage, id: 'pkg-fork', kodyId: 'forked' },
	}
	mockModule.getSavedPackageById.mockReset()
	mockModule.getSavedPackageById.mockImplementation(
		(_db: unknown, input: { packageId: string }) =>
			Effect.sync(() => packages[input.packageId] ?? null),
	)
	mockModule.getCommunityForkByForkedPackageId.mockReset()
	mockModule.getCommunityForkByForkedPackageId.mockImplementation(
		(_db: unknown, input: { forkedPackageId: string }) =>
			Effect.sync(() =>
				input.forkedPackageId === 'pkg-fork'
					? { ...communityFork, forkedPackageId: 'pkg-fork' }
					: null,
			),
	)
	const nestedUnder = (runContextPackageId: string | null) =>
		assertPackageCanAccessResolvedSecret(
			accessInput({ authorityPackageId: 'pkg-1', runContextPackageId }),
		)

	await expect(nestedUnder('pkg-run')).resolves.toBeUndefined()
	await expect(nestedUnder('  ')).resolves.toBeUndefined()
	await expect(nestedUnder('pkg-fork')).rejects.toSatisfy(expectAccessDenied)
	await expect(
		assertPackageCanAccessResolvedSecret(
			accessInput({
				authorityPackageId: 'pkg-fork',
				runContextPackageId: 'pkg-run',
			}),
		),
	).rejects.toBeInstanceOf(PackageSecretAccessDeniedError)

	await expect(
		assertCanSetSecrets({
			env: {
				APP_DB: {} as D1Database,
				SECRET_STORE_KEY: 'test-secret-store-key-32-chars-minimum',
			},
			userId: ownerIdFromStored('user-1'),
			baseUrl: 'https://example.com',
			secrets: [],
		}),
	).rejects.toThrow('At least one secret is required.')
	mockModule.getSavedPackageById.mockReset()
	mockModule.getCommunityForkByForkedPackageId.mockReset()
})
