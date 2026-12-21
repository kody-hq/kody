import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	webhookLegacyHmacIdSql,
	webhookLegacyHmacNameSql,
} from '#worker/webhooks/repo.ts'
import {
	legacyFillModes,
	legacyFillPlacements,
	legacyFillResults,
	legacyFillSurfaces,
} from '#worker/credentials/legacy-fill-audit.ts'
import { auditDatabaseFromEnvOrThrow } from '#worker/orgs/org-audit.ts'
import { secretScopeValues } from '#worker/secrets/types.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const usageRow = z.object({
	placement: z.enum(legacyFillPlacements),
	surface: z.enum(legacyFillSurfaces),
	mode: z.enum(legacyFillModes),
	result: z.enum(legacyFillResults),
	packageId: z.string().nullable().optional(),
	orgId: z.string().optional(),
	scope: z
		.enum([...secretScopeValues, 'none'])
		.nullable()
		.optional(),
	count: z.int().nonnegative(),
})
const inputSchema = z.object({
	from: z.iso.datetime(),
	to: z.iso.datetime(),
	orgId: z.string().trim().min(1).optional(),
	packageId: z.string().trim().min(1).optional(),
	groupBy: z.enum(['package', 'org', 'scope']).optional(),
	includeSkipped: z.boolean().default(false),
})
const outputSchema = z.object({
	fills: z.array(usageRow),
	nameStoredSettings: z.object({
		webhookEndpoints: z.int().nonnegative(),
		providerBindings: z.int().nonnegative(),
	}),
})

export const adminLegacyCredentialUsageCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminLegacyCredentialUsage',
		contextRuns: 'deny',
		description:
			'Count legacy credential fill attempts in a window of up to 31 days by placement, surface, resolution mode and outcome. Optionally group by org, package or declared Key scope, filter by org or package, and opt in to skipped fills. Null scope means not recorded. Includes current name-stored settings counts.',
		keywords: ['admin', 'credentials', 'legacy', 'usage', 'deprecation'],
		inputSchema,
		outputSchema,
		async handler(args, ctx) {
			await resolveActingAdminPerson(ctx)
			const from = new Date(args.from)
			const to = new Date(args.to)
			const interval = to.getTime() - from.getTime()
			if (interval <= 0 || interval > 31 * 24 * 60 * 60 * 1000) {
				throw new McpCallerError(
					'Choose a positive interval of no more than 31 days.',
				)
			}
			return await auditAdminCapabilityInvocation(
				ctx,
				'adminLegacyCredentialUsage',
				async () => {
					const auditDb = auditDatabaseFromEnvOrThrow(ctx.env)
					const orgClause = args.orgId ? ' AND org_id = ?' : ''
					const packageClause = args.packageId ? ' AND resource_id = ?' : ''
					const skipClause = args.includeSkipped
						? ''
						: " AND json_extract(details_json, '$.outcome') IS NOT 'skipped'"
					const group =
						args.groupBy === 'package'
							? ', resource_id AS packageId'
							: args.groupBy === 'org'
								? ', org_id AS orgId'
								: args.groupBy === 'scope'
									? ", json_extract(details_json, '$.scope') AS scope"
									: ''
					const groupPosition = group ? ', 6' : ''
					const settingsFilter = `${args.orgId ? ' AND user_id = ?' : ''}${args.packageId ? ' AND package_id = ?' : ''}`
					const filters = [
						...(args.orgId ? [args.orgId] : []),
						...(args.packageId ? [args.packageId] : []),
					]
					const [rows, webhooks, providers] = await Promise.all([
						auditDb
							.prepare(
								`SELECT site.key AS placement,
							json_extract(details_json, '$.surface') AS surface,
							json_extract(details_json, '$.mode') AS mode,
							CASE WHEN json_extract(details_json, '$.outcome') = 'skipped'
								THEN 'skipped' ELSE result END AS result,
							sum(site.value) AS count${group}
						FROM org_audit_events, json_each(details_json, '$.counts') AS site
						WHERE action = 'credential.legacy_fill' AND created_at >= ? AND created_at < ?
							${orgClause}${packageClause}${skipClause}
						GROUP BY 1, 2, 3, 4${groupPosition}
						ORDER BY 1, 2, 3, 4${groupPosition}`,
							)
							.bind(from.toISOString(), to.toISOString(), ...filters)
							.all<z.infer<typeof usageRow>>(),
						ctx.env.APP_DB.prepare(
							`SELECT count(*) AS count FROM webhook_endpoints
						WHERE deleted_at IS NULL
							AND (${webhookLegacyHmacNameSql}) IS NOT NULL
							AND (${webhookLegacyHmacIdSql}) IS NULL${settingsFilter}`,
						)
							.bind(...filters)
							.first<{ count: number }>(),
						ctx.env.APP_DB.prepare(
							`SELECT count(*) AS count FROM secret_provider_bindings
						WHERE deleted_at IS NULL AND door_credential_id IS NULL${settingsFilter}`,
						)
							.bind(...filters)
							.first<{ count: number }>(),
					])
					return {
						fills: rows.results,
						nameStoredSettings: {
							webhookEndpoints: webhooks?.count ?? 0,
							providerBindings: providers?.count ?? 0,
						},
					}
				},
			)
		},
	},
)
