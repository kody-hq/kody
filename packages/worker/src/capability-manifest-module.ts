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
 *   names for all non-admin domains (no JSON Schemas or type definitions).
 * - `manifest/admin-index.generated.mjs`: lightweight metadata for the `admin`
 *   domain, used by callers that request the admin index or the full manifest.
 * - `manifest/domain-<name>.generated.mjs`: per-domain schemas and type
 *   definitions. Detail consumers load individual slices; full-manifest
 *   consumers load them all. The app front reads the assembled manifest via
 *   runtime RPC and projects the requested index or details from it.
 */

type DomainDetailsModule = {
	capabilityManifestDomainDetails: CapabilityManifestDomainDetails
}

function asTypedModule<T>(modulePromise: Promise<unknown>): Promise<T> {
	return modulePromise as Promise<T>
}

const canonicalDomainOrder: ReadonlyArray<string> = [
	'access',
	'account',
	'admin',
	'apps',
	'chat',
	'community',
	'coding',
	'email',
	'executionContexts',
	'files',
	'follow',
	'integrations',
	'jobs',
	'mcpServers',
	'meta',
	'profiles',
	'orgs',
	'packages',
	'repo',
	'runs',
	'secrets',
	'storage',
	'webhooks',
]

function loadLocalDomainDetails(
	domainName: string,
): Promise<DomainDetailsModule> {
	switch (domainName) {
		case 'access':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-access.generated.mjs'),
			)
		case 'account':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-account.generated.mjs'),
			)
		case 'admin':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-admin.generated.mjs'),
			)
		case 'apps':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-apps.generated.mjs'),
			)
		case 'chat':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-chat.generated.mjs'),
			)
		case 'community':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-community.generated.mjs'),
			)
		case 'coding':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-coding.generated.mjs'),
			)
		case 'email':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-email.generated.mjs'),
			)
		case 'executionContexts':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-executionContexts.generated.mjs'),
			)
		case 'files':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-files.generated.mjs'),
			)
		case 'follow':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-follow.generated.mjs'),
			)
		case 'integrations':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-integrations.generated.mjs'),
			)
		case 'jobs':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-jobs.generated.mjs'),
			)
		case 'mcpServers':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-mcpServers.generated.mjs'),
			)
		case 'meta':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-meta.generated.mjs'),
			)
		case 'profiles':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-profiles.generated.mjs'),
			)
		case 'orgs':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-orgs.generated.mjs'),
			)
		case 'packages':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-packages.generated.mjs'),
			)
		case 'repo':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-repo.generated.mjs'),
			)
		case 'runs':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-runs.generated.mjs'),
			)
		case 'secrets':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-secrets.generated.mjs'),
			)
		case 'storage':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-storage.generated.mjs'),
			)
		case 'webhooks':
			return asTypedModule(
				import('./mcp/capabilities/manifest/domain-webhooks.generated.mjs'),
			)
		default:
			return Promise.reject(
				new Error(`Unknown builtin manifest domain "${domainName}"`),
			)
	}
}

export async function importCapabilityManifestIndex(): Promise<{
	capabilityManifestIndex: CapabilityManifestIndex
}> {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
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
	} else {
		return asTypedModule(
			import('./mcp/capabilities/manifest/index.generated.mjs'),
		)
	}
}

export async function importCapabilityManifestAdminIndex(): Promise<{
	capabilityManifestAdminIndex: CapabilityManifestIndex
}> {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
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
	} else {
		return asTypedModule(
			import('./mcp/capabilities/manifest/admin-index.generated.mjs'),
		)
	}
}

export async function importCapabilityManifestDomainDetails(
	domainName: string,
): Promise<{
	capabilityManifestDomainDetails: CapabilityManifestDomainDetails
}> {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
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
	} else {
		return loadLocalDomainDetails(domainName)
	}
}

export async function importCapabilityManifest(): Promise<{
	capabilityManifest: {
		domains: ReadonlyArray<CapabilityManifestDomain>
	}
}> {
	if (typeof __KODY_APP_FRONT__ !== 'undefined' && __KODY_APP_FRONT__) {
		return requirePackageAppCapabilityRuntime(
			workers.env,
		).readBuiltinCapabilityManifest()
	} else {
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
							`Builtin manifest domain "${domainName}" is missing from the index; run pnpm run capabilities:manifest`,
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
										`Builtin capability "${capability.name}" is missing from domain "${domainName}" details; run pnpm run capabilities:manifest`,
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
