import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import {
	checkPermission,
	computeEffectivePermissions,
	packageResource,
} from '#worker/authorization/authorize.ts'
import { listPackageEmittedEvents } from '#worker/package-registry/manifest.ts'
import { listSavedPackagesByUserId } from '#worker/package-registry/repo.ts'
import { loadPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import type { SavedPackageRecord } from '#worker/package-registry/types.ts'

const manifestLoadConcurrency = 5

/** v1 events take no subscription arguments; `{}` is the only valid value. */
export const mcpEventInputSchema = {
	type: 'object',
	properties: {},
	additionalProperties: false,
} as const

const genericPayloadSchema = { type: 'object' } as const

export type McpEventDefinition = {
	name: string
	description: string
	delivery: Array<'webhook'>
	inputSchema: typeof mcpEventInputSchema
	payloadSchema: Record<string, unknown>
}

export type McpEventSource = {
	definition: McpEventDefinition
	/** Saved packages (caller-visible) that declare this topic with `mcp: true`. */
	packageIds: Array<string>
}

/**
 * MCP-exposed events for one caller: `kody.emits` topics declared with
 * `mcp: true` in the caller's saved packages that the connection may read
 * (profile grants apply). Event name = package topic. Keyed and
 * sorted by name; the first package (by kodyId) owns a shared topic's
 * descriptor.
 */
export const listMcpEventSources = Effect.fn('events-list.listMcpEventSources')(
	function* (input: { env: Env; callerContext: McpCallerContext }) {
		const userId = input.callerContext.user?.userId
		const { request } = input.callerContext
		if (!userId || !request) {
			return yield* Effect.fail(
				new Error('MCP events require an authenticated user.'),
			)
		}
		const ownerId = request.org.id
		const [access, savedPackages] = yield* Effect.all(
			[
				legacy('authorization.computeEffectivePermissions', () =>
					computeEffectivePermissions({ env: input.env, request }),
				),
				legacy('package-registry.listSavedPackagesByUserId', () =>
					listSavedPackagesByUserId(input.env.APP_DB, { userId: ownerId }),
				),
			],
			{ concurrency: 'unbounded' },
		)
		const readablePackages = savedPackages
			.filter(
				(savedPackage) =>
					checkPermission(access, 'package:read', packageResource(savedPackage))
						.allowed,
			)
			.sort((left, right) => left.kodyId.localeCompare(right.kodyId))

		const sources = new Map<string, McpEventSource>()
		const results = yield* Effect.forEach(
			readablePackages,
			(savedPackage) =>
				loadMcpEventsForPackage({
					env: input.env,
					baseUrl: input.callerContext.baseUrl,
					userId: ownerId,
					savedPackage,
				}).pipe(
					Effect.map((definitions) => ({
						ok: true as const,
						savedPackage,
						definitions,
					})),
					Effect.catch((error) => {
						console.warn('mcp-events-manifest-load-failed', {
							packageId: savedPackage.id,
							sourceId: savedPackage.sourceId,
							error,
						})
						return Effect.succeed({
							ok: false as const,
							savedPackage,
						})
					}),
				),
			{ concurrency: manifestLoadConcurrency },
		)
		for (const result of results) {
			if (!result.ok) continue
			for (const definition of result.definitions) {
				const existing = sources.get(definition.name)
				if (existing) {
					existing.packageIds.push(result.savedPackage.id)
				} else {
					sources.set(definition.name, {
						definition,
						packageIds: [result.savedPackage.id],
					})
				}
			}
		}
		return new Map(
			[...sources.entries()].sort(([left], [right]) =>
				left.localeCompare(right),
			),
		)
	},
)

const loadMcpEventsForPackage = Effect.fn(
	'events-list.loadMcpEventsForPackage',
)(function* (input: {
	env: Env
	baseUrl: string
	userId: string
	savedPackage: SavedPackageRecord
}) {
	const loaded = yield* legacy(
		'package-registry.loadPackageManifestBySourceId',
		() =>
			loadPackageManifestBySourceId({
				env: input.env,
				baseUrl: input.baseUrl,
				userId: input.userId,
				sourceId: input.savedPackage.sourceId,
			}),
	)
	return listPackageEmittedEvents(loaded.manifest)
		.filter((event) => event.mcp)
		.map((event): McpEventDefinition => ({
			name: event.topic,
			description: event.description,
			delivery: ['webhook'],
			inputSchema: mcpEventInputSchema,
			payloadSchema: event.payloadSchema ?? genericPayloadSchema,
		}))
})
