// effect-edge: capability handlers return Promises to the MCP capability registry
import {
	catchThrown,
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import type { CapabilityContext } from '#mcp/capabilities/types.ts'
import {
	addReservedUsernames,
	InvalidReservedUsernameError,
	loadReservedUsernameAdminSnapshot,
} from '#worker/identity/reserved-username-settings.ts'
import {
	reservedUsernamesInputSchema,
	reservedUsernamesSnapshotSchema,
} from './reserved-username-shared.ts'

const outputSchema = z.object({
	reservedUsernames: reservedUsernamesSnapshotSchema,
})

export const adminReservedUsernameAddCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminReservedUsernameAdd',
		contextRuns: 'deny',
		description:
			'Add DNS-safe usernames to the runtime reserved list stored in platform KV, or restore previously unreserved built-in names. Admin-only; never returns user content beyond the reserved-username snapshot.',
		keywords: ['admin', 'reserved username', 'username', 'denylist', 'add'],
		inputSchema: reservedUsernamesInputSchema,
		outputSchema,
		handler(args, ctx: CapabilityContext) {
			return runEdge(
				auditAdminCapabilityInvocation(
					ctx,
					'adminReservedUsernameAdd',
					Effect.gen(function* () {
						const admin = yield* resolveActingAdminPerson(ctx)
						yield* Effect.gen(function* () {
							yield* legacy('addReservedUsernames', () =>
								addReservedUsernames({
									env: ctx.env,
									usernames: args.usernames,
									updatedBy: admin.stableUserId,
								}),
							)
						}).pipe(
							catchThrown((error) =>
								Effect.gen(function* () {
									if (error instanceof InvalidReservedUsernameError) {
										return yield* Effect.fail(new Error(error.message))
									}
									return yield* Effect.fail(error)
								}),
							),
						)
						return {
							reservedUsernames: yield* legacy(
								'loadReservedUsernameAdminSnapshot',
								() => loadReservedUsernameAdminSnapshot(ctx.env),
							),
						}
					}),
					{
						successReason: ({ reservedUsernames }) =>
							`added=${reservedUsernames.added.length};removed=${reservedUsernames.removed.length}`,
					},
				),
			)
		},
	},
)
