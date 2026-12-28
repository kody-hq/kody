import { z } from 'zod'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import {
	packageAppCustomHostnameDnsHintSchema,
	packageAppCustomHostnameRowSchema,
	packageAppCustomHostnameSetupSchema,
	packageAppCustomHostnameVerificationSchema,
} from '#mcp/capabilities/orgs/package-app-custom-hostname-schemas.ts'
import { packageAppCustomHostnameBindingKinds } from '#worker/package-app-custom-hostnames/types.ts'
import { resolvePackageAppCustomHostnameActingUserId } from '#mcp/capabilities/orgs/package-app-custom-hostname-acting-user.ts'
import {
	addPackageAppCustomHostname,
	PackageAppCustomHostnameError,
} from '#worker/package-app-custom-hostnames/service.ts'

export const packageAppCustomHostnameAddCapability = defineDomainCapability(
	capabilityDomainNames.orgs,
	{
		name: 'packageAppCustomHostnameAdd',
		contextRuns: 'deny',
		orgPermission: 'org:write',
		description:
			'Paid-org admins only. App hostnames serve one app at root: public if internet-visible, otherwise same sign-in/access as kody.run. Org hostnames serve private apps at /packages/{kodyId}. kody.codes, kody.run and workers.dev subdomains are rejected. Follow setup DNS records (DNS only, proxy off). Pending hosts retry automatically; do not poll packageAppCustomHostnameSync. ssl_method=txt pre-validates before switching traffic. Guide: guide:package_app_custom_domains.',
		keywords: [
			'custom domain',
			'hostname',
			'package app',
			'kody.run',
			'DNS',
			'SaaS',
			'TXT',
			'verification',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z.object({
			hostname: z.string().min(1).describe('Customer hostname to register.'),
			binding_kind: z
				.enum(packageAppCustomHostnameBindingKinds)
				.describe(
					'app = one app at the host root (public or private); org = private apps.',
				),
			package_id: z
				.string()
				.min(1)
				.optional()
				.describe('Required when binding_kind is app.'),
			app_id: z
				.string()
				.min(1)
				.optional()
				.describe(
					'App binding only: which app of a multi-app package (a kody.app key) the hostname serves. Omit for the primary app.',
				),
			ssl_method: z
				.enum(['http', 'txt'])
				.optional()
				.describe(
					'Cloudflare SSL validation method. Default http. Use txt for pre-validation before switching traffic.',
				),
		}),
		outputSchema: z.object({
			hostname: packageAppCustomHostnameRowSchema,
			dns: packageAppCustomHostnameDnsHintSchema,
			verification: packageAppCustomHostnameVerificationSchema,
			setup: packageAppCustomHostnameSetupSchema,
			billing_note: z.string().nullable(),
		}),
		async handler(args, ctx) {
			const request = requireMcpRequest(ctx.callerContext)
			if (!request.actor) {
				throw new McpCallerError(
					'Custom hostnames must be added by a person with org:write.',
				)
			}
			await resolvePackageAppCustomHostnameActingUserId({
				db: ctx.env.APP_DB,
				stableUserId: request.actor.userId,
			})
			try {
				return await addPackageAppCustomHostname({
					env: ctx.env,
					orgId: request.org.id,
					createdByUserId: request.actor.userId,
					bindingKind: args.binding_kind,
					hostname: args.hostname,
					packageId: args.package_id,
					appId: args.app_id,
					sslMethod: args.ssl_method,
				})
			} catch (error) {
				if (error instanceof PackageAppCustomHostnameError) {
					throw new McpCallerError(error.message)
				}
				throw error
			}
		},
	},
)
