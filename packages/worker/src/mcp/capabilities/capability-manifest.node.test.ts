import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { personIdFromStored } from '@kody-internal/shared/owner-person-ids.ts'
import { expect, test, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createMcpCallerContext } from '#mcp/context.ts'
import { searchUnified } from '#mcp/tools/search.ts'
import {
	importCapabilityManifest,
	importCapabilityManifestAdminIndex,
	importCapabilityManifestDomainDetails,
	importCapabilityManifestIndex,
} from '#worker/capability-manifest-module.ts'
import {
	filterCapabilityRegistryForCaller,
	type CallerFeatureFlags,
} from './access-control.ts'
import {
	buildCapabilityRegistry,
	getSchemaPropertyNames,
	getSchemaRequiredFields,
} from './build-capability-registry.ts'
import {
	builtinDomainModuleLoaders,
	loadBuiltinDomainModule,
	loadBuiltinDomains,
} from './builtin-domains.ts'
import { builtinCapabilityNames } from './builtin-capability-names.generated.ts'
import { builtinCapabilityAccess } from './builtin-capability-access.generated.ts'
import type { PackageAppCapabilityAccess } from './package-app-access.ts'
import type { Capability, DomainSpec } from './types.ts'

const manifestDirPath = fileURLToPath(new URL('./manifest', import.meta.url))
const namesPath = fileURLToPath(
	new URL('./builtin-capability-names.generated.ts', import.meta.url),
)
const accessPath = fileURLToPath(
	new URL('./builtin-capability-access.generated.ts', import.meta.url),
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

function createIndexDomain(domain: DomainSpec) {
	const { capabilities, ...rest } = domain
	return {
		...rest,
		capabilities: capabilities.map((capability) => {
			const clean = withoutHandler(capability)
			const {
				inputSchema: _inputSchema,
				outputSchema: _outputSchema,
				inputTypeDefinition: _inputTypeDefinition,
				outputTypeDefinition: _outputTypeDefinition,
				...indexFields
			} = clean
			return {
				...indexFields,
				inputFields: getSchemaPropertyNames(capability.inputSchema),
				requiredInputFields: getSchemaRequiredFields(capability.inputSchema),
				outputFields: capability.outputSchema
					? getSchemaPropertyNames(capability.outputSchema)
					: [],
			}
		}),
	}
}

function createDomainDetails(domain: DomainSpec) {
	return Object.fromEntries(
		domain.capabilities.map((capability) => [
			capability.name,
			{
				inputSchema: capability.inputSchema,
				...(capability.outputSchema !== undefined
					? { outputSchema: capability.outputSchema }
					: {}),
				inputTypeDefinition: capability.inputTypeDefinition,
				...(capability.outputTypeDefinition !== undefined
					? { outputTypeDefinition: capability.outputTypeDefinition }
					: {}),
			},
		]),
	)
}

// Type definitions include the same field documentation across many APIs.
// Share long lines only where their repetition pays for the extra JS.
function sharedTypeLines(details: ReturnType<typeof createDomainDetails>) {
	const uses = new Map<string, number>()
	for (const { inputTypeDefinition, outputTypeDefinition } of Object.values(
		details,
	)) {
		for (const definition of [inputTypeDefinition, outputTypeDefinition]) {
			if (typeof definition !== 'string') continue
			for (const line of definition.split('\n')) {
				if (line.length >= 48) uses.set(line, (uses.get(line) ?? 0) + 1)
			}
		}
	}
	const lines = new Map<string, string>()
	let savings = 0
	for (const [line, count] of uses) {
		if (count < 2) continue
		const name = 'line' + lines.size
		const saved =
			(count - 1) * line.length - count * (name.length + 8) - name.length - 10
		if (saved <= 0) continue
		lines.set(line, name)
		savings += saved
	}
	if (savings < 4096) lines.clear()
	return lines
}

function serializeDomainDetails(
	details: ReturnType<typeof createDomainDetails>,
) {
	const declaration = 'export const capabilityManifestDomainDetails = '
	// Keep small domains as plain data. For large repeated schemas, generate
	// independent objects per use so a consumer cannot mutate another API's
	// schema. This reduces retained module source without changing the output.
	const plain = declaration + JSON.stringify(details) + '\n'
	const minimumSavings = 4 * 1024
	if (plain.length < minimumSavings) return plain
	const lines = sharedTypeLines(details)
	const counts = new Map<string, number>()
	function collect(value: unknown) {
		if (!value || typeof value !== 'object') return
		const json = JSON.stringify(value)
		if (json.length >= 48) {
			const uses = (counts.get(json) ?? 0) + 1
			counts.set(json, uses)
			// A repeated parent emits its children only once, inside its
			// factory. Count those children again only if they occur elsewhere.
			if (uses > 1) return
		}
		for (const item of Object.values(value)) collect(item)
	}
	collect(details)
	const factories = new Map<string, string>()
	function serialize(value: unknown, inline = false): string {
		const json = JSON.stringify(value)
		if (lines.size && typeof value === 'string' && value.includes('\n')) {
			const parts = value.split('\n')
			if (parts.some((line) => lines.has(line))) {
				return (
					'[' +
					parts
						.map((line) => lines.get(line) ?? JSON.stringify(line))
						.join(',') +
					"].join('\\n')"
				)
			}
		}
		if (!inline && (counts.get(json) ?? 0) > 1) {
			let factory = factories.get(json)
			if (!factory) {
				factory = `detail${factories.size}`
				factories.set(json, factory)
			}
			return `${factory}()`
		}
		if (Array.isArray(value)) {
			return `[${value.map((item) => serialize(item)).join(',')}]`
		}
		if (value && typeof value === 'object') {
			const entries = Object.entries(value).map(
				([key, item]) =>
					`${key === '__proto__' ? '["__proto__"]' : JSON.stringify(key)}:${serialize(item)}`,
			)
			return `{${entries.join(',')}}`
		}
		return json
	}
	const body = serialize(details)
	const declarations = Array.from(
		lines,
		([line, name]) => `const ${name}=${JSON.stringify(line)}\n`,
	)
	for (const [json, factory] of factories) {
		declarations.push(
			`function ${factory}(){return ${serialize(JSON.parse(json), true)}}\n`,
		)
	}
	const compact = `${declarations.join('')}${declaration}${body}\n`
	return plain.length - compact.length >= minimumSavings ? compact : plain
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
	const expectedNonAdminIndex = {
		domains: realDomains
			.filter((domain) => domain.name !== 'admin')
			.map(createIndexDomain),
	}
	const expectedAdminIndex = {
		domains: realDomains
			.filter((domain) => domain.name === 'admin')
			.map(createIndexDomain),
	}
	const expectedDomainDetails = Object.fromEntries(
		realDomains.map((domain) => [domain.name, createDomainDetails(domain)]),
	)
	const names = [
		...new Set(
			realDomains.flatMap((domain) =>
				domain.capabilities.map((capability) => capability.name),
			),
		),
	].sort()
	const access = jsonClone(
		projectPackageAppAccess(
			realDomains.flatMap((domain) => domain.capabilities),
		),
	)
	// Every derived artifact must survive JSON serialization unchanged.
	expect(jsonClone(expected)).toStrictEqual(expected)
	expect(jsonClone(expectedNonAdminIndex)).toStrictEqual(expectedNonAdminIndex)
	expect(jsonClone(expectedAdminIndex)).toStrictEqual(expectedAdminIndex)
	if (process.env.KODY_UPDATE_CAPABILITY_MANIFEST) {
		await mkdir(manifestDirPath, { recursive: true })
		const expectedFiles = new Set<string>([
			'index.generated.mjs',
			'admin-index.generated.mjs',
			...realDomains.map((domain) => `domain-${domain.name}.generated.mjs`),
		])
		await writeFile(
			path.join(manifestDirPath, 'index.generated.mjs'),
			`// Generated by \`pnpm run capabilities:manifest\`. Do not edit.\nexport const capabilityManifestIndex = ${JSON.stringify(expectedNonAdminIndex)}\n`,
		)
		await writeFile(
			path.join(manifestDirPath, 'admin-index.generated.mjs'),
			`// Generated by \`pnpm run capabilities:manifest\`. Do not edit.\nexport const capabilityManifestAdminIndex = ${JSON.stringify(expectedAdminIndex)}\n`,
		)
		for (const domain of realDomains) {
			const details = serializeDomainDetails(createDomainDetails(domain))
			await writeFile(
				path.join(manifestDirPath, `domain-${domain.name}.generated.mjs`),
				`// Generated by \`pnpm run capabilities:manifest\`. Do not edit.\n${details}`,
			)
		}
		for (const existing of await readdir(manifestDirPath)) {
			if (existing.endsWith('.generated.mjs') && !expectedFiles.has(existing)) {
				await unlink(path.join(manifestDirPath, existing))
			}
		}
		await writeFile(
			namesPath,
			'// Generated by `pnpm run capabilities:manifest`. Do not edit.\n' +
				'export const builtinCapabilityNames: ReadonlySet<string> = new Set([\n' +
				names.map((name) => `\t'${name}',\n`).join('') +
				'])\n',
		)
		await writeFile(
			accessPath,
			execFileSync('oxfmt', ['--stdin-filepath', accessPath], {
				input:
					'// Generated by `pnpm run capabilities:manifest`. Do not edit.\n' +
					"import type { PackageAppCapabilityAccess } from './package-app-access.ts'\n\n" +
					'export const builtinCapabilityAccess: ReadonlyMap<string, PackageAppCapabilityAccess> = new Map(' +
					JSON.stringify(access) +
					')\n',
			}),
		)
		return
	}
	expect([...builtinCapabilityNames]).toStrictEqual(names)
	expect([...builtinCapabilityAccess]).toStrictEqual(access)
	const [{ capabilityManifestIndex }, { capabilityManifestAdminIndex }] =
		await Promise.all([
			importCapabilityManifestIndex(),
			importCapabilityManifestAdminIndex(),
		])
	expect(
		jsonClone(capabilityManifestIndex),
		'manifest/index.generated.mjs is stale: run pnpm run capabilities:manifest',
	).toStrictEqual(expectedNonAdminIndex)
	expect(
		jsonClone(capabilityManifestAdminIndex),
		'manifest/admin-index.generated.mjs is stale: run pnpm run capabilities:manifest',
	).toStrictEqual(expectedAdminIndex)
	for (const domain of realDomains) {
		const { capabilityManifestDomainDetails } =
			await importCapabilityManifestDomainDetails(domain.name)
		expect(
			jsonClone(capabilityManifestDomainDetails),
			`manifest/domain-${domain.name}.generated.mjs is stale: run pnpm run capabilities:manifest`,
		).toStrictEqual(expectedDomainDetails[domain.name])
	}
	const { capabilityManifest } = await importCapabilityManifest()
	expect(
		jsonClone(capabilityManifest),
		'assembled capabilityManifest is stale: run pnpm run capabilities:manifest',
	).toStrictEqual(expected)
})

test('repeated room schemas are equal and can be edited independently', async () => {
	const { capabilityManifestDomainDetails: details } =
		await importCapabilityManifestDomainDetails('chat')
	const readId = details.chatRead?.inputSchema.properties?.room_id
	const sendId = details.chatSend?.inputSchema.properties?.room_id
	expect(readId).toMatchObject({ format: 'uuid' })
	expect(sendId).toStrictEqual(readId)
	expect(sendId).not.toBe(readId)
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
