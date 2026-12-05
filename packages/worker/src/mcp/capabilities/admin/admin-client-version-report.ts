import { z } from 'zod'
import { loadClientVersionReport } from '#worker/usage/admin-client-version-data.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import {
	adminCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

export const adminClientVersionReportCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminCapabilityAccess,
		name: 'adminClientVersionReport',
		contextRuns: 'deny',
		description:
			'Read the percentage of 30-day-active CLI and desktop installs or signed-in users on a build older than the given number of days. Includes only dated builds in the denominator; distinct users count by their oldest known active build.',
		keywords: [
			'admin',
			'client',
			'version',
			'age',
			'compatibility',
			'telemetry',
		],
		inputSchema: z.object({
			days: z
				.number()
				.int()
				.nonnegative()
				.describe('Age threshold, in whole days.'),
		}),
		outputSchema: z.object({
			asOf: z.string(),
			activeDays: z.number().int(),
			series: z.array(
				z.object({
					mode: z.enum(['installs', 'users']),
					clients: z.array(
						z.object({
							client: z.enum(['cli', 'desktop']),
							active: z.number().int(),
							known: z.number().int(),
							points: z.array(
								z.object({
									days: z.number().int(),
									older: z.number().int(),
									percent: z.number().nullable(),
								}),
							),
						}),
					),
				}),
			),
		}),
		async handler({ days }, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminClientVersionReport',
				() => loadClientVersionReport(ctx.env, days),
			)
		},
	},
)
