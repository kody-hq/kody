// effect-edge: request-permission async context callback
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import type { McpCallerContext } from '@kody-internal/shared/chat.ts'
import { filterCapabilityRegistryMcpServersForCaller } from '#mcp/capabilities/access-control.ts'
import { getCapabilityRegistryForContext } from '#mcp/capabilities/registry.ts'
import { listUserSecretsForSearch } from '#mcp/secrets/service.ts'
import type { SecretSearchRow } from '#mcp/secrets/types.ts'
import { listJoinedIntegrations } from '#worker/integrations/service.ts'
import type { JoinedIntegration } from '#worker/integrations/types.ts'
import { listVisibleEnabledMcpServerRefsCached } from '#worker/mcp-client/settings-service.ts'
import { applySavedPackageForkListingAncestry } from '#worker/community/fork-listing-relation.ts'
import { listSavedPackagesWithCommunityProvenanceByUserId } from '#worker/package-registry/repo.ts'
import {
	canSeeResource,
	computeEffectivePermissions,
	packageResource,
	resourceVisibility,
	runWithRequestPermissions,
} from '#worker/authorization/authorize.ts'

import { buildSavedPackageSearchRows } from './search-package-rows.ts'
import type {
	LoadedPackageRows,
	OptionalSearchRowsResult,
} from './search-types.ts'

export const loadOptionalSearchRows = Effect.fn('mcp.loadOptionalSearchRows')(
	function* (input: {
		userId: OwnerId | null
		loadPackages: () => Effect.Effect<LoadedPackageRows, unknown>
		loadUserSecrets: () => Effect.Effect<Array<SecretSearchRow>, unknown>
		loadUserIntegrations: () => Effect.Effect<Array<JoinedIntegration>, unknown>
	}): Effect.fn.Return<OptionalSearchRowsResult, unknown> {
		if (!input.userId) {
			return {
				packageRows: [],
				userSecretRows: [],
				userIntegrationRows: [],
				warnings: [],
			}
		}

		const [loadedPackageRows, userSecretRows, userIntegrationRows] =
			yield* Effect.all(
				[
					input.loadPackages(),
					input.loadUserSecrets(),
					input.loadUserIntegrations(),
				],
				{ concurrency: 3 },
			)
		const packageRows = Array.isArray(loadedPackageRows)
			? loadedPackageRows
			: loadedPackageRows.rows

		return {
			packageRows,
			userSecretRows,
			userIntegrationRows,
			warnings: [],
		}
	},
)

export const loadSearchRowsAndRegistry = Effect.fn(
	'mcp.loadSearchRowsAndRegistry',
)(function* (input: {
	env: Env
	callerContext: McpCallerContext
	userId: OwnerId | null
	includeHiddenPackages?: boolean
}) {
	const { request } = input.callerContext
	const access = request
		? yield* legacy('computeEffectivePermissions', () =>
				computeEffectivePermissions({ env: input.env, request }),
			)
		: null
	const reveal = (pkg: { id: string; userId: OwnerId }) =>
		!access || canSeeResource(access, packageResource(pkg))
	const revealSecret = access
		? resourceVisibility(access, 'credential', ['secret:use', 'secret:write'])
		: () => true
	const revealIntegration = access
		? resourceVisibility(access, 'credential', [
				'integration:use',
				'integration:read',
				'integration:write',
			])
		: () => true
	return yield* legacy('runWithRequestPermissions.searchLoaders', () =>
		runWithRequestPermissions({ env: input.env, request }, () =>
			runEdge(
				Effect.gen(function* () {
					const [runtimeRegistry, optionalRows] = yield* Effect.all(
						[
							legacy('getCapabilityRegistryForContext', () =>
								getCapabilityRegistryForContext({
									env: input.env,
									callerContext: input.callerContext,
								}),
							),
							loadOptionalSearchRows({
								userId: input.userId,
								loadPackages: Effect.fnUntraced(function* () {
									if (!input.userId) {
										return { rows: [], warnings: [] }
									}
									// Packages are keyed by the bound org, not the acting person.
									const ownerId = request?.org.id ?? input.userId
									const records = yield* legacy(
										'listSavedPackagesWithCommunityProvenanceByUserId',
										() =>
											listSavedPackagesWithCommunityProvenanceByUserId(
												input.env.APP_DB,
												{ userId: ownerId },
											),
									)
									const savedPackages = yield* legacy(
										'applySavedPackageForkListingAncestry.searchLoaders',
										() =>
											applySavedPackageForkListingAncestry({
												env: input.env,
												records,
											}),
									)
									return yield* buildSavedPackageSearchRows({
										env: input.env,
										baseUrl: input.callerContext.baseUrl,
										userId: ownerId,
										records: savedPackages.filter(
											(pkg) =>
												(input.includeHiddenPackages ? true : !pkg.hidden) &&
												reveal(pkg),
										),
									})
								}),
								loadUserSecrets: Effect.fnUntraced(function* () {
									const userId = input.userId
									if (!userId) return []
									const secrets = yield* legacy(
										'listUserSecretsForSearch',
										() =>
											listUserSecretsForSearch({
												env: input.env,
												userId,
											}),
									)
									return secrets.filter((secret) =>
										revealSecret(secret.credentialId),
									)
								}),
								loadUserIntegrations: Effect.fnUntraced(function* () {
									const userId = input.userId
									if (!userId) return []
									const integrations = yield* legacy(
										'listJoinedIntegrations',
										() =>
											listJoinedIntegrations({
												env: input.env,
												userId,
											}),
									)
									return integrations.filter((entry) =>
										revealIntegration(entry.connection.credentialId),
									)
								}),
							}),
						],
						{ concurrency: 2 },
					)
					// Runtime registry keeps package-locked MCP servers for call-time grants;
					// search must still hide servers the caller cannot use (execute / other pkgs).
					const userId = input.userId
					const registry = userId
						? filterCapabilityRegistryMcpServersForCaller(
								runtimeRegistry,
								new Set(
									(yield* legacy('listVisibleEnabledMcpServerRefsCached', () =>
										listVisibleEnabledMcpServerRefsCached({
											env: input.env,
											userId,
											packageId: input.callerContext.storageContext?.packageId,
										}),
									).pipe(Effect.orElseSucceed(() => [])))
										.filter((ref) => revealIntegration(ref.serverId))
										.map((ref) => ref.serverId),
								),
							)
						: runtimeRegistry
					return {
						registry,
						...optionalRows,
					}
				}),
			),
		),
	)
})
