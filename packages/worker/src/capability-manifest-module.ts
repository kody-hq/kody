import type {
	CapabilityManifestCapability,
	CapabilityManifestDomain,
	CapabilityManifestDomainDetails,
	CapabilityManifestIndex,
	CapabilityManifestIndexDomain,
} from './mcp/capabilities/capability-manifest.generated.d.mts'
import {
	getSchemaPropertyNames,
	getSchemaRequiredFields,
} from './mcp/capabilities/build-capability-registry.ts'
import * as workers from 'cloudflare:workers'
import { requirePackageAppCapabilityRuntime } from './runtime-worker-service.ts'

/**
 * Loads the committed sliced builtin capability manifest.
 *
 * Wrangler keeps a relative `import()` specifier as written and resolves it
 * against the bundled entry at the `src` root, while it uploads each manifest
 * slice at its path under `src`. This module lives at the `src` root so the
 * two agree, the same way `guide-catalog-modules.ts` loads the guide catalog.
 *
 * Slices:
 * - `manifest/index.generated.mjs`: lightweight metadata + precomputed field
 *   names for all 21 non-admin domains (no JSON Schemas or type definitions).
 * - `manifest/admin-index.generated.mjs`: lightweight metadata for the `admin`
 *   domain, loaded only for admin callers or full-manifest consumers.
 * - `manifest/domain-<name>.generated.mjs`: per-domain schemas and type
 *   definitions, loaded on demand only for the domains a request touches.
 */

type DomainDetailsModule = {
	capabilityManifestDomainDetails: CapabilityManifestDomainDetails
}

function asTypedModule<T>(modulePromise: Promise<unknown>): Promise<T> {
	return modulePromise as Promise<T>
}

const domainDetailModuleLoaders: Readonly<
	Record<string, () => Promise<DomainDetailsModule>>
> = {
	access: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-access.generated.mjs'),
		),
	account: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-account.generated.mjs'),
		),
	admin: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-admin.generated.mjs'),
		),
	apps: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-apps.generated.mjs'),
		),
	community: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-community.generated.mjs'),
		),
	coding: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-coding.generated.mjs'),
		),
	email: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-email.generated.mjs'),
		),
	executionContexts: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-executionContexts.generated.mjs'),
		),
	files: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-files.generated.mjs'),
		),
	follow: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-follow.generated.mjs'),
		),
	integrations: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-integrations.generated.mjs'),
		),
	jobs: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-jobs.generated.mjs'),
		),
	mcpServers: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-mcpServers.generated.mjs'),
		),
	meta: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-meta.generated.mjs'),
		),
	profiles: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-profiles.generated.mjs'),
		),
	orgs: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-orgs.generated.mjs'),
		),
	packages: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-packages.generated.mjs'),
		),
	repo: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-repo.generated.mjs'),
		),
	runs: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-runs.generated.mjs'),
		),
	secrets: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-secrets.generated.mjs'),
		),
	storage: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-storage.generated.mjs'),
		),
	webhooks: () =>
		asTypedModule(
			import('./mcp/capabilities/manifest/domain-webhooks.generated.mjs'),
		),
}

const canonicalDomainOrder = Object.keys(domainDetailModuleLoaders)

function isPackageAppFront() {
	return typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__
}

export async function importCapabilityManifestIndex(): Promise<{
	capabilityManifestIndex: CapabilityManifestIndex
}> {
	if (isPackageAppFront()) {
		const { capabilityManifest } = await requirePackageAppCapabilityRuntime(
			workers.env,
		).readBuiltinCapabilityManifest()
		return {
			capabilityManifestIndex: {
				domains: capabilityManifest.domains
					.filter((domain) => domain.name !== 'admin')
					.map(projectDomainToIndex),
			},
		}
	}
	return asTypedModule(
		import('./mcp/capabilities/manifest/index.generated.mjs'),
	)
}

export async function importCapabilityManifestAdminIndex(): Promise<{
	capabilityManifestAdminIndex: CapabilityManifestIndex
}> {
	if (isPackageAppFront()) {
		const { capabilityManifest } = await requirePackageAppCapabilityRuntime(
			workers.env,
		).readBuiltinCapabilityManifest()
		return {
			capabilityManifestAdminIndex: {
				domains: capabilityManifest.domains
					.filter((domain) => domain.name === 'admin')
					.map(projectDomainToIndex),
			},
		}
	}
	return asTypedModule(
		import('./mcp/capabilities/manifest/admin-index.generated.mjs'),
	)
}

export async function importCapabilityManifestDomainDetails(
	domainName: string,
): Promise<{
	capabilityManifestDomainDetails: CapabilityManifestDomainDetails
}> {
	if (isPackageAppFront()) {
		const { capabilityManifest } = await requirePackageAppCapabilityRuntime(
			workers.env,
		).readBuiltinCapabilityManifest()
		const domain = capabilityManifest.domains.find(
			(candidate) => candidate.name === domainName,
		)
		if (!domain) {
			throw new Error(`Unknown builtin manifest domain "${domainName}"`)
		}
		return {
			capabilityManifestDomainDetails: Object.fromEntries(
				domain.capabilities.map((capability) => [
					capability.name,
					{
						inputSchema: capability.inputSchema,
						...(capability.outputSchema
							? { outputSchema: capability.outputSchema }
							: {}),
						inputTypeDefinition: capability.inputTypeDefinition,
						...(capability.outputTypeDefinition
							? { outputTypeDefinition: capability.outputTypeDefinition }
							: {}),
					},
				]),
			),
		}
	}
	if (!Object.hasOwn(domainDetailModuleLoaders, domainName)) {
		throw new Error(`Unknown builtin manifest domain "${domainName}"`)
	}
	return domainDetailModuleLoaders[domainName]!()
}

export async function importCapabilityManifest(): Promise<{
	capabilityManifest: {
		domains: ReadonlyArray<CapabilityManifestDomain>
	}
}> {
	if (isPackageAppFront()) {
		return requirePackageAppCapabilityRuntime(
			workers.env,
		).readBuiltinCapabilityManifest()
	}
	const [{ capabilityManifestIndex }, { capabilityManifestAdminIndex }] =
		await Promise.all([
			importCapabilityManifestIndex(),
			importCapabilityManifestAdminIndex(),
		])
	const indexByDomain = new Map<string, CapabilityManifestIndexDomain>(
		[
			...capabilityManifestIndex.domains,
			...capabilityManifestAdminIndex.domains,
		].map((domain) => [domain.name, domain]),
	)
	const domains = await Promise.all(
		canonicalDomainOrder.map(
			async (domainName): Promise<CapabilityManifestDomain> => {
				const indexDomain = indexByDomain.get(domainName)
				if (!indexDomain) {
					throw new Error(
						`Builtin manifest domain "${domainName}" is missing from the index; run npm run capabilities:manifest`,
					)
				}
				const { capabilityManifestDomainDetails } =
					await importCapabilityManifestDomainDetails(domainName)
				return {
					...indexDomain,
					capabilities: indexDomain.capabilities.map(
						(capability): CapabilityManifestCapability => {
							const detail = capabilityManifestDomainDetails[capability.name]
							if (!detail) {
								throw new Error(
									`Builtin capability "${capability.name}" is missing from domain "${domainName}" details; run npm run capabilities:manifest`,
								)
							}
							const {
								inputFields: _inputFields,
								requiredInputFields: _requiredInputFields,
								outputFields: _outputFields,
								...rest
							} = capability
							return {
								...rest,
								...detail,
							}
						},
					),
				}
			},
		),
	)
	return { capabilityManifest: { domains } }
}

function projectDomainToIndex(
	domain: CapabilityManifestDomain,
): CapabilityManifestIndexDomain {
	return {
		...domain,
		capabilities: domain.capabilities.map((capability) => {
			const {
				inputSchema,
				outputSchema,
				inputTypeDefinition: _inputTypeDefinition,
				outputTypeDefinition: _outputTypeDefinition,
				...rest
			} = capability
			return {
				...rest,
				inputFields: getSchemaPropertyNames(inputSchema),
				requiredInputFields: getSchemaRequiredFields(inputSchema),
				outputFields: outputSchema ? getSchemaPropertyNames(outputSchema) : [],
			}
		}),
	}
}
