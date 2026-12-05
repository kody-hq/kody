import { z } from 'zod'
import {
	isPublicIncidentCopy,
	manualIncidentBodyLimit,
	manualIncidentImpacts,
	manualIncidentNoteLimit,
	manualIncidentPath,
	manualIncidentTitleLimit,
	publicStatusComponentIds,
} from '@kody-internal/shared/status-manual-incident.ts'
import { defineDomainCapability } from '#mcp/capabilities/define-domain-capability.ts'
import { capabilityDomainNames } from '#mcp/capabilities/domain-metadata.ts'
import { McpCallerError } from '#mcp/caller-error.ts'
import {
	adminMutationCapabilityAccess,
	auditAdminCapabilityInvocation,
} from './admin-shared.ts'

const actionSchema = z.enum(['create', 'update', 'resolve', 'list'])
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
})
const outputSchema = z.object({ incidents: z.array(incidentSchema) })

export const adminStatusIncidentCapability = defineDomainCapability(
	capabilityDomainNames.admin,
	{
		...adminMutationCapabilityAccess,
		name: 'adminStatusIncident',
		contextRuns: 'deny',
		description:
			'Create, update, resolve or list manually authored status-page incidents. Create requires title, bodyMarkdown and impact; update and resolve require id. All writes require confirmPublic: true after reviewing the copy for private information. Admin-only and audited.',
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
					if (
						[args.title, args.bodyMarkdown, args.note].some(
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
					const response = await fetch(url, {
						method: 'POST',
						headers: {
							Authorization: `Bearer ${secret}`,
							'Content-Type': 'application/json',
						},
						body: JSON.stringify(args),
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
									? 'Manual incident not found.'
									: response.status === 409
										? 'This manual incident cannot make that transition.'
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
				{ successReason: () => `action=${args.action}` },
			)
		},
	},
)
