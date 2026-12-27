import type { JsonSchemaToolDescriptors } from '@cloudflare/codemode'
import type {
	CapabilityManifestIndexCapability,
	CapabilityManifestIndexDomain,
} from './capability-manifest.generated.d.mts'
import { defineDomain } from './define-domain.ts'
import type { CapabilityDomain } from './domain-metadata.ts'
import type {
	Capability,
	CapabilityDomainMetadata,
	CapabilityJsonSchema,
	CapabilitySpec,
	DomainSpec,
} from './types.ts'

export type IndexedDomainSpec = Omit<
	CapabilityManifestIndexDomain,
	'capabilities'
> & {
	capabilities: ReadonlyArray<
		CapabilityManifestIndexCapability & { handler: Capability['handler'] }
	>
}

const emptyIndexInputSchema: CapabilityJsonSchema = Object.freeze({
	type: 'object',
	properties: {},
})

export type BuiltCapabilityRegistry = {
	capabilityList: Array<Capability>
	capabilityDomains: ReadonlyArray<CapabilityDomainMetadata>
	capabilityDomainDescriptionsByName: Record<CapabilityDomain, string>
	capabilityMap: Record<string, Capability>
	capabilitySpecs: Record<string, CapabilitySpec>
	capabilityToolDescriptors: JsonSchemaToolDescriptors
	capabilityHandlers: Record<string, Capability['handler']>
}

export function buildCapabilityRegistryFromIndex(
	indexDomains: ReadonlyArray<IndexedDomainSpec>,
	extraDomains: ReadonlyArray<DomainSpec> = [],
): BuiltCapabilityRegistry {
	const normalizedExtra = extraDomains.map((domain) => defineDomain(domain))

	const seenRegistryDomains = new Set<CapabilityDomain>()
	for (const domain of indexDomains) {
		if (seenRegistryDomains.has(domain.name)) {
			throw new Error(`Duplicate domain registration: ${domain.name}`)
		}
		seenRegistryDomains.add(domain.name)
	}
	for (const domain of normalizedExtra) {
		if (seenRegistryDomains.has(domain.name)) {
			throw new Error(`Duplicate domain registration: ${domain.name}`)
		}
		seenRegistryDomains.add(domain.name)
	}

	const advertisedIndex = indexDomains.filter((domain) => !domain.unadvertised)
	const advertisedExtra = normalizedExtra.filter(
		(domain) => !domain.unadvertised,
	)

	const capabilityDomains: ReadonlyArray<CapabilityDomainMetadata> = [
		...advertisedIndex.map((domain) => ({
			name: domain.name,
			description: domain.description,
			...(domain.keywords ? { keywords: domain.keywords } : {}),
			...(domain.mcpServer ? { mcpServer: domain.mcpServer } : {}),
		})),
		...advertisedExtra.map((domain) => ({
			name: domain.name,
			description: domain.description,
			...(domain.keywords ? { keywords: domain.keywords } : {}),
			...(domain.mcpServer ? { mcpServer: domain.mcpServer } : {}),
		})),
	]

	const capabilityDomainDescriptionsByName = Object.fromEntries(
		capabilityDomains.map((domain) => [domain.name, domain.description]),
	) as Record<CapabilityDomain, string>

	const indexCapabilities: Array<Capability> = indexDomains.flatMap((domain) =>
		domain.capabilities.map((capability): Capability => {
			const {
				inputFields: _inputFields,
				requiredInputFields: _requiredInputFields,
				outputFields: _outputFields,
				...rest
			} = capability
			return {
				...rest,
				inputSchema: emptyIndexInputSchema,
				inputTypeDefinition: '',
			}
		}),
	)
	const extraCapabilities = normalizedExtra.flatMap(
		(domain) => domain.capabilities,
	)
	const capabilityList = [...indexCapabilities, ...extraCapabilities]
	const capabilityMap = createCapabilityMap(capabilityList)

	const indexSpecsEntries = advertisedIndex.flatMap((domain) =>
		domain.capabilities.map(
			(capability) =>
				[
					capability.name,
					{
						name: capability.name,
						domain: capability.domain,
						description: capability.description,
						keywords: capability.keywords,
						readOnly: capability.readOnly,
						idempotent: capability.idempotent,
						destructive: capability.destructive,
						orgPermission: capability.orgPermission,
						...(capability.requiredRole
							? { requiredRole: capability.requiredRole }
							: {}),
						...(capability.requiredPermission
							? { requiredPermission: capability.requiredPermission }
							: {}),
						...(capability.featureFlag
							? { featureFlag: capability.featureFlag }
							: {}),
						source: capability.source ?? 'builtin',
						...(capability.mcpServer
							? { mcpServer: capability.mcpServer }
							: {}),
						inputFields: [...capability.inputFields],
						requiredInputFields: [...capability.requiredInputFields],
						outputFields: [...capability.outputFields],
						inputSchema: emptyIndexInputSchema,
						inputTypeDefinition: '',
					},
				] as const,
		),
	)
	const extraAdvertisedCapabilities = advertisedExtra.flatMap(
		(domain) => domain.capabilities,
	)
	const capabilitySpecs = {
		...(Object.fromEntries(indexSpecsEntries) as Record<
			string,
			CapabilitySpec
		>),
		...createCapabilitySpecs(extraAdvertisedCapabilities),
	}
	const capabilityHandlers = Object.fromEntries(
		Object.entries(capabilityMap).map(([name, capability]) => [
			name,
			capability.handler,
		]),
	) as Record<string, Capability['handler']>

	return {
		capabilityList,
		capabilityDomains,
		capabilityDomainDescriptionsByName,
		capabilityMap,
		capabilitySpecs,
		capabilityToolDescriptors: {},
		capabilityHandlers,
	}
}

export function buildCapabilityRegistry(
	domains: ReadonlyArray<DomainSpec>,
): BuiltCapabilityRegistry {
	const normalized = domains.map((domain) => defineDomain(domain))

	const seenRegistryDomains = new Set<CapabilityDomain>()
	for (const domain of normalized) {
		if (seenRegistryDomains.has(domain.name)) {
			throw new Error(`Duplicate domain registration: ${domain.name}`)
		}
		seenRegistryDomains.add(domain.name)
	}

	const advertised = normalized.filter((domain) => !domain.unadvertised)

	const capabilityDomains: ReadonlyArray<CapabilityDomainMetadata> =
		advertised.map((domain) => ({
			name: domain.name,
			description: domain.description,
			...(domain.keywords ? { keywords: domain.keywords } : {}),
			...(domain.mcpServer ? { mcpServer: domain.mcpServer } : {}),
		}))

	const capabilityDomainDescriptionsByName = Object.fromEntries(
		advertised.map((domain) => [domain.name, domain.description]),
	) as Record<CapabilityDomain, string>

	const capabilityList = normalized.flatMap((domain) => domain.capabilities)
	const advertisedCapabilities = advertised.flatMap(
		(domain) => domain.capabilities,
	)
	const capabilityMap = createCapabilityMap(capabilityList)
	const capabilitySpecs = createCapabilitySpecs(advertisedCapabilities)
	const capabilityToolDescriptors = createCapabilityToolDescriptors(
		advertisedCapabilities,
	)
	const capabilityHandlers = Object.fromEntries(
		Object.entries(capabilityMap).map(([name, capability]) => [
			name,
			capability.handler,
		]),
	) as Record<string, Capability['handler']>

	return {
		capabilityList,
		capabilityDomains,
		capabilityDomainDescriptionsByName,
		capabilityMap,
		capabilitySpecs,
		capabilityToolDescriptors,
		capabilityHandlers,
	}
}

/**
 * Extends an already-built registry (typically an isolate-memoized static
 * registry or index registry) with additional dynamic domains (e.g.
 * synthesized MCP servers) without re-normalizing or rebuilding the base
 * domains and capabilities.
 */
export function extendCapabilityRegistry(
	base: BuiltCapabilityRegistry,
	extraDomains: ReadonlyArray<DomainSpec>,
	options?: { includeToolDescriptors?: boolean },
): BuiltCapabilityRegistry {
	if (extraDomains.length === 0) return base
	const extra = buildCapabilityRegistry(extraDomains)
	const existingDomains = new Set<string>([
		...base.capabilityDomains.map((domain) => domain.name),
		...base.capabilityList.map((capability) => capability.domain),
	])
	for (const domain of extra.capabilityDomains) {
		if (existingDomains.has(domain.name)) {
			throw new Error(`Duplicate domain registration: ${domain.name}`)
		}
	}
	for (const capability of extra.capabilityList) {
		if (existingDomains.has(capability.domain)) {
			throw new Error(`Duplicate domain registration: ${capability.domain}`)
		}
	}
	const duplicateNames = extra.capabilityList
		.map((capability) => capability.name)
		.filter((name) => name in base.capabilityMap)
	if (duplicateNames.length > 0) {
		throw new Error(`Duplicate capability names: ${duplicateNames.join(', ')}`)
	}
	const includeToolDescriptors = options?.includeToolDescriptors ?? true
	return {
		capabilityList: [...base.capabilityList, ...extra.capabilityList],
		capabilityDomains: [...base.capabilityDomains, ...extra.capabilityDomains],
		capabilityDomainDescriptionsByName: {
			...base.capabilityDomainDescriptionsByName,
			...extra.capabilityDomainDescriptionsByName,
		},
		capabilityMap: {
			...base.capabilityMap,
			...extra.capabilityMap,
		},
		capabilitySpecs: {
			...base.capabilitySpecs,
			...extra.capabilitySpecs,
		},
		capabilityToolDescriptors: includeToolDescriptors
			? {
					...base.capabilityToolDescriptors,
					...extra.capabilityToolDescriptors,
				}
			: {},
		capabilityHandlers: {
			...base.capabilityHandlers,
			...extra.capabilityHandlers,
		},
	}
}

function createCapabilityMap(capabilities: Array<Capability>) {
	const entries = capabilities.map(
		(capability) => [capability.name, capability] as const,
	)
	const seenNames = new Set<string>()
	const duplicateNames = new Set<string>()
	for (const [name] of entries) {
		if (seenNames.has(name)) {
			duplicateNames.add(name)
		} else {
			seenNames.add(name)
		}
	}
	if (duplicateNames.size > 0) {
		throw new Error(
			`Duplicate capability names: ${[...duplicateNames].join(', ')}`,
		)
	}
	return Object.fromEntries(entries) as Record<string, Capability>
}

function createCapabilitySpecs(capabilities: Array<Capability>) {
	const entries = capabilities.map(
		(capability) =>
			[
				capability.name,
				{
					name: capability.name,
					domain: capability.domain,
					description: capability.description,
					keywords: capability.keywords,
					readOnly: capability.readOnly,
					idempotent: capability.idempotent,
					destructive: capability.destructive,
					orgPermission: capability.orgPermission,
					...(capability.requiredRole
						? { requiredRole: capability.requiredRole }
						: {}),
					...(capability.requiredPermission
						? { requiredPermission: capability.requiredPermission }
						: {}),
					...(capability.featureFlag
						? { featureFlag: capability.featureFlag }
						: {}),
					source: capability.source ?? 'builtin',
					...(capability.mcpServer ? { mcpServer: capability.mcpServer } : {}),
					inputFields: getSchemaPropertyNames(capability.inputSchema),
					requiredInputFields: getSchemaRequiredFields(capability.inputSchema),
					outputFields: capability.outputSchema
						? getSchemaPropertyNames(capability.outputSchema)
						: [],
					inputSchema: capability.inputSchema,
					...(capability.outputSchema
						? { outputSchema: capability.outputSchema }
						: {}),
					inputTypeDefinition: capability.inputTypeDefinition,
					...(capability.outputTypeDefinition
						? { outputTypeDefinition: capability.outputTypeDefinition }
						: {}),
				},
			] as const,
	)
	return Object.fromEntries(entries) as Record<string, CapabilitySpec>
}

function createCapabilityToolDescriptors(capabilities: Array<Capability>) {
	const entries = capabilities.map(
		(capability) =>
			[
				capability.name,
				{
					description: capability.description,
					inputSchema: capability.inputSchema,
					...(capability.outputSchema
						? { outputSchema: capability.outputSchema }
						: {}),
				},
			] as const,
	)
	return Object.fromEntries(entries) as JsonSchemaToolDescriptors
}

export function getSchemaPropertyNames(schema: unknown) {
	const properties = getSchemaRecordProperty(schema, 'properties')
	if (properties && Object.keys(properties).length > 0) {
		return Object.keys(properties)
	}
	const variants = getSchemaObjectVariants(schema)
	return [
		...new Set(variants.flatMap((variant) => Object.keys(variant.properties))),
	]
}

export function getSchemaRequiredFields(schema: unknown) {
	const required = getSchemaArrayProperty(schema, 'required')
	if (required) {
		return required.filter(
			(value): value is string => typeof value === 'string',
		)
	}
	const variants = getSchemaObjectVariants(schema)
	if (variants.length === 0) return []
	const requiredByVariant = variants.map((variant) => {
		const value = getSchemaArrayProperty(variant.schema, 'required')
		return new Set(
			value?.filter((entry): entry is string => typeof entry === 'string') ??
				[],
		)
	})
	return [...requiredByVariant[0]!].filter((field) =>
		requiredByVariant.every((fields) => fields.has(field)),
	)
}

function getSchemaObjectVariants(schema: unknown) {
	if (!schema || typeof schema !== 'object') return []
	const object = schema as Record<string, unknown>
	const variants = [object.oneOf, object.anyOf].find(Array.isArray)
	if (!variants) return []
	return variants.flatMap((variant) => {
		const properties = getSchemaRecordProperty(variant, 'properties')
		return properties ? [{ schema: variant, properties }] : []
	})
}

function getSchemaRecordProperty(schema: unknown, key: string) {
	if (!schema || typeof schema !== 'object') return null
	const value = (schema as Record<string, unknown>)[key]
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null
	return value as Record<string, unknown>
}

function getSchemaArrayProperty(schema: unknown, key: string) {
	if (!schema || typeof schema !== 'object') return null
	const value = (schema as Record<string, unknown>)[key]
	return Array.isArray(value) ? value : null
}
