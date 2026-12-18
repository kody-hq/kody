import type { Capability, CapabilityJsonSchema, DomainSpec } from './types.ts'

/** A builtin capability as recorded in the full manifest: everything but the handler. */
export type CapabilityManifestCapability = Omit<Capability, 'handler'>

export type CapabilityManifestDomain = Omit<DomainSpec, 'capabilities'> & {
	capabilities: ReadonlyArray<CapabilityManifestCapability>
}

/** Heavy per-capability schema and type definition fields, loaded on demand by domain. */
export type CapabilityManifestDetail = {
	inputSchema: CapabilityJsonSchema
	outputSchema?: CapabilityJsonSchema
	inputTypeDefinition: string
	outputTypeDefinition?: string
}

/** Lightweight capability entry in the manifest index (no schemas or type definitions). */
export type CapabilityManifestIndexCapability = Omit<
	CapabilityManifestCapability,
	| 'inputSchema'
	| 'outputSchema'
	| 'inputTypeDefinition'
	| 'outputTypeDefinition'
> & {
	inputFields: ReadonlyArray<string>
	requiredInputFields: ReadonlyArray<string>
	outputFields: ReadonlyArray<string>
}

export type CapabilityManifestIndexDomain = Omit<DomainSpec, 'capabilities'> & {
	capabilities: ReadonlyArray<CapabilityManifestIndexCapability>
}

export type CapabilityManifestIndex = {
	domains: ReadonlyArray<CapabilityManifestIndexDomain>
}

export type CapabilityManifestDomainDetails = Readonly<
	Record<string, CapabilityManifestDetail>
>
