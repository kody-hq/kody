import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import { isActiveSiteAdmin } from '#worker/identity/permissions-db.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
	stableUserIdSchema,
} from './admin-shared.ts'

const record = z.record(z.string(), z.unknown())
const rows = z.array(record)

// Keep this allowlist explicit. New page-loader fields aren't automatically
// part of the package API.
const snapshot = z.object({
	ok: z.literal(true),
	generatedAt: z.string(),
	totals: record,
	signupsByWeek: rows,
	activationWeeks: rows,
	activation: record,
	onboardingFunnel: record,
	launchSignals: record,
	plans: rows,
	usageByMonth: rows,
	topRuntimeDurationConsumers: rows,
	topEventCountConsumers: rows,
	topDurationConsumersByMetric: rows,
	entitlementPressure: rows,
	workflowStatuses: rows,
	jobHealth: record,
	packageErrorRate: record,
	runLogCompleteness: record,
	emailByDay: rows,
	emailDeliveryByDay: rows,
	authByDay: rows,
	authByCategory: rows,
	authHeatmap: rows,
	dynamicWorkerCost: record,
	cloudflareBill: record,
})

export const adminInsightsGetCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminInsightsGet',
		contextRuns: 'deny',
		description:
			'Read the cached admin insights dashboard, including weekly activation cohorts, usage leaders, reliability, email, auth, and costs. Contains account identifiers and billing metadata. Admin only. Hosted apps must pass the signed-in visitor from metaGetCurrentUser.',
		keywords: [
			'admin',
			'insights',
			'dashboard',
			'activation',
			'funnels',
			'cost',
		],
		inputSchema: z.object({
			viewerUserId: stableUserIdSchema.describe(
				'Signed-in dashboard viewer. Must also be an active site admin.',
			),
		}),
		outputSchema: snapshot,
		async handler({ viewerUserId }, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminInsightsGet',
				async () => {
					// The normal capability gate checks the caller (the publisher for a
					// package app). Separately check the viewer before even reading KV.
					const viewer = await isActiveSiteAdmin(ctx.env.APP_DB, viewerUserId)
					if (!viewer)
						throw new McpCallerError(
							'Admin access required for this dashboard.',
						)
					const { loadAdminInsightsData } =
						await import('#worker/admin/admin-insights-data.ts')
					return snapshot.parse(await loadAdminInsightsData(ctx.env))
				},
			)
		},
	},
)
