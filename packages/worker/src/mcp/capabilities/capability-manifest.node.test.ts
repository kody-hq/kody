import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createMcpCallerContext } from '#mcp/context.ts'
import { searchUnified } from '#mcp/tools/search.ts'
import {
	filterCapabilityRegistryForCaller,
	type CallerFeatureFlags,
} from './access-control.ts'
import { buildCapabilityRegistry } from './build-capability-registry.ts'
import {
	builtinDomainModuleLoaders,
	loadBuiltinDomainModule,
	loadBuiltinDomains,
} from './builtin-domains.ts'
import { capabilityManifest } from './capability-manifest.generated.mjs'
import { builtinCapabilityNames } from './builtin-capability-names.generated.ts'
import { builtinCapabilityAccess } from './builtin-capability-access.generated.ts'
import { builtinCapabilitySurfacePermissions } from './builtin-capability-surface-permissions.generated.ts'
import type { PackageAppCapabilityAccess } from './package-app-access.ts'
import type { Capability, DomainSpec } from './types.ts'
import {
	frontCapabilityChecks,
	getFrontCapabilityAuthorizer,
	movedFrontCapabilityNames,
	slicedFrontCapabilityDomains,
} from './front-authorizers.ts'
import { getDefinedCapabilityAuthorization } from './define-capability.ts'

const manifestPath = fileURLToPath(
	new URL('./capability-manifest.generated.mjs', import.meta.url),
)
const namesPath = fileURLToPath(
	new URL('./builtin-capability-names.generated.ts', import.meta.url),
)
const accessPath = fileURLToPath(
	new URL('./builtin-capability-access.generated.ts', import.meta.url),
)
const surfacePermissionsPath = fileURLToPath(
	new URL(
		'./builtin-capability-surface-permissions.generated.ts',
		import.meta.url,
	),
)

function projectPackageAppAccess(
	capabilities: ReadonlyArray<PackageAppCapabilityAccess & { name: string }>,
) {
	return capabilities
		.map(
			({
				name,
				domain,
				readOnly,
				contextRuns,
				requiredRole,
				requiredPermission,
				featureFlag,
			}) =>
				[
					name,
					{
						domain,
						readOnly,
						contextRuns,
						requiredRole,
						requiredPermission,
						featureFlag,
					},
				] as const,
		)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
}

function loadRealDomains() {
	return Promise.all(
		Object.keys(builtinDomainModuleLoaders).map((name) =>
			loadBuiltinDomainModule(name),
		),
	)
}

function withoutHandler(capability: Capability) {
	return Object.fromEntries(
		Object.entries(capability).filter(
			([key, value]) => key !== 'handler' && value !== undefined,
		),
	)
}

function createManifest(domains: ReadonlyArray<DomainSpec>) {
	return {
		domains: domains.map(({ capabilities, ...domain }) => ({
			...domain,
			capabilities: capabilities.map(withoutHandler),
		})),
	}
}

function jsonClone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T
}

function withoutHandlers(registry: ReturnType<typeof buildCapabilityRegistry>) {
	const { capabilityHandlers, capabilityMap, ...rest } = registry
	return jsonClone({
		...rest,
		capabilityList: rest.capabilityList.map(withoutHandler),
		capabilityMapNames: Object.keys(capabilityMap),
		capabilityHandlerNames: Object.keys(capabilityHandlers),
	})
}

/** Search output without wall-clock timings, which differ run to run. */
function withoutTimings(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(withoutTimings)
	if (!value || typeof value !== 'object') return value
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => key !== 'phaseTimings' && !key.endsWith('Ms'))
			.map(([key, entry]) => [key, withoutTimings(entry)]),
	)
}

async function buildEagerAndManifestRegistries() {
	const [realDomains, manifestDomains] = await Promise.all([
		loadRealDomains(),
		loadBuiltinDomains(),
	])
	return {
		eager: buildCapabilityRegistry(realDomains),
		fromManifest: buildCapabilityRegistry(manifestDomains),
	}
}

test('the capability manifest matches the builtin domain definitions', async () => {
	const realDomains = await loadRealDomains()
	expect(realDomains.map((domain) => domain.name)).toEqual(
		Object.keys(builtinDomainModuleLoaders),
	)
	const expected = createManifest(realDomains)
	const capabilities = realDomains.flatMap((domain) => domain.capabilities)
	const names = [
		...new Set(
			realDomains.flatMap((domain) =>
				domain.capabilities.map((capability) => capability.name),
			),
		),
	].sort()
	const access = jsonClone(projectPackageAppAccess(capabilities))
	const surfacePermissions = jsonClone(
		capabilities
			.filter(
				({ name, orgPermission }) =>
					orgPermission !== 'none' || movedFrontCapabilityNames.has(name),
			)
			.map(({ name, orgPermission }) => [name, orgPermission] as const)
			.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
	)
	// Every derived artifact must survive JSON serialization unchanged.
	expect(jsonClone(expected)).toStrictEqual(expected)
	if (process.env.KODY_UPDATE_CAPABILITY_MANIFEST) {
		await writeFile(
			manifestPath,
			`// Generated by \`npm run capabilities:manifest\`. Do not edit.\nexport const capabilityManifest = ${JSON.stringify(expected, null, '\t')}\n`,
		)
		await writeFile(
			namesPath,
			'// Generated by `npm run capabilities:manifest`. Do not edit.\n' +
				'export const builtinCapabilityNames: ReadonlySet<string> = new Set([\n' +
				names.map((name) => `\t'${name}',\n`).join('') +
				'])\n',
		)
		await writeFile(
			accessPath,
			execFileSync('oxfmt', ['--stdin-filepath', accessPath], {
				input:
					'// Generated by `npm run capabilities:manifest`. Do not edit.\n' +
					"import type { PackageAppCapabilityAccess } from './package-app-access.ts'\n\n" +
					'export const builtinCapabilityAccess: ReadonlyMap<string, PackageAppCapabilityAccess> = new Map(' +
					JSON.stringify(access) +
					')\n',
			}),
		)
		await writeFile(
			surfacePermissionsPath,
			execFileSync('oxfmt', ['--stdin-filepath', surfacePermissionsPath], {
				input:
					'// Generated by `npm run capabilities:manifest`. Do not edit.\n' +
					"import type { SurfacePermission } from '#worker/authorization/authorize.ts'\n\n" +
					'export const builtinCapabilitySurfacePermissions: ReadonlyMap<string, SurfacePermission> = new Map<string, SurfacePermission>(' +
					JSON.stringify(surfacePermissions) +
					')\n',
			}),
		)
		return
	}
	expect([...builtinCapabilityNames]).toStrictEqual(names)
	expect([...builtinCapabilityAccess]).toStrictEqual(access)
	expect([...builtinCapabilitySurfacePermissions]).toStrictEqual(
		surfacePermissions,
	)
	expect(
		jsonClone(capabilityManifest),
		'capability-manifest.generated.mjs is stale: run npm run capabilities:manifest',
	).toStrictEqual(expected)
})

test('every capability sliced from the front has a matching front authorizer', async () => {
	const domains = await loadRealDomains()
	const localDomains = await Promise.all([
		import('./access/front-local.ts'),
		import('./account/front-local.ts'),
		import('./admin/front-local.ts'),
		import('./orgs/front-local.ts'),
		import('./profiles/front-local.ts'),
	])
	const moved = new Set<string>()
	for (const { frontLocalDomain } of localDomains) {
		const domain = domains.find(
			(candidate) => candidate.name === frontLocalDomain.name,
		)
		if (!domain) throw new Error('Missing runtime domain')
		expect(slicedFrontCapabilityDomains.has(domain.name)).toBe(true)
		const expectedLocal = new Set<string>()
		for (const capability of domain.capabilities) {
			if (!movedFrontCapabilityNames.has(capability.name)) {
				expectedLocal.add(capability.name)
				continue
			}
			moved.add(capability.name)
			expect(capability.requiresLivePerson).not.toBe('by-input')
			const { domain: _domain, ...policy } = getFrontCapabilityAuthorizer(
				capability.name,
			).policy
			expect(policy).toEqual(getDefinedCapabilityAuthorization(capability))
		}
		expect(
			new Set(frontLocalDomain.capabilities.map(({ name }) => name)),
		).toEqual(expectedLocal)
		expect(frontLocalDomain.capabilities).toHaveLength(expectedLocal.size)
	}
	expect(moved).toEqual(movedFrontCapabilityNames)
	expect(moved).toEqual(new Set(frontCapabilityChecks.keys()))
	expect(() => getFrontCapabilityAuthorizer('guestClaimFinish')).toThrow(
		'has no front authorizer',
	)
})

test('the manifest registry matches the eager registry built from real definitions', async () => {
	const { eager, fromManifest } = await buildEagerAndManifestRegistries()
	expect(fromManifest.capabilityList.length).toBeGreaterThan(300)
	expect(withoutHandlers(fromManifest)).toStrictEqual(withoutHandlers(eager))
})

test.each(['packageUpdate', 'packageSecurityAuditRecord'])(
	'%s advertises profile grants as a self-publish blocker reason',
	async (name) => {
		const registry = buildCapabilityRegistry(await loadBuiltinDomains())
		const capability = registry.capabilityList.find(
			(entry) => entry.name === name,
		)
		expect(JSON.stringify(capability?.outputSchema)).toContain(
			'"const":"profile_grant_entry"',
		)
		expect(capability?.outputTypeDefinition).toContain(
			'kind: "profile_grant_entry"',
		)
	},
)

test('access filtering keeps the same capabilities for every caller shape', async () => {
	const { eager, fromManifest } = await buildEagerAndManifestRegistries()
	const flagKeys = [
		...new Set(
			eager.capabilityList.flatMap((capability) =>
				capability.featureFlag ? [capability.featureFlag] : [],
			),
		),
	]
	const allFlagsOn = Object.fromEntries(
		flagKeys.map((key) => [key, true]),
	) as CallerFeatureFlags
	const callerFor = (roles: Array<string> | null) =>
		createMcpCallerContext({
			source: { kind: 'mcp-oauth' },
			baseUrl: 'https://example.com',
			...(roles
				? {
						user: {
							userId: personIdFromStored('user-1'),
							email: 'user@example.com',
							displayName: 'User',
							roles,
						},
					}
				: {}),
		})
	const callers = [callerFor(null), callerFor([]), callerFor(['admin'])]
	const flagStates = [null, {} as CallerFeatureFlags, allFlagsOn]
	const sawDifferentSubsets = new Set<number>()
	for (const caller of callers) {
		for (const flags of flagStates) {
			const eagerNames = filterCapabilityRegistryForCaller(
				eager,
				caller,
				flags,
			).capabilityList.map((capability) => capability.name)
			const filtered = filterCapabilityRegistryForCaller(
				fromManifest,
				caller,
				flags,
			)
			expect(
				filtered.capabilityList.map((capability) => capability.name),
			).toEqual(eagerNames)
			expect(jsonClone(filtered.capabilitySpecs)).toStrictEqual(
				jsonClone(
					filterCapabilityRegistryForCaller(eager, caller, flags)
						.capabilitySpecs,
				),
			)
			sawDifferentSubsets.add(eagerNames.length)
		}
	}
	// The matrix must exercise role and flag gating, not only the full set.
	expect(sawDifferentSubsets.size).toBeGreaterThan(2)
})

test('search returns the same results from the manifest registry', async () => {
	const { eager, fromManifest } = await buildEagerAndManifestRegistries()
	const queries = [
		'list my secrets',
		'send an email',
		'create a job that runs every hour',
		'publish a package',
		'read a file',
		'storage sql query',
		'webhook',
		'invite someone to my org',
	]
	const search = (registry: typeof eager, query: string, domain?: string) =>
		searchUnified({
			env: {} as Env,
			query,
			limit: 10,
			registry,
			optionalRows: {
				packageRows: [],
				userSecretRows: [],
				userIntegrationRows: [],
			},
			...(domain ? { domain } : {}),
		})
	const searchResult = async (
		registry: typeof eager,
		query: string,
		domain?: string,
	) => withoutTimings(jsonClone(await search(registry, query, domain)))
	for (const query of queries) {
		expect(await searchResult(fromManifest, query)).toStrictEqual(
			await searchResult(eager, query),
		)
	}
	expect(await searchResult(fromManifest, 'list', 'secrets')).toStrictEqual(
		await searchResult(eager, 'list', 'secrets'),
	)
})

test('manifest handlers dispatch to the real capability handler', async () => {
	const realDomains = await loadRealDomains()
	const manifestDomains = await loadBuiltinDomains()
	const ctx = { marker: 'ctx' } as never
	for (const [index, domain] of manifestDomains.entries()) {
		const realCapabilities = new Map(
			realDomains[index]!.capabilities.map((capability) => [
				capability.name,
				capability,
			]),
		)
		for (const capability of domain.capabilities) {
			const real = realCapabilities.get(capability.name)!
			const result = { name: capability.name }
			const spy = vi.spyOn(real, 'handler').mockResolvedValue(result)
			const args = { input: capability.name }
			await expect(capability.handler(args, ctx)).resolves.toBe(result)
			expect(spy).toHaveBeenCalledWith(args, ctx)
			spy.mockRestore()
		}
	}
})
