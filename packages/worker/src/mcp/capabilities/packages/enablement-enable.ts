import { orgAuditCauseFromCaller } from '#worker/orgs/org-audit.ts'
import { z } from 'zod'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { requireMcpRequest } from '#mcp/capabilities/meta/require-user.ts'
import { enableTriggerWithJobForCaller } from '#worker/enablements/service.ts'
import {
	packageIdLookupDescription,
	packageKodyIdOptionalCamelInput,
} from '#worker/package-registry/package-name.ts'
import {
	enablementSchema,
	enablementTriggerKindSchema,
	toEnablementOutput,
} from './enablement-shared.ts'

const enablementJobSchema = z.object({
	job_id: z.string(),
	state: z
		.enum(['armed', 'already_on', 'left_off', 'expired', 'missing'])
		.describe(
			'armed: the job was off and is now on and scheduled from now. already_on: it was already on. left_off: it is still off because you lack job:write. expired: it passed its expiry time. missing: the job was not found.',
		),
	missing_permission: z
		.literal('job:write')
		.nullable()
		.describe('The permission you need for the job to turn on, if any.'),
	message: z
		.string()
		.nullable()
		.describe('Plain-language explanation when the job did not turn on.'),
})

export const enablementEnableCapability = defineDomainCapability(
	capabilityDomainNames.packages,
	{
		name: 'enablementEnable',
		contextRuns: 'deny',
		orgPermission: 'package:execute',
		description:
			'Enable your own package cron or subscription; requires package:execute. Publishing never enables a trigger. First webhook use needs Approve at the URL from webhookUrlMint or credentialMappingPropose. email.message.received and email.message.quarantined require sender approval from the inbox (sender_kind and sender_value). Returns live webhook enablements; re-enable a disabled webhook or sender rule only if URL, sender, credential picks, apply destination, capability/credential needs and scope coverage still match. Otherwise use the returned approval URL. With multiple live webhook URLs for a name, pass endpointId. Runs use your access, credentials, billing and audit identity. Turning on an off cron job schedules from now only with job:write; otherwise the job remains left_off until someone with job:write turns it on. Lost access pauses enablement until restored.',
		keywords: [
			'enable',
			'enablement',
			'turn on',
			'trigger',
			'cron',
			'job',
			'subscription',
			'webhook',
			'run as me',
		],
		readOnly: false,
		idempotent: false,
		destructive: false,
		inputSchema: z
			.object({
				packageId: z
					.string()
					.min(1)
					.optional()
					.describe(packageIdLookupDescription),
				kodyId: packageKodyIdOptionalCamelInput(),
				triggerKind: enablementTriggerKindSchema,
				triggerName: z
					.string()
					.min(1)
					.describe('Job name, subscription topic, or webhook name.'),
				endpointId: z
					.string()
					.min(1)
					.optional()
					.describe(
						'Webhook only: minted endpoint id from webhookUrlMint or webhookList. Required when the webhook name has more than one live URL.',
					),
			})
			.refine((input) => Boolean(input.packageId ?? input.kodyId), {
				message: 'Provide packageId or leftover kodyId. Prefer packageId.',
				path: ['packageId'],
			}),
		outputSchema: z.object({
			enablement: enablementSchema,
			job: enablementJobSchema
				.nullable()
				.describe(
					'For a cron enablement, what happened to its job. Null for other triggers.',
				),
		}),
		async handler(args, ctx) {
			const { enablement, job } = await enableTriggerWithJobForCaller({
				env: ctx.env,
				baseUrl: ctx.callerContext.baseUrl,
				request: requireMcpRequest(ctx.callerContext),
				packageIdOrKodyId: args.packageId ?? args.kodyId ?? '',
				kind: args.triggerKind,
				name: args.triggerName,
				endpointId: args.endpointId?.trim() || undefined,
				cause: orgAuditCauseFromCaller(ctx.callerContext),
			})
			return {
				enablement: toEnablementOutput(enablement),
				job: job
					? {
							job_id: job.jobId,
							state: job.state,
							missing_permission: job.missingPermission,
							message: job.message,
						}
					: null,
			}
		},
	},
)
