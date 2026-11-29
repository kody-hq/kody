import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { resolvePackageAppCustomHostnameActingUserId } from '#mcp/capabilities/orgs/package-app-custom-hostname-acting-user.ts'
import {
	deletePackageAppCustomHostname,
	PackageAppCustomHostnameError,
} from '#worker/package-app-custom-hostnames/service.ts'

export const packageAppCustomHostnameDeleteCapability = defineDomainCapability(
	capabilityDomainNames.orgs,
	{
		name: 'packageAppCustomHostnameDelete',
		contextRuns: 'deny',
		orgPermission: 'org:write',
		description:
			'Remove a custom hostname from this organization’s package apps and delete it from Cloudflare for SaaS. Pass hostname or the row id from packageAppCustomHostnameList.',
		keywords: ['custom domain', 'hostname', 'delete', 'remove', 'DNS'],
		readOnly: false,
		idempotent: true,
		destructive: true,
		inputSchema: z.object({
			hostname: z.string().min(1).optional(),
			id: z.string().min(1).optional(),
		}),
		outputSchema: z.object({
			ok: z.literal(true),
			id: z.string(),
			hostname: z.string(),
		}),
		handler(args, ctx) {
			return Effect.gen(function* () {
				const request = requireMcpRequest(ctx.callerContext)
				if (!args.hostname && !args.id) {
					return yield* Effect.fail(new McpCallerError('Pass hostname or id.'))
				}
				yield* resolvePackageAppCustomHostnameActingUserId({
					db: ctx.env.APP_DB,
					stableUserId: request.actor?.userId,
				})
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							return yield* legacy('deletePackageAppCustomHostname', () =>
								deletePackageAppCustomHostname({
									env: ctx.env,
									orgId: request.org.id,
									hostname: args.hostname,
									id: args.id,
								}),
							)
						}),
					)
					if (Exit.isFailure(tryExit)) {
						if (Cause.hasInterrupts(tryExit.cause))
							return yield* Effect.failCause(tryExit.cause)
						const error = Cause.squash(tryExit.cause)

						if (error instanceof PackageAppCustomHostnameError) {
							return yield* Effect.fail(new McpCallerError(error.message))
						}
						return yield* Effect.fail(error)
					} else {
						return tryExit.value
					}
				}
			})
		},
	},
)
