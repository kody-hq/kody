import { expect, test, vi } from 'vitest'
import { builtinDomainModuleLoaders } from './builtin-domains.ts'

const domainModulePaths = {
	access: './access/domain.ts',
	account: './account/domain.ts',
	admin: './admin/domain.ts',
	apps: './apps/domain.ts',
	chat: './chat/domain.ts',
	community: './community/domain.ts',
	coding: './coding/domain.ts',
	email: './email/domain.ts',
	executionContexts: './execution-contexts/domain.ts',
	files: './files/domain.ts',
	follow: './follow/domain.ts',
	integrations: './integrations/domain.ts',
	jobs: './jobs/domain.ts',
	mcpServers: './mcp-servers/domain.ts',
	meta: './meta/domain.ts',
	profiles: './profiles/domain.ts',
	orgs: './orgs/domain.ts',
	packages: './packages/domain.ts',
	repo: './repo/domain.ts',
	runs: './runs/domain.ts',
	secrets: './secrets/domain.ts',
	storage: './storage/domain.ts',
	webhooks: './webhooks/domain.ts',
} as const

test('every builtin domain module is covered by this test', () => {
	expect(Object.keys(domainModulePaths).sort()).toEqual(
		Object.keys(builtinDomainModuleLoaders).sort(),
	)
})

test('listing, filtering, and search specs load no domain module; dispatch loads only the called domain', async () => {
	const dispatchedDomain = 'storage'
	const evaluatedDomains: Array<string> = []
	vi.resetModules()
	for (const [name, modulePath] of Object.entries(domainModulePaths)) {
		if (name === dispatchedDomain) continue
		vi.doMock(modulePath, () => {
			evaluatedDomains.push(name)
			throw new Error(`domain module "${name}" must not load`)
		})
	}
	const storageModule = await import('./storage/domain.ts')
	const { getStaticRegistry } = await import('./registry.ts')
	const registry = await getStaticRegistry()
	expect(Object.keys(registry.capabilitySpecs).length).toBeGreaterThan(300)
	expect(
		Object.keys(registry.capabilityToolDescriptors).length,
	).toBeGreaterThan(300)
	expect(evaluatedDomains).toEqual([])

	const realCapability = storageModule.storageDomain.capabilities[0]!
	const result = { ok: true }
	vi.spyOn(realCapability, 'handler').mockResolvedValue(result)
	await expect(
		registry.capabilityMap[realCapability.name]!.handler({}, {} as never),
	).resolves.toBe(result)
	expect(evaluatedDomains).toEqual([])
	for (const name of Object.keys(domainModulePaths))
		vi.doUnmock(domainModulePaths[name as keyof typeof domainModulePaths])
})

test('non-admin index registry loads neither admin index nor any domain detail slice; hydrating one domain loads only that slice', async () => {
	const loadedManifestSlices: Array<string> = []
	const detailDomains = Object.keys(domainModulePaths).filter(
		(name) => name !== 'secrets',
	)
	vi.resetModules()
	vi.doMock('./manifest/admin-index.generated.mjs', () => {
		loadedManifestSlices.push('admin-index')
		throw new Error('admin-index slice must not load for non-admin callers')
	})
	for (const domainName of detailDomains) {
		vi.doMock(`./manifest/domain-${domainName}.generated.mjs`, () => {
			loadedManifestSlices.push(`domain-${domainName}`)
			throw new Error(`domain detail slice "${domainName}" must not load`)
		})
	}
	try {
		const { getStaticCapabilityIndexRegistry } = await import('./registry.ts')
		const { loadBuiltinCapabilityDetail } = await import('./builtin-domains.ts')
		const registry = await getStaticCapabilityIndexRegistry({
			includeAdmin: false,
		})
		expect(Object.keys(registry.capabilitySpecs).length).toBeGreaterThan(250)
		expect(
			registry.capabilityDomains.map((domain) => domain.name),
		).not.toContain('admin')
		expect(loadedManifestSlices).toEqual([])

		const secretSpec = Object.values(registry.capabilitySpecs).find(
			(spec) => spec.domain === 'secrets',
		)
		expect(secretSpec).toBeDefined()
		const detail = await loadBuiltinCapabilityDetail(
			'secrets',
			secretSpec!.name,
		)
		expect(detail?.inputTypeDefinition).toBeTruthy()
		expect(loadedManifestSlices).toEqual([])
	} finally {
		vi.doUnmock('./manifest/admin-index.generated.mjs')
		for (const domainName of detailDomains) {
			vi.doUnmock(`./manifest/domain-${domainName}.generated.mjs`)
		}
	}
})

test('index registry plus on-demand detail hydration matches full static registry specs', async () => {
	vi.resetModules()
	const { getStaticCapabilityIndexRegistry, getStaticRegistry } =
		await import('./registry.ts')
	const { loadBuiltinDomainDetails } = await import('./builtin-domains.ts')
	const [indexRegistry, fullRegistry] = await Promise.all([
		getStaticCapabilityIndexRegistry({ includeAdmin: true }),
		getStaticRegistry(),
	])
	expect(indexRegistry.capabilityDomains).toEqual(
		fullRegistry.capabilityDomains,
	)
	expect(Object.keys(indexRegistry.capabilitySpecs).sort()).toEqual(
		Object.keys(fullRegistry.capabilitySpecs).sort(),
	)
	const detailsByDomain = new Map(
		await Promise.all(
			fullRegistry.capabilityDomains.map(
				async (domain) =>
					[domain.name, await loadBuiltinDomainDetails(domain.name)] as const,
			),
		),
	)
	for (const [name, fullSpec] of Object.entries(fullRegistry.capabilitySpecs)) {
		const indexSpec = indexRegistry.capabilitySpecs[name]!
		const detail = detailsByDomain.get(indexSpec.domain)?.[name]
		expect(detail).toBeDefined()
		expect({
			...indexSpec,
			...detail,
		}).toEqual(fullSpec)
	}
})
