import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	buildCapabilityRegistry,
	type BuiltCapabilityRegistry,
} from './build-capability-registry.ts'
import {
	filterCapabilityRegistryForCaller,
	resolveCallerFeatureFlags,
	type CallerFeatureFlags,
} from './access-control.ts'
import { loadBuiltinDomains } from './builtin-domains.ts'
import { synthesizeMcpServerToolDomain } from './mcp-server/index.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import type { McpServerRef } from '@kody-internal/shared/mcp-servers.ts'
import { getCachedMcpClientHubSnapshot } from '#worker/mcp-client/hub-client.ts'
import { listEnabledMcpServerRefsCached } from '#worker/mcp-client/settings-service.ts'
import type { McpServerSnapshot } from '#worker/mcp-client/types.ts'
import { ownerIdFromCaller } from '#worker/request-context/owner-id.ts'
import { isolateCollection } from '@kody-internal/shared/isolate-state.ts'
import { createCapabilityCache } from './capability-cache.ts'

/**
 * Building the builtin registry loads every domain module (Zod schema
 * construction) and converts the capability schemas to JSON Schema, which is
 * far too expensive to run at module scope on every isolate cold start.
 * Memoized so the work happens at most once per isolate, on first use. Async
 * because the domain modules are loaded lazily (see `builtin-domains.ts`).
 */
const staticRegistry = isolateCollection(
	createCapabilityCache<BuiltCapabilityRegistry, unknown>(Infinity, 1),
)
export const getStaticRegistry = () =>
	staticRegistry.getOrCreate(
		'builtin',
		loadBuiltinDomains().pipe(Effect.map(buildCapabilityRegistry)),
	)
export const capabilityRegistryCacheTtlMs = 30_000
export const capabilityRegistryCacheLimit = 50

const capabilityRegistryCache = createCapabilityCache<
	BuiltCapabilityRegistry,
	unknown
>(capabilityRegistryCacheTtlMs, capabilityRegistryCacheLimit)

function createCapabilityRegistryCacheKey(input: {
	userId: OwnerId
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
	return `${input.userId}:mcp:${mcpServerParts.join('|')}`
}

const buildCapabilityRegistryForDynamicSources = Effect.fn(
	'registry.buildCapabilityRegistryForDynamicSources',
)(function* (input: {
	mcpServerRefs: ReadonlyArray<McpServerRef>
	mcpServerSnapshots: ReadonlyArray<McpServerSnapshot | null>
}) {
	const synthesizedDomains = input.mcpServerRefs
		.map((ref, index) =>
			synthesizeMcpServerToolDomain({
				ref,
				snapshot: input.mcpServerSnapshots[index] ?? null,
			}),
		)
		.flatMap((domain) => (domain ? [domain.domain] : []))
	if (synthesizedDomains.length === 0) {
		return yield* getStaticRegistry()
	}
	const builtinDomains = yield* loadBuiltinDomains()
	return buildCapabilityRegistry([...builtinDomains, ...synthesizedDomains])
})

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

const resolveFeatureFlagsForRegistry = Effect.fn(
	'registry.resolveFeatureFlagsForRegistry',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	registry: BuiltCapabilityRegistry
}) {
	// Skip the D1 reads when nothing in this registry is gated by a flag.
	// `callerCanAccessCapability` already fails closed on a missing map.
	if (
		!input.registry.capabilityList.some((capability) => capability.featureFlag)
	) {
		return null
	}
	return yield* resolveCallerFeatureFlags(input.env, input.callerContext)
})

const loadEnabledMcpServerRefs = Effect.fn('registry.loadEnabledMcpServerRefs')(
	function* (input: { env: Pick<Env, 'APP_DB'>; userId: OwnerId }) {
		// Per-owner 30s cache (bound org id): registry assembly runs on every
		// execute / package invocation, so this must not cost a D1 read per
		// call. Include package-locked servers so an approved package export
		// imported into execute can still dispatch kody.mcp["server"].tool —
		// assertCanUseMcpServer enforces the grant at call time via the
		// bundler stamp (secret-authority ALS), not via this listing filter.
		const refs = yield* legacy('listEnabledMcpServerRefsCached', () =>
			listEnabledMcpServerRefsCached({
				env: input.env,
				userId: input.userId,
			}),
		).pipe(Effect.catch(() => Effect.succeed([])))
		return refs.map((ref) => ({
			serverId: ref.serverId,
			name: ref.name,
		}))
	},
)

const loadMcpServerSnapshots = Effect.fn('registry.loadMcpServerSnapshots')(
	function* (input: {
		env: Env
		userId: OwnerId
		refs: ReadonlyArray<McpServerRef>
	}) {
		if (input.refs.length === 0) return []
		const hubSnapshot = yield* legacy('getCachedMcpClientHubSnapshot', () =>
			getCachedMcpClientHubSnapshot({
				env: input.env,
				userId: input.userId,
			}),
		).pipe(Effect.catch(() => Effect.succeed(null)))
		return input.refs.map(
			(ref) =>
				hubSnapshot?.servers.find(
					(server) => server.serverId === ref.serverId,
				) ?? null,
		)
	},
)

export const getCapabilityRegistryForContext = Effect.fn(
	'registry.getCapabilityRegistryForContext',
)(function* (input: { env: Env; callerContext: McpCallerContext }) {
	// MCP servers (and their hub connections) are org-owned. Use the bound
	// org — the same owner mcpServerList, kody.mcp metadata, and tool calls
	// already use — not the acting person's personal org. After an org
	// resource transfer, personal can be empty while the team still holds
	// ready servers; synthesizing from personal left kody.mcp showing
	// connected servers with no callable capabilities.
	const ownerId = ownerIdFromCaller(input.callerContext) || null
	// Flag evaluation does not depend on MCP server refs or hub snapshots.
	// Start it with the static registry so those reads overlap the flag D1
	// round trips. Dynamic registries reuse this result when the static
	// registry already has a gated capability (the common case).
	const staticRegistryAndFlags = Effect.gen(function* () {
		const registry = yield* getStaticRegistry()
		const featureFlags = yield* resolveFeatureFlagsForRegistry({
			env: input.env,
			callerContext: input.callerContext,
			registry,
		})
		return { registry, featureFlags }
	})
	if (!ownerId) {
		const { registry, featureFlags } = yield* staticRegistryAndFlags
		return filterRegistryForContext({
			registry,
			callerContext: input.callerContext,
			featureFlags,
		})
	}
	const dynamicRegistry = Effect.gen(function* () {
		const mcpServerRefs = yield* loadEnabledMcpServerRefs({
			env: input.env,
			userId: ownerId,
		})
		if (mcpServerRefs.length === 0) return null
		const mcpServerSnapshots = yield* loadMcpServerSnapshots({
			env: input.env,
			userId: ownerId,
			refs: mcpServerRefs,
		})
		const cacheKey = createCapabilityRegistryCacheKey({
			userId: ownerId,
			mcpServerRefs,
			mcpServerSnapshots,
		})
		return yield* capabilityRegistryCache.getOrCreate(
			cacheKey,
			buildCapabilityRegistryForDynamicSources({
				mcpServerRefs,
				mcpServerSnapshots,
			}),
		)
	})
	const [staticResult, dynamicResult] = yield* Effect.all(
		[staticRegistryAndFlags, dynamicRegistry],
		{ concurrency: 2 },
	)
	const registry = dynamicResult ?? staticResult.registry
	let featureFlags = staticResult.featureFlags
	if (
		featureFlags == null &&
		registry.capabilityList.some((capability) => capability.featureFlag)
	) {
		featureFlags = yield* resolveCallerFeatureFlags(
			input.env,
			input.callerContext,
		)
	}
	return filterRegistryForContext({
		registry,
		callerContext: input.callerContext,
		featureFlags,
	})
})
