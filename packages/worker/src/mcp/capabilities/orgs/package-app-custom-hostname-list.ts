import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Exit from 'effect/Exit'
import * as Cause from 'effect/Cause'
import { z } from 'zod'
import { McpCallerError } from '#mcp/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { packageAppCustomHostnameRowSchema } from '#mcp/capabilities/orgs/package-app-custom-hostname-schemas.ts'
import { resolvePackageAppCustomHostnameActingUserId } from '#mcp/capabilities/orgs/package-app-custom-hostname-acting-user.ts'
import {
	listPackageAppCustomHostnames,
	PackageAppCustomHostnameError,
} from '#worker/package-app-custom-hostnames/service.ts'

export const packageAppCustomHostnameListCapability = defineDomainCapability(
	capabilityDomainNames.orgs,
	{
		name: 'packageAppCustomHostnameList',
		contextRuns: 'allow',
		orgPermission: 'org:write',
		description:
			'List custom hostnames registered for this organization’s package apps, including app-level and org-level bindings and their Cloudflare verification status.',
		keywords: ['custom domain', 'hostname', 'package app', 'list', 'DNS'],
		readOnly: true,
		idempotent: true,
		destructive: false,
		inputSchema: z.object({}),
		outputSchema: z.object({
			hostnames: z.array(packageAppCustomHostnameRowSchema),
		}),
		handler(_args, ctx) {
			return Effect.gen(function* () {
				const request = requireMcpRequest(ctx.callerContext)
				yield* resolvePackageAppCustomHostnameActingUserId({
					db: ctx.env.APP_DB,
					stableUserId: request.actor?.userId,
				})
				{
					const tryExit = yield* Effect.exit(
						Effect.gen(function* () {
							return yield* legacy('listPackageAppCustomHostnames', () =>
								listPackageAppCustomHostnames({
									env: ctx.env,
									orgId: request.org.id,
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
