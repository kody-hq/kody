import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	buildCapabilityRegistry,
	buildCapabilityRegistryFromIndex,
	type BuiltCapabilityRegistry,
} from './build-capability-registry.ts'
import {
	callerCanAccessCapability,
	filterCapabilityRegistryForCaller,
	resolveCallerFeatureFlags,
	type CallerFeatureFlags,
} from './access-control.ts'
import {
	loadBuiltinDomainIndex,
	loadBuiltinDomains,
} from './builtin-domains.ts'
import { synthesizeMcpServerToolDomain } from './mcp-server/index.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { McpServerRef } from '@kody-internal/shared/mcp-servers.ts'
import { PromiseLruCache } from '#worker/package-registry/published-package-cache.ts'
import {
	loadEnabledMcpServerRefs,
	loadMcpServerSnapshots,
} from './mcp-server/sources.ts'
import type { McpServerSnapshot } from '#worker/mcp-client/types.ts'
import { isolateMemo } from '#worker/isolate-memo.ts'

/**
 * Building the full builtin registry stitches all 22 domain schema/type slices
 * together. Use this only when full JSON Schemas for every capability are
 * required (e.g. OpenAPI document generation). For `/mcp` requests, prefer
 * `getStaticCapabilityIndexRegistry` / `getCapabilityRegistryForContext` plus
 * per-domain detail hydration via `loadBuiltinCapabilityDetail`.
 */
export const getStaticRegistry: () => Promise<BuiltCapabilityRegistry> =
	isolateMemo(() =>
		loadBuiltinDomains().then((domains) => buildCapabilityRegistry(domains)),
	)

const getNonAdminStaticIndexRegistry: () => Promise<BuiltCapabilityRegistry> =
	isolateMemo(() =>
		loadBuiltinDomainIndex({ includeAdmin: false }).then((domains) =>
			buildCapabilityRegistryFromIndex(domains),
		),
	)

const getFullStaticIndexRegistry: () => Promise<BuiltCapabilityRegistry> =
	isolateMemo(() =>
		loadBuiltinDomainIndex({ includeAdmin: true }).then((domains) =>
			buildCapabilityRegistryFromIndex(domains),
		),
	)

/**
 * Lightweight builtin registry backed by the manifest index only (no JSON
 * Schemas or type definitions). Excludes the `admin` domain unless
 * `includeAdmin` is true.
 */
export function getStaticCapabilityIndexRegistry(options?: {
	includeAdmin?: boolean
}): Promise<BuiltCapabilityRegistry> {
	return options?.includeAdmin
		? getFullStaticIndexRegistry()
		: getNonAdminStaticIndexRegistry()
}

const capabilityRegistryCacheTtlMs = 30_000
const capabilityRegistryCacheLimit = 50

function createCapabilityRegistryCache() {
	return new PromiseLruCache<BuiltCapabilityRegistry>({
		ttlMs: capabilityRegistryCacheTtlMs,
		limit: capabilityRegistryCacheLimit,
	})
}

const capabilityRegistryCache = createCapabilityRegistryCache()

function createCapabilityRegistryCacheKey(input: {
	userId: OwnerId
	includeAdmin: boolean
	mcpServerRefs: ReadonlyArray<McpServerRef>
	mcpServerSnapshots: ReadonlyArray<McpServerSnapshot | null>
}) {
	const mcpServerParts = input.mcpServerRefs
		.map((ref, index) => {
			const snapshot = input.mcpServerSnapshots[index] ?? null
			const refKey = `${ref.serverId}:${ref.name}`
			if (!snapshot || snapshot.state !== 'ready') {
				return `${refKey}:${snapshot?.state ?? 'disconnected'}`
			}
			const toolNames = snapshot.tools
				.map((tool) => tool.name)
				.sort()
				.join(',')
			return `${refKey}:ready:${toolNames}`
		})
		.sort()
	return `${input.includeAdmin ? 'admin' : 'user'}:${input.userId}:mcp:${mcpServerParts.join('|')}`
}

async function buildCapabilityRegistryForDynamicSources(input: {
	includeAdmin: boolean
	mcpServerRefs: ReadonlyArray<McpServerRef>
	mcpServerSnapshots: ReadonlyArray<McpServerSnapshot | null>
}): Promise<BuiltCapabilityRegistry> {
	const synthesizedDomains = input.mcpServerRefs
		.map((ref, index) =>
			synthesizeMcpServerToolDomain({
				ref,
				snapshot: input.mcpServerSnapshots[index] ?? null,
			}),
		)
		.flatMap((domain) => (domain ? [domain.domain] : []))
	if (synthesizedDomains.length === 0) {
		return getStaticCapabilityIndexRegistry({
			includeAdmin: input.includeAdmin,
		})
	}
	const builtinIndexDomains = await loadBuiltinDomainIndex({
		includeAdmin: input.includeAdmin,
	})
	return buildCapabilityRegistryFromIndex(
		builtinIndexDomains,
		synthesizedDomains,
	)
}

function filterRegistryForContext(input: {
	registry: BuiltCapabilityRegistry
	callerContext: McpCallerContext
	featureFlags: CallerFeatureFlags | null
}) {
	return filterCapabilityRegistryForCaller(
		input.registry,
		input.callerContext,
		input.featureFlags,
	)
}

async function resolveFeatureFlagsForRegistry(input: {
	env: Env
	callerContext: McpCallerContext
	registry: BuiltCapabilityRegistry
}): Promise<CallerFeatureFlags | null> {
	// Skip the D1 reads when nothing in this registry is gated by a flag.
	// `callerCanAccessCapability` already fails closed on a missing map.
	if (
		!input.registry.capabilityList.some((capability) => capability.featureFlag)
	) {
		return null
	}
	return resolveCallerFeatureFlags(input.env, input.callerContext)
}

export async function getCapabilityRegistryForContext(input: {
	env: Env
	callerContext: McpCallerContext
}): Promise<BuiltCapabilityRegistry> {
	// MCP servers (and their hub connections) are org-owned. Use the bound
	// org — the same owner mcpServerList, kody.mcp metadata, and tool calls
	// already use — not the acting person's personal org. After an org
	// resource transfer, personal can be empty while the team still holds
	// ready servers; synthesizing from personal left kody.mcp showing
	// connected servers with no callable capabilities.
	const ownerId = input.callerContext.request?.org.id ?? null
	const includeAdmin = callerCanAccessCapability(input.callerContext, {
		name: 'admin',
		requiredRole: 'admin',
	})
	// Flag evaluation does not depend on MCP server refs or hub snapshots.
	// Start it with the lightweight static index registry so those reads overlap
	// the flag D1 round trips without loading schema/type slices.
	const staticRegistryPromise = getStaticCapabilityIndexRegistry({
		includeAdmin,
	})
	const flagsPromise = staticRegistryPromise.then((registry) =>
		resolveFeatureFlagsForRegistry({
			env: input.env,
			callerContext: input.callerContext,
			registry,
		}),
	)
	// MCP ref reads sit between this start and the await. Observe a rejection
	// now; awaiting `flagsPromise` later still throws.
	void flagsPromise.catch(() => {})
	if (!ownerId) {
		return filterRegistryForContext({
			registry: await staticRegistryPromise,
			callerContext: input.callerContext,
			featureFlags: await flagsPromise,
		})
	}
	const mcpServerRefs = await loadEnabledMcpServerRefs({
		env: input.env,
		userId: ownerId,
	})
	if (mcpServerRefs.length === 0) {
		return filterRegistryForContext({
			registry: await staticRegistryPromise,
			callerContext: input.callerContext,
			featureFlags: await flagsPromise,
		})
	}
	const mcpServerSnapshots = await loadMcpServerSnapshots({
		env: input.env,
		userId: ownerId,
		refs: mcpServerRefs,
	})
	const cacheKey = createCapabilityRegistryCacheKey({
		userId: ownerId,
		includeAdmin,
		mcpServerRefs,
		mcpServerSnapshots,
	})
	const registry = await capabilityRegistryCache.getOrCreate({
		cacheKey,
		create: () =>
			buildCapabilityRegistryForDynamicSources({
				includeAdmin,
				mcpServerRefs,
				mcpServerSnapshots,
			}),
	})
	let featureFlags = await flagsPromise
	if (
		featureFlags == null &&
		registry.capabilityList.some((capability) => capability.featureFlag)
	) {
		featureFlags = await resolveCallerFeatureFlags(
			input.env,
			input.callerContext,
		)
	}
	return filterRegistryForContext({
		registry,
		callerContext: input.callerContext,
		featureFlags,
	})
}
