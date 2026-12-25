import {
	importCapabilityManifest,
	importCapabilityManifestAdminIndex,
	importCapabilityManifestDomainDetails,
	importCapabilityManifestIndex,
} from '#worker/capability-manifest-module.ts'
import type {
	CapabilityManifestDetail,
	CapabilityManifestDomainDetails,
	CapabilityManifestIndexDomain,
} from './capability-manifest.generated.d.mts'
import type { IndexedDomainSpec } from './build-capability-registry.ts'
import type { Capability, DomainSpec } from './types.ts'
import { isolateMemo, isolateMemoByKey } from '#worker/isolate-memo.ts'

/**
 * Lazy loaders for the builtin implementation domains, in registry order.
 * Registries use generated manifest data for definitions and call these loaders
 * on dispatch. Import shared helpers from `{domain}/shared.ts` on the startup
 * path to keep domain definitions and their Zod schemas out of startup.
 */
export const builtinDomainModuleLoaders: Readonly<
	Record<string, () => Promise<DomainSpec>>
> = {
	access: () => import('./access/domain.ts').then((m) => m.accessDomain),
	account: () => import('./account/domain.ts').then((m) => m.accountDomain),
	admin: () => import('./admin/domain.ts').then((m) => m.adminDomain),
	apps: () => import('./apps/domain.ts').then((m) => m.appsDomain),
	chat: () => import('./chat/domain.ts').then((m) => m.chatDomain),
	community: () =>
		import('./community/domain.ts').then((m) => m.communityDomain),
	coding: () => import('./coding/domain.ts').then((m) => m.codingDomain),
	email: () => import('./email/domain.ts').then((m) => m.emailDomain),
	executionContexts: () =>
		import('./execution-contexts/domain.ts').then(
			(m) => m.executionContextsDomain,
		),
	files: () => import('./files/domain.ts').then((m) => m.filesDomain),
	follow: () => import('./follow/domain.ts').then((m) => m.followDomain),
	integrations: () =>
		import('./integrations/domain.ts').then((m) => m.integrationsDomain),
	jobs: () => import('./jobs/domain.ts').then((m) => m.jobsDomain),
	mcpServers: () =>
		import('./mcp-servers/domain.ts').then((m) => m.mcpServersDomain),
	meta: () => import('./meta/domain.ts').then((m) => m.metaDomain),
	profiles: () => import('./profiles/domain.ts').then((m) => m.profilesDomain),
	orgs: () => import('./orgs/domain.ts').then((m) => m.orgsDomain),
	packages: () => import('./packages/domain.ts').then((m) => m.packagesDomain),
	repo: () => import('./repo/domain.ts').then((m) => m.repoDomain),
	runs: () => import('./runs/domain.ts').then((m) => m.runsDomain),
	secrets: () => import('./secrets/domain.ts').then((m) => m.secretsDomain),
	storage: () => import('./storage/domain.ts').then((m) => m.storageDomain),
	webhooks: () => import('./webhooks/domain.ts').then((m) => m.webhooksDomain),
}

const loadBuiltinDomainModuleMemo = isolateMemoByKey(
	(name) => {
		const load = builtinDomainModuleLoaders[name]
		if (!load) throw new Error(`Unknown builtin domain "${name}"`)
		return load()
	},
	{ limit: Number.POSITIVE_INFINITY },
)

/** Loads and memoizes one domain's real definitions and handlers per isolate. */
export function loadBuiltinDomainModule(name: string): Promise<DomainSpec> {
	if (!Object.hasOwn(builtinDomainModuleLoaders, name)) {
		return Promise.reject(new Error(`Unknown builtin domain "${name}"`))
	}
	return loadBuiltinDomainModuleMemo(name)
}

async function loadBuiltinCapabilityHandler(
	domainName: string,
	capabilityName: string,
): Promise<Capability['handler']> {
	const domain = await loadBuiltinDomainModule(domainName)
	const capability = domain.capabilities.find(
		(candidate) => candidate.name === capabilityName,
	)
	if (!capability) {
		throw new Error(
			`Builtin capability "${capabilityName}" is missing from domain "${domainName}"; run pnpm run capabilities:manifest`,
		)
	}
	return capability.handler
}

function createLazyHandler(
	domainName: string,
	capabilityName: string,
): Capability['handler'] {
	return async (args, ctx) =>
		(await loadBuiltinCapabilityHandler(domainName, capabilityName))(args, ctx)
}

function toIndexedDomainSpecs(
	domains: ReadonlyArray<CapabilityManifestIndexDomain>,
): ReadonlyArray<IndexedDomainSpec> {
	return domains.map(({ capabilities, ...domain }): IndexedDomainSpec => ({
		...domain,
		capabilities: capabilities.map((capability) => ({
			...capability,
			handler: createLazyHandler(domain.name, capability.name),
		})),
	}))
}

const canonicalDomainOrder = Object.keys(builtinDomainModuleLoaders)

const loadNonAdminBuiltinDomainIndexMemo: () => Promise<
	ReadonlyArray<IndexedDomainSpec>
> = isolateMemo(() =>
	importCapabilityManifestIndex().then(({ capabilityManifestIndex }) =>
		toIndexedDomainSpecs(capabilityManifestIndex.domains),
	),
)

const loadFullBuiltinDomainIndexMemo: () => Promise<
	ReadonlyArray<IndexedDomainSpec>
> = isolateMemo(() =>
	Promise.all([
		loadNonAdminBuiltinDomainIndexMemo(),
		importCapabilityManifestAdminIndex().then(
			({ capabilityManifestAdminIndex }) =>
				toIndexedDomainSpecs(capabilityManifestAdminIndex.domains),
		),
	]).then(([nonAdmin, admin]) => {
		const byName = new Map(
			[...nonAdmin, ...admin].map((domain) => [domain.name, domain]),
		)
		return canonicalDomainOrder
			.map((name) => byName.get(name))
			.filter((domain): domain is IndexedDomainSpec => domain !== undefined)
	}),
)

/**
 * Loads memoized lightweight manifest index definitions (metadata + precomputed
 * field names, no JSON Schemas or type definitions). Excludes the `admin`
 * domain unless `includeAdmin` is true.
 */
export function loadBuiltinDomainIndex(options?: {
	includeAdmin?: boolean
}): Promise<ReadonlyArray<IndexedDomainSpec>> {
	return options?.includeAdmin
		? loadFullBuiltinDomainIndexMemo()
		: loadNonAdminBuiltinDomainIndexMemo()
}

const loadBuiltinDomainDetailsMemo = isolateMemoByKey(
	(domainName) =>
		importCapabilityManifestDomainDetails(domainName).then(
			({ capabilityManifestDomainDetails }) => capabilityManifestDomainDetails,
		),
	{ limit: Number.POSITIVE_INFINITY },
)

/** Loads and memoizes one domain's schema/type-definition detail slice. */
export function loadBuiltinDomainDetails(
	domainName: string,
): Promise<CapabilityManifestDomainDetails> {
	if (!Object.hasOwn(builtinDomainModuleLoaders, domainName)) {
		return Promise.reject(new Error(`Unknown builtin domain "${domainName}"`))
	}
	return loadBuiltinDomainDetailsMemo(domainName)
}

/** Loads one capability's schema/type-definition detail from its domain slice. */
export async function loadBuiltinCapabilityDetail(
	domainName: string,
	capabilityName: string,
): Promise<CapabilityManifestDetail | null> {
	if (!Object.hasOwn(builtinDomainModuleLoaders, domainName)) {
		return null
	}
	const details = await loadBuiltinDomainDetails(domainName)
	return Object.hasOwn(details, capabilityName)
		? (details[capabilityName] ?? null)
		: null
}

/** Loads all manifest slices and attaches handlers that load domains on dispatch. */
export const loadBuiltinDomains: () => Promise<ReadonlyArray<DomainSpec>> =
	isolateMemo(() =>
		importCapabilityManifest().then(({ capabilityManifest }) =>
			capabilityManifest.domains.map(
				({ capabilities, ...domain }): DomainSpec => ({
					...domain,
					capabilities: capabilities.map((capability): Capability => ({
						...capability,
						handler: createLazyHandler(domain.name, capability.name),
					})),
				}),
			),
		),
	)
