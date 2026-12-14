import { z } from 'zod'
import {
	isPublicIncidentCopy,
	manualIncidentBodyLimit,
	manualIncidentImpacts,
	manualIncidentNoteLimit,
	manualIncidentPath,
	manualIncidentTitleLimit,
	publicStatusComponentIds,
	statusIncidentWindowLimit,
} from '@kody-internal/shared/status-manual-incident.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { McpCallerError } from '#worker/errors/caller-error.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
	resolveActingAdminPerson,
} from './admin-shared.ts'

const actionSchema = z.enum([
	'create',
	'update',
	'resolve',
	'list',
	'exclude',
	'attach',
])
const windowSchema = z.object({
	startedAt: z.iso.datetime({ precision: 3 }),
	resolvedAt: z.iso.datetime({ precision: 3 }),
})
const incidentSchema = z.object({
	id: z.number().int().positive(),
	title: z.string(),
	bodyMarkdown: z.string(),
	impact: z.enum(manualIncidentImpacts),
	components: z.array(z.enum(publicStatusComponentIds)),
	startedAt: z.string(),
	resolvedAt: z.string().nullable(),
	updates: z.array(
		z.object({
			at: z.string(),
			action: z.enum(['create', 'update', 'resolve']),
			note: z.string().nullable(),
		}),
	),
	attachment: z
		.object({
			component: z.enum(publicStatusComponentIds),
			windows: z.array(windowSchema),
		})
		.optional(),
})
const outputSchema = z.object({
	incidents: z.array(incidentSchema),
	excludedAttempts: z
		.array(
			z.object({
				day: z.iso.date(),
				total: z.number().int().nonnegative(),
				failed: z.number().int().nonnegative(),
			}),
		)
		.optional(),
})

export const adminStatusIncidentCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminStatusIncident',
		contextRuns: 'deny',
		description:
			'Manage audited public status incidents. Create requires title, bodyMarkdown and impact; update and resolve require a manual incident id. Exclude requires a resolved probe incident id and a public reason; exact counts must still be retained. Attach moves a resolved manual incident id into one component history using UTC windows on days without probe samples. All writes require confirmPublic: true.',
		keywords: [
			'admin',
			'status page',
			'outage',
			'incident',
			'retrospective',
			'markdown',
		],
		inputSchema: z.object({
			action: actionSchema,
			id: z.number().int().positive().optional(),
			title: z.string().trim().min(1).max(manualIncidentTitleLimit).optional(),
			bodyMarkdown: z
				.string()
				.trim()
				.min(1)
				.max(manualIncidentBodyLimit)
				.optional(),
			impact: z.enum(manualIncidentImpacts).optional(),
			components: z
				.array(z.enum(publicStatusComponentIds))
				.max(publicStatusComponentIds.length)
				.optional(),
			note: z.string().trim().min(1).max(manualIncidentNoteLimit).optional(),
			reason: z.string().trim().min(1).max(manualIncidentNoteLimit).optional(),
			component: z.enum(publicStatusComponentIds).optional(),
			windows: z
				.array(windowSchema)
				.min(1)
				.max(statusIncidentWindowLimit)
				.optional(),
			confirmPublic: z.boolean().optional(),
		}),
		outputSchema,
		async handler(args, ctx) {
			return auditAdminCapabilityInvocation(
				ctx,
				'adminStatusIncident',
				async () => {
					if (args.action !== 'list' && args.confirmPublic !== true) {
						throw new McpCallerError(
							'Review the copy and set confirmPublic: true before publishing.',
						)
					}
					if (
						args.action === 'create' &&
						(!args.title || !args.bodyMarkdown || !args.impact)
					) {
						throw new McpCallerError(
							'Create requires title, bodyMarkdown and impact.',
						)
					}
					if (
						(args.action === 'update' || args.action === 'resolve') &&
						!args.id
					) {
						throw new McpCallerError('Update and resolve require id.')
					}
					if (args.action === 'exclude' && (!args.id || !args.reason?.trim())) {
						throw new McpCallerError(
							'Exclude requires a probe incident id and a public reason.',
						)
					}
					if (
						args.action === 'attach' &&
						(!args.id || !args.component || !args.windows?.length)
					) {
						throw new McpCallerError(
							'Attach requires a manual incident id, one component and at least one UTC window.',
						)
					}
					if (
						[args.title, args.bodyMarkdown, args.note, args.reason].some(
							(text) => text && !isPublicIncidentCopy(text),
						)
					) {
						throw new McpCallerError(
							'Incident copy contains a private identifier or credential pattern.',
						)
					}
					const origin = ctx.env.STATUS_MANUAL_INCIDENT_ORIGIN?.trim()
					const secret = ctx.env.STATUS_INCIDENT_EVENT_SECRET?.trim()
					if (!origin || !secret)
						throw new McpCallerError(
							'Status incident maintenance is not configured.',
						)
					const url = new URL(manualIncidentPath, origin)
					if (url.protocol !== 'https:')
						throw new McpCallerError(
							'Status incident maintenance requires HTTPS.',
						)
					const actor =
						args.action === 'exclude' || args.action === 'attach'
							? (await resolveActingAdminPerson(ctx)).stableUserId
							: undefined
					const response = await fetch(url, {
						method: 'POST',
						headers: {
							Authorization: `Bearer ${secret}`,
							'Content-Type': 'application/json',
						},
						body: JSON.stringify({ ...args, actor }),
						redirect: 'manual',
						signal: AbortSignal.timeout(10_000),
					}).catch(() => {
						throw new McpCallerError('Status worker is unavailable.')
					})
					if (!response.ok) {
						const message =
							response.status === 400
								? 'Invalid status incident operation or unsafe public text.'
								: response.status === 404
									? 'Status incident not found.'
									: response.status === 409
										? 'This status incident cannot make that transition. Check that it is resolved, not already corrected, and that an attachment does not overlap a sampled day.'
										: response.status === 410
											? 'Exact probe attempts are no longer available to exclude.'
											: 'Status worker did not accept the operation.'
						throw new McpCallerError(message)
					}
					const result = outputSchema.safeParse(
						await response.json().catch(() => {
							throw new McpCallerError(
								'Status worker returned an invalid response.',
							)
						}),
					)
					if (!result.success)
						throw new McpCallerError(
							'Status worker returned an invalid response.',
						)
					return result.data
				},
				{
					successReason: () =>
						args.action === 'exclude'
							? `action=exclude;probe_incident_id=${args.id};reason=${args.reason}`
							: args.action === 'attach'
								? `action=attach;manual_incident_id=${args.id};component=${args.component};windows=${JSON.stringify(args.windows)}`
								: `action=${args.action}`,
				},
			)
		},
	},
)
